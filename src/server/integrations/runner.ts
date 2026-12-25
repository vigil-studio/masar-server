import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requireOwner, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { MAX_AMOUNT, computeVat } from '@/lib/money';
import { getSetting } from '@/lib/settings';
import { addDays, dayOf } from '@/lib/time';
import { notifyByPerm } from '../notify';
import { adapterFor, providersFor, windowsOf } from './registry';
import { LIMITS, MAX_RETRY_AFTER_MS, ProviderError, boundedRetryAfter, type Adapter, type FuelAdapter, type FuelItem, type MappedVehicle, type PositionItem, type ProviderKey, type SyncErrorCode } from './types';

/**
 * مزامنة موحّدة: قفل يمنع تشغيلين معًا، إعادة محاولة بتباعد متزايد، احترام حد الطلبات، وسجل بالأعداد ورمز الخطأ فقط.
 * كل دفعة تُحفظ في معاملة، والرقم الفريد لكل مصدر يمنع التكرار، فإيقاف المزامنة في منتصفها آمن.
 * القفل: قيمة lockedUntil التي كتبها التشغيل هي رمزه. يمدّدها بنبضة أثناء العمل، ولا يمدّد ولا يحرر إلا من يحمل القيمة نفسها،
 * فتشغيل حي لا يفقد قفله، وتشغيل مات (إعادة تشغيل الخادم) يُغلق سجله «فشلت» عند أول مزامنة أو عرض بعد انتهاء قفله.
 */
const ATTEMPTS = 3, BASE_MS = 1000, MAX_WAIT_MS = 15_000, LOCK_MS = 10 * 60_000, BEAT_MS = 30_000, RUN_MS = 10 * 60_000, BATCH = 200;
/** beatMs وbudgetMs للاختبار: فاصل نبضة القفل، وأقصى مدة للتشغيل الواحد قبل أن يتوقف بين نافذتين */
export type SyncOptions = { now?: Date; adapter?: Adapter; sleep?: (ms: number) => Promise<void>; beatMs?: number; budgetMs?: number };
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** القفل صار لتشغيل آخر: نتوقف فورًا ولا نلمس حالة الربط */
class LockLost extends Error {}

const isDemo = (p: ProviderKey) => p === 'DEMO' || p === 'DEMO2';
export async function linkOf(companyId: number, provider: ProviderKey) {
  const kind = provider === 'AWTL' ? 'TRACKING' : 'FUEL';
  return prisma.providerLink.upsert({ where: { companyId_provider: { companyId, provider } }, create: { companyId, provider, kind, enabled: isDemo(provider) }, update: {} });
}
export async function assertProvider(companyId: number, provider: string): Promise<ProviderKey> {
  if (!((await providersFor(companyId)) as string[]).includes(provider)) throw new NotFoundError();
  return provider as ProviderKey;
}
/** مزوّدو الوقود الذين يشغّلهم زر الجلب. في العرض: المصدر (أ) فقط، والثاني يُشغّل من صفحة الربط. */
export async function activeFuelProviders(companyId: number): Promise<ProviderKey[]> {
  const all = await providersFor(companyId);
  if (all.includes('DEMO')) return ['DEMO'];
  const links = await prisma.providerLink.findMany({ where: { companyId, kind: 'FUEL', enabled: true } });
  return all.filter((p) => links.some((l) => l.provider === p));
}

export async function setIntegrationEnabled(ctx: Ctx, providerRaw: string, on: boolean, adapter?: Adapter) {
  requirePerm(ctx, 'integrations.manage');
  const cid = ctx.user.companyId, provider = await assertProvider(cid, providerRaw);
  if (on) {
    const r = (adapter ?? (await adapterFor(cid, provider))).readiness();
    if (!r.ready) throw new DomainError(`لا يمكن التشغيل قبل اكتمال: ${r.missing.map((m) => m.ar).join('، ')}.`, `Cannot start before: ${r.missing.map((m) => m.en).join(', ')}.`, 'NOT_CONNECTED');
  }
  const link = await linkOf(cid, provider);
  if (link.enabled === on) return;
  await prisma.$transaction(async (tx) => {
    await tx.providerLink.update({ where: { id: link.id }, data: { enabled: on, ...(on ? { failures: 0, nextRetryAt: null } : {}) } });
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: on ? 'integration.enable' : 'integration.disable', entity: 'integration', entityId: link.id, after: { provider } });
  });
}

async function withRetry<T>(fn: () => Promise<T>, sleep: (ms: number) => Promise<void>, onAttempt: () => void): Promise<T> {
  for (let n = 1; ; n++) {
    onAttempt();
    try { return await fn(); } catch (e) {
      if (e instanceof LockLost) throw e;
      const err = e instanceof ProviderError ? e : new ProviderError('BAD_RESPONSE');
      const wait = err.retryAfterMs ?? BASE_MS * 2 ** (n - 1) + Math.floor(Math.random() * 250);
      // إذا طلب المزوّد انتظارًا أطول من المعقول نتوقف ونحدد موعد المحاولة القادمة
      if (!err.retryable || n >= ATTEMPTS || wait > MAX_WAIT_MS) throw err;
      await sleep(wait);
    }
  }
}

export type SyncResult = { runId: number; result: 'OK' | 'PARTIAL' | 'FAILED'; errorCode: SyncErrorCode | null; fetched: number; added: number; duplicates: number; unmatched: number; conflicts: number; invalid: number; attempts: number };

export async function runSync(ctx: Ctx, providerRaw: string, o: SyncOptions = {}): Promise<SyncResult> {
  const cid = ctx.user.companyId, provider = await assertProvider(cid, providerRaw);
  const adapter = o.adapter ?? (await adapterFor(cid, provider)), sleep = o.sleep ?? defaultSleep;
  if (adapter.kind === 'FUEL') requirePerm(ctx, 'fuel.sync'); else requirePerm(ctx, 'integrations.manage');
  const link = await linkOf(cid, provider), clock = new Date();
  if (!link.enabled) throw new DomainError('المزامنة موقوفة لهذا المزوّد.', 'Sync is stopped for this provider.', 'PAUSED');
  // ربط شُغّل ثم فقد جاهزيته (أزيلت مفاتيحه أو تعذّرت قراءتها، أو مزوّد حقيقي في نسخة العرض): لا اتصال ولا سجل فشل، بل ما ينقص
  const ready = adapter.readiness();
  if (!ready.ready) throw new DomainError(`لا يمكن المزامنة قبل اكتمال: ${ready.missing.map((m) => m.ar).join('، ')}.`, `Cannot sync before: ${ready.missing.map((m) => m.en).join(', ')}.`, 'NOT_CONNECTED');
  if (link.nextRetryAt && link.nextRetryAt > clock) {
    const min = Math.ceil((link.nextRetryAt.getTime() - clock.getTime()) / 60_000);
    throw new DomainError(`المزوّد يحتاج انتظارًا. حاول بعد ${min} دقيقة.`, `The provider needs a pause. Try again in ${min} minute(s).`, 'BACKOFF');
  }
  let held = new Date(clock.getTime() + LOCK_MS);
  const locked = await prisma.providerLink.updateMany({ where: { id: link.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: clock } }] }, data: { lockedUntil: held, lastAttemptAt: clock } });
  if (locked.count !== 1) throw new DomainError('المزامنة جارية الآن. انتظر انتهاءها.', 'A sync is already running. Wait for it to finish.', 'BUSY');
  /** تمديد القفل بشرط أنه ما زال لنا. القيمة الجديدة أكبر دائمًا، فلا يتطابق رمزان. */
  const extend = async (extra: { cursor?: string } = {}) => {
    const next = new Date(Math.max(Date.now() + LOCK_MS, held.getTime() + 1));
    const r = await prisma.providerLink.updateMany({ where: { id: link.id, lockedUntil: held }, data: { ...extra, lockedUntil: next } });
    if (r.count !== 1) throw new LockLost();
    held = next;
  };
  const beatMs = o.beatMs ?? BEAT_MS, budgetMs = o.budgetMs ?? RUN_MS, t0 = Date.now();
  let beatAt = t0;
  const beat = async () => { if (Date.now() - beatAt >= beatMs) { await extend(); beatAt = Date.now(); } };
  const s = { fetched: 0, added: 0, duplicates: 0, unmatched: 0, conflicts: 0, invalid: 0 };
  let attempts = 0, errorCode: SyncErrorCode | null = null, retryAfterMs: number | undefined, lost = false, closed = false;
  let run: { id: number } | null = null;
  try {
    // نحمل القفل، فلا تشغيل حي غيرنا لهذا المزوّد: ما بقي «جارية» مات قبل أن يُغلق سجله
    await closeDeadRuns({ companyId: cid, provider, result: 'RUNNING' }, clock);
    run = await prisma.syncRun.create({ data: { companyId: cid, provider, trigger: 'MANUAL', result: 'RUNNING' } });
    try {
      const vehicles = await mapped(cid, provider);
      const once = <T,>(fn: () => Promise<T>) => withRetry(fn, sleep, () => { attempts++; });
      if (adapter.kind === 'FUEL') {
        const until = o.now ?? clock, to = dayOf(until);
        const from = link.cursor ? addDays(link.cursor < to ? link.cursor : to, -adapter.overlapDays) : addDays(to, -adapter.firstImportDays);
        let moved = false; // اكتملت نافذة أحدث من المؤشر السابق، لا أيام تداخل أُعيد جلبها فقط
        for (const w of windowsOf(from, to, adapter.windowDays)) {
          // ما اكتمل من نوافذ محفوظ. لا نتوقف لانتهاء المدة قبل أن يتقدم المؤشر، وإلا أعادت كل مزامنة أيام التداخل نفسها ولم تصل لجديد
          if (moved && Date.now() - t0 > budgetMs) throw new ProviderError('TIMEOUT', undefined, true);
          let bad = 0; // يُصفَّر مع كل محاولة حتى لا تُعدّ السجلات مرتين عند إعادة النافذة
          const items = await once(() => { bad = 0; return adapter.fetchRange({ ...w, until, vehicles, invalid: (n) => { if (Number.isSafeInteger(n) && n > 0) bad += n; }, beat }); });
          s.fetched += bad; s.invalid += bad;
          await ingestFuel(ctx, adapter, items, vehicles, s, beat);
          // المؤشر لا يرجع للخلف: توقف أثناء أيام التداخل لا يُفقد ما وصلنا إليه من قبل
          const ahead = !link.cursor || w.to > link.cursor;
          await extend(ahead ? { cursor: w.to } : {});
          moved ||= ahead;
        }
      } else {
        const items = await once(() => adapter.fetchPositions({ vehicles }));
        await ingestPositions(cid, provider, items, vehicles, s, o.now ?? clock);
      }
    } catch (e) {
      if (e instanceof ProviderError) { errorCode = e.code; retryAfterMs = e.retryAfterMs; }
      else if (e instanceof LockLost) { errorCode = 'INTERNAL'; lost = true; }
      else { errorCode = 'INTERNAL'; console.error('[sync]', provider, e instanceof Prisma.PrismaClientKnownRequestError ? e.code : 'INTERNAL'); }
    }
    const end = new Date(), runId = run.id;
    const result = errorCode ? 'FAILED' : s.unmatched || s.conflicts || s.invalid ? 'PARTIAL' : 'OK';
    const failures = errorCode ? link.failures + 1 : 0;
    // الانتظار محدود هنا أيضًا: محوّل قادم يضع retryAfterMs مباشرة لا يستطيع إنتاج تاريخ غير صالح ولا قفل المزوّد أكثر من يوم
    const wait = Math.min(Math.max(boundedRetryAfter(retryAfterMs) ?? 0, Math.min(2 ** (failures - 1), 60) * 60_000), MAX_RETRY_AFTER_MS);
    try {
      await prisma.$transaction(async (tx) => {
        await tx.syncRun.update({ where: { id: runId }, data: { result, errorCode, attempts: Math.max(1, attempts), ...s, finishedAt: end } });
        // حالة الربط يكتبها حامل القفل فقط، والتحرير مشروط برمزه
        const mine = lost ? 0 : (await tx.providerLink.updateMany({
          where: { id: link.id, lockedUntil: held },
          data: errorCode
            ? { failures, lastErrorAt: end, lastErrorCode: errorCode, lockedUntil: null, nextRetryAt: new Date(end.getTime() + wait) }
            : { failures: 0, lastSuccessAt: end, lastErrorCode: null, nextRetryAt: null, lockedUntil: null },
        })).count;
        if (mine && !errorCode && adapter.kind === 'FUEL') await tx.dataSource.updateMany({ where: { companyId: cid, key: 'fuel' }, data: { lastSyncAt: end } });
        await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'integration.sync', entity: 'integration', entityId: link.id, after: { provider, result, errorCode, ...s } });
        if (s.added) await notifyByPerm(tx, cid, 'OWNER', { kind: 'approval', title: `${s.added} عملية وقود بانتظار الاعتماد`, link: '/approvals?type=fuel' }, ctx.user.id);
        if (s.conflicts) await notifyByPerm(tx, cid, 'integrations.view', { kind: 'fuel.conflict', title: `${s.conflicts} تعارض محتمل في عمليات الوقود يحتاج مراجعة`, link: '/integrations#conflicts' }, ctx.user.id);
      });
      closed = true;
    } catch (e) {
      // الإغلاق نفسه فشل: finally يغلق السجل ويحرر القفل، والنتيجة تعود «فشلت» برمز واضح بدل خطأ عام
      console.error('[sync]', provider, e instanceof Prisma.PrismaClientKnownRequestError ? e.code : 'CLOSE');
      return { runId, result: 'FAILED', errorCode: 'INTERNAL', attempts, ...s };
    }
    return { runId, result, errorCode, attempts, ...s };
  } finally {
    if (!closed) {
      // مهما حدث بعد أخذ القفل: لا يبقى السجل «جارية» ولا القفل معلّقًا حتى تنتهي مدته
      const at = new Date();
      if (run) await prisma.syncRun.updateMany({ where: { id: run.id, result: 'RUNNING' }, data: { result: 'FAILED', errorCode: 'INTERNAL', attempts: Math.max(1, attempts), ...s, finishedAt: at } }).catch(() => {});
      await prisma.providerLink.updateMany({ where: { id: link.id, lockedUntil: held }, data: { lockedUntil: null, lastErrorAt: at, lastErrorCode: 'INTERNAL' } }).catch(() => {});
    }
  }
}
/** يغلق سجلات بقيت «جارية» بعد موت تشغيلها. المستدعي يضمن أنها ليست حية: يحمل قفل مزوّدها، أو رأى قفلها منتهيًا. */
async function closeDeadRuns(where: Prisma.SyncRunWhereInput, at: Date) {
  return prisma.syncRun.updateMany({ where: { ...where, result: 'RUNNING' }, data: { result: 'FAILED', errorCode: 'INTERNAL', finishedAt: at } });
}

/** المحاكاة تطابق باللوحة التجريبية، والمزوّد الحقيقي بالأرقام المربوطة يدويًا فقط */
async function mapped(companyId: number, provider: ProviderKey): Promise<MappedVehicle[]> {
  if (isDemo(provider)) return (await prisma.vehicle.findMany({ where: { companyId }, select: { id: true, plate: true }, orderBy: { id: 'asc' } })).map((v) => ({ vehicleId: v.id, externalId: v.plate }));
  return (await prisma.providerVehicle.findMany({ where: { companyId, provider } })).map((m) => ({ vehicleId: m.vehicleId, externalId: m.externalId }));
}

/** نص فيه نصف رمز (surrogate مفرد): قاعدة البيانات ترفضه وتُسقط الدفعة كلها */
const LONE = /\p{Cs}/u;
const validId = (v: unknown, max: number) => typeof v === 'string' && !!v && v.length <= max && !LONE.test(v);
/**
 * ما لا يصلح للحفظ يُرفض وحده هنا، فلا يُسقط دفعته ولا يوقف المؤشر عند يومه: مبلغ فوق حد السجل الواحد، أو لترات فوق سعة العمود، أو نص معطوب.
 * رقم السيارة الأطول من الحد يُرفض ولا يُقصّ: القص قد يطابق سيارة أخرى.
 */
const validItem = (i: FuelItem) => validId(i.externalId, LIMITS.externalId) && validId(i.externalVehicleId, LIMITS.vehicleId)
  && i.at instanceof Date && !isNaN(i.at.getTime()) && i.at.getTime() < Date.now() + 2 * 86400_000
  && Number.isSafeInteger(i.amount) && i.amount > 0 && i.amount <= MAX_AMOUNT
  && (i.quantityMl == null || (Number.isSafeInteger(i.quantityMl) && i.quantityMl >= 0 && i.quantityMl <= LIMITS.quantityMl));
const near = (a: number, b: number, pct: number, abs: number) => Math.abs(a - b) <= Math.max(abs, (Math.max(a, b) * pct) / 100);
/** احتمال أن العمليتين عملية واحدة: نفس السيارة، وقت متقارب، ومبلغ أو كمية متقاربة */
export function looksSame(a: { at: Date; amount: number; quantityMl: number | null }, b: { at: Date; amount: number; quantityMl: number | null }, windowMin: number) {
  if (Math.abs(a.at.getTime() - b.at.getTime()) > windowMin * 60_000) return false;
  return near(a.amount, b.amount, 2, 100) || (a.quantityMl != null && b.quantityMl != null && a.quantityMl > 0 && near(a.quantityMl, b.quantityMl, 2, 200));
}
type Stats = { fetched: number; added: number; duplicates: number; unmatched: number; conflicts: number; invalid: number };

/** نصوص المزوّد الوصفية تُقصّ مرة واحدة هنا، فيصل جدول العمليات ووصف المصروف القيمة المحدودة نفسها */
const cut = (v: string | null | undefined, max: number) => (typeof v === 'string' ? v.slice(0, max).replace(/\p{Cs}/gu, '') : '') || null;
async function ingestFuel(ctx: Ctx, adapter: FuelAdapter, raw: FuelItem[], vehicles: MappedVehicle[], s: Stats, beat: () => Promise<void> = async () => {}) {
  const cid = ctx.user.companyId, provider = adapter.provider;
  s.fetched += raw.length;
  const byExt = new Map(vehicles.map((v) => [v.externalId, v.vehicleId]));
  const seen = new Set<string>();
  const items: FuelItem[] = [];
  for (const i of raw) {
    if (!validItem(i)) { s.invalid++; continue; }
    if (seen.has(i.externalId)) { s.duplicates++; continue; }
    seen.add(i.externalId);
    items.push({ ...i, externalPlate: cut(i.externalPlate, LIMITS.plate), station: cut(i.station, LIMITS.station), documentRef: cut(i.documentRef, LIMITS.documentRef) });
  }
  if (!items.length) return;
  const cat = await prisma.expenseCategory.findFirstOrThrow({ where: { companyId: cid, key: 'fuel' } });
  const rate = await getSetting(cid, 'vat.defaultRateBp'), windowMin = await getSetting(cid, 'fuel.conflictMinutes');
  for (let k = 0; k < items.length; k += BATCH) {
    const part = items.slice(k, k + BATCH);
    await beat();
    await prisma.$transaction(async (tx) => {
      const known = new Map((await tx.fuelTransaction.findMany({ where: { companyId: cid, provider, externalId: { in: part.map((i) => i.externalId) } } })).map((t) => [t.externalId, t]));
      const fresh: FuelItem[] = [];
      for (const i of part) {
        const t = known.get(i.externalId);
        if (!t) { fresh.push(i); continue; }
        s.duplicates++;
        if (t.amount !== i.amount || t.at.getTime() !== i.at.getTime() || t.quantityMl !== i.quantityMl) {
          // المزوّد غيّر العملية: نُظهر الفرق ولا نغيّر المبلغ المسجل
          await tx.fuelTransaction.update({ where: { id: t.id }, data: { providerChange: JSON.stringify({ at: i.at, amount: i.amount, quantityMl: i.quantityMl }) } });
        }
      }
      if (!fresh.length) return;
      const refOf = (i: FuelItem) => (provider === 'DEMO' ? i.externalId : `${provider}:${i.externalId}`);
      // مصاريف وقود سُجلت قبل وجود هذا الجدول: نربطها ولا نكررها
      const old = new Map((await tx.expense.findMany({ where: { companyId: cid, source: 'FUEL_PROVIDER', sourceRef: { in: fresh.map(refOf) } }, select: { id: true, sourceRef: true } })).map((e) => [e.sourceRef, e.id]));
      const make = fresh.filter((i) => byExt.has(i.externalVehicleId) && !old.has(refOf(i)));
      const made = make.length
        ? await tx.expense.createManyAndReturn({ data: make.map((i) => expenseData(ctx, cat.id, rate, provider, i, byExt.get(i.externalVehicleId)!, refOf(i))), select: { id: true, sourceRef: true } })
        : [];
      const exp = new Map([...old, ...made.map((e) => [e.sourceRef, e.id] as const)]);
      const rows = await tx.fuelTransaction.createManyAndReturn({
        data: fresh.map((i) => ({ companyId: cid, provider, externalId: i.externalId, externalVehicleId: i.externalVehicleId, externalPlate: i.externalPlate ?? null, vehicleId: byExt.get(i.externalVehicleId) ?? null, at: i.at, quantityMl: i.quantityMl, amount: i.amount, station: i.station, documentRef: i.documentRef, expenseId: exp.get(refOf(i)) ?? null })),
      });
      s.added += made.length; s.duplicates += old.size; s.unmatched += rows.filter((r) => !r.vehicleId).length;
      s.conflicts += await flagConflicts(tx, cid, rows, windowMin, adapter.syntheticIds);
    }, { timeout: 30_000 });
  }
}
function expenseData(ctx: Ctx, categoryId: number, rate: number, provider: string, i: { at: Date; amount: number; quantityMl: number | null; station: string | null }, vehicleId: number, sourceRef: string) {
  const day = dayOf(i.at), liters = i.quantityMl == null ? '' : ` — ${+(i.quantityMl / 1000).toFixed(2)} لتر`;
  return {
    companyId: ctx.user.companyId, vehicleId, categoryId, description: `${i.station ?? 'وقود'}${liters}`, source: 'FUEL_PROVIDER', sourceRef, docDate: day, serviceStart: day, serviceEnd: day,
    vatMode: 'INCLUSIVE', vatRateBp: rate, ...computeVat(i.amount, 'INCLUSIVE', rate), docException: isDemo(provider as ProviderKey) ? 'سجل المزوّد (تجريبي)' : 'سجل المزوّد', status: 'PENDING', createdById: ctx.user.id,
  };
}
type TxRow = { id: number; provider: string; vehicleId: number | null; at: Date; amount: number; quantityMl: number | null };
type DbTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
async function flagConflicts(tx: DbTx, cid: number, rows: TxRow[], windowMin: number, sameSource: boolean) {
  const mine = rows.filter((r) => r.vehicleId);
  if (!mine.length) return 0;
  const ts = mine.map((r) => r.at.getTime()), pad = windowMin * 60_000;
  const others = await tx.fuelTransaction.findMany({ where: { companyId: cid, vehicleId: { in: [...new Set(mine.map((r) => r.vehicleId!))] }, at: { gte: new Date(Math.min(...ts) - pad), lte: new Date(Math.max(...ts) + pad) }, ...(sameSource ? {} : { provider: { not: mine[0].provider } }) }, include: { expense: { select: { status: true } } }, orderBy: { id: 'asc' } });
  // السجل القائم أولًا: مقارنة الجديد بنسخة مرفوضة وترك الأصل الذي يُحسب تُدخل المبلغ مرتين
  others.sort((x, y) => Number(x.expense?.status === 'REJECTED') - Number(y.expense?.status === 'REJECTED'));
  const byV = new Map<number, typeof others>();
  for (const x of others) byV.set(x.vehicleId!, [...(byV.get(x.vehicleId!) ?? []), x]);
  let n = 0;
  const done = new Set<number>();
  for (const r of mine) {
    if (done.has(r.id)) continue;
    // بين مزوّدين: تقارب. داخل المصدر نفسه بلا رقم عملية: نفس اللحظة تمامًا بقيم مختلفة = تعديل محتمل.
    // نسخة ثالثة من المصدر نفسه لا تجد سجلًا حرًّا: تُربط بنسخة سبق ربطها، وإلا دخلت بلا تنبيه وحُسبت العملية مرتين.
    const near = byV.get(r.vehicleId!) ?? [], twin = (x: (typeof near)[number]) => x.id !== r.id && x.provider === r.provider && x.at.getTime() === r.at.getTime();
    const hit = near.find((x) => !done.has(x.id) && (twin(x) || (x.provider !== r.provider && looksSame(x, r, windowMin)))) ?? near.find(twin);
    if (!hit) continue;
    await tx.fuelTransaction.update({ where: { id: r.id }, data: { conflictState: 'OPEN', conflictWithId: hit.id } });
    if (hit.conflictState === 'NONE' && !done.has(hit.id)) await tx.fuelTransaction.update({ where: { id: hit.id }, data: { conflictState: 'OPEN', conflictWithId: r.id } });
    done.add(r.id).add(hit.id); n++;
  }
  return n;
}

async function ingestPositions(cid: number, provider: ProviderKey, items: PositionItem[], vehicles: MappedVehicle[], s: Stats, now: Date) {
  const byExt = new Map(vehicles.map((v) => [v.externalId, v.vehicleId]));
  s.fetched += items.length;
  for (const p of items) {
    if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180) || !(p.positionAt instanceof Date) || isNaN(p.positionAt.getTime()) || p.positionAt.getTime() > now.getTime() + 5 * 60_000) { s.invalid++; continue; }
    const vehicleId = byExt.get(p.externalVehicleId);
    if (!vehicleId) { s.unmatched++; continue; }
    const key = { companyId_provider_vehicleId: { companyId: cid, provider, vehicleId } };
    const cur = await prisma.vehiclePosition.findUnique({ where: key });
    if (cur && cur.positionAt >= p.positionAt) { s.duplicates++; continue; } // موقع أقدم أو مكرر لا يحل محل الأحدث
    // الموقع فقط. لا نلمس العهدة ولا حالة السيارة من بيانات التتبّع.
    await prisma.vehiclePosition.upsert({ where: key, create: { companyId: cid, provider, vehicleId, lat: p.lat, lng: p.lng, positionAt: p.positionAt, receivedAt: now }, update: { lat: p.lat, lng: p.lng, positionAt: p.positionAt, receivedAt: now } });
    s.added++;
  }
}

/** ربط سيارة برقمها لدى المزوّد. العمليات السابقة غير المطابقة لهذا الرقم تتحول لمصاريف معلّقة. */
export async function mapVehicle(ctx: Ctx, providerRaw: string, vehicleId: number, externalIdRaw: string) {
  requirePerm(ctx, 'integrations.manage');
  const cid = ctx.user.companyId, provider = await assertProvider(cid, providerRaw), externalId = String(externalIdRaw ?? '').trim();
  if (isDemo(provider)) throw new DomainError('المحاكاة لا تحتاج ربطًا.', 'The simulation needs no mapping.');
  if (!externalId || externalId === 'unknown') throw new DomainError('أدخل رقم السيارة لدى المزوّد.', 'Enter the provider vehicle ID.');
  if (!validId(externalId, LIMITS.vehicleId)) throw new DomainError(`رقم السيارة لدى المزوّد أطول من ${LIMITS.vehicleId} حرفًا أو غير مقروء. انسخه كما يظهر لديه.`, `The provider vehicle ID is longer than ${LIMITS.vehicleId} characters or unreadable. Copy it exactly as shown there.`, 'INVALID');
  const v = await prisma.vehicle.findFirst({ where: { id: vehicleId, companyId: cid } });
  if (!v) throw new DomainError('اختر السيارة.', 'Choose the vehicle.');
  const rate = await getSetting(cid, 'vat.defaultRateBp'), windowMin = await getSetting(cid, 'fuel.conflictMinutes');
  // قاعدة «تعديل داخل المصدر نفسه» من صفة المحوّل، كما في المزامنة، لا من اسم المزوّد
  const adapter = await adapterFor(cid, provider), sameSource = adapter.kind === 'FUEL' && adapter.syntheticIds;
  try {
    return await prisma.$transaction(async (tx) => {
      const m = await tx.providerVehicle.create({ data: { companyId: cid, provider, vehicleId, externalId, createdById: ctx.user.id } });
      let attached = 0;
      if (provider !== 'AWTL') {
        const cat = await tx.expenseCategory.findFirstOrThrow({ where: { companyId: cid, key: 'fuel' } });
        const rows = await tx.fuelTransaction.findMany({ where: { companyId: cid, provider, externalVehicleId: externalId, vehicleId: null, expenseId: null } });
        for (const r of rows) {
          const e = await tx.expense.create({ data: expenseData(ctx, cat.id, rate, provider, r, vehicleId, `${provider}:${r.externalId}`) });
          await tx.fuelTransaction.update({ where: { id: r.id }, data: { vehicleId, expenseId: e.id } });
          attached++;
        }
        await flagConflicts(tx, cid, rows.map((r) => ({ ...r, vehicleId })), windowMin, sameSource);
      }
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'integration.map', entity: 'integration', after: { provider, vehicle: v.code, externalId, attached } });
      if (attached) await notifyByPerm(tx, cid, 'OWNER', { kind: 'approval', title: `${attached} عملية وقود بانتظار الاعتماد`, link: '/approvals?type=fuel' }, ctx.user.id);
      return { ...m, attached };
    }, { timeout: 30_000 });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('السيارة أو رقم المزوّد مربوط مسبقًا.', 'This vehicle or provider ID is already mapped.', 'CONFLICT');
    throw e;
  }
}
/** يوقف الربط للعمليات القادمة. ما سُجّل سابقًا يبقى كما هو. */
export async function unmapVehicle(ctx: Ctx, id: number) {
  requirePerm(ctx, 'integrations.manage');
  const m = await prisma.providerVehicle.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { vehicle: true } });
  if (!m) throw new NotFoundError();
  await prisma.$transaction(async (tx) => {
    await tx.providerVehicle.delete({ where: { id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'integration.unmap', entity: 'integration', before: { provider: m.provider, vehicle: m.vehicle.code, externalId: m.externalId } });
  });
}

/**
 * حسم التعارض قرار مالي للمالك. DIFFERENT: عمليتان مستقلتان، وتبقى كل واحدة بانتظار الاعتماد.
 * SAME: عملية واحدة، فيُرفض مصروف النسخة الثانية مع السبب، ولا يُحذف أي سجل.
 * النسخة الباقية يجب أن يكون مصروفها قائمًا: إبقاء سجل رُفض مصروفه من قبل يعني ألا تُحسب العملية أبدًا، فيُمنع برسالة واضحة.
 */
export async function resolveConflict(ctx: Ctx, txId: number, decision: string, keepId?: number, note?: string) {
  requireOwner(ctx);
  const cid = ctx.user.companyId;
  const a = await prisma.fuelTransaction.findFirst({ where: { id: txId, companyId: cid } });
  if (!a) throw new NotFoundError();
  if (a.conflictState !== 'OPEN' || !a.conflictWithId) throw new DomainError('تم حسم هذا التعارض.', 'This conflict is already resolved.', 'CONFLICT');
  const b = await prisma.fuelTransaction.findFirst({ where: { id: a.conflictWithId, companyId: cid } });
  if (!b) throw new NotFoundError();
  if (decision !== 'SAME' && decision !== 'DIFFERENT') throw new DomainError('اختر القرار.', 'Choose a decision.');
  if (decision === 'SAME' && keepId !== a.id && keepId !== b.id) throw new DomainError('اختر العملية التي تبقى.', 'Choose which transaction to keep.');
  const drop = decision === 'SAME' ? (keepId === a.id ? b : a) : null, keep = drop && (drop.id === a.id ? b : a);
  // سبب الرفض يصف الحالة الفعلية: سجلان من المصدر نفسه (تعديل لدى المزوّد) غير عملية مكررة بين مزوّدين
  const sameSource = a.provider === b.provider;
  const why = sameSource ? 'سجل آخر للعملية نفسها من المصدر ذاته (تعديل لدى المزوّد)' : 'عملية وقود مكررة بين مزوّدين';
  await prisma.$transaction(async (tx) => {
    const data = { conflictState: decision, conflictNote: note?.trim().slice(0, 500) || null, resolvedById: ctx.user.id, resolvedAt: new Date() };
    const r = await tx.fuelTransaction.updateMany({ where: { id: a.id, conflictState: 'OPEN', conflictWithId: b.id }, data }); // حسم آخر غيّر طرف التعارض: لا يُبنى القرار على زوج قديم
    if (r.count !== 1) throw new DomainError('تم حسم هذا التعارض.', 'This conflict is already resolved.', 'CONFLICT');
    await tx.fuelTransaction.updateMany({ where: { id: b.id, conflictState: 'OPEN', conflictWithId: a.id }, data });
    if (drop && keep) {
      const statusOf = async (id: number | null) => (id == null ? null : (await tx.expense.findUnique({ where: { id }, select: { status: true } }))?.status ?? null);
      // إن رُفض المصروفان معًا من قبل فالقرار لا يُسقط شيئًا جديدًا، وأي منهما يُعاد فتحه لاحقًا
      if ((await statusOf(keep.expenseId)) === 'REJECTED' && (await statusOf(drop.expenseId)) !== 'REJECTED') throw new DomainError('السجل الذي اخترته مصروفه مرفوض، فلن تُحسب العملية أبدًا. أبقِ السجل الآخر، أو أعد فتح المصروف المرفوض أولًا.', 'The expense of the record you chose is rejected, so the transaction would never be counted. Keep the other record, or reopen the rejected expense first.', 'KEEP_REJECTED');
      // قد يكون للنسخة المستبعدة تعارض مع سجل ثالث: يصير مع النسخة الباقية، وتُختم المستبعدة «مكررة» فلا يُعاد فتحها ولا يُختار إبقاؤها لاحقًا
      await tx.fuelTransaction.update({ where: { id: drop.id }, data: { ...data, conflictWithId: keep.id } });
      await tx.fuelTransaction.updateMany({ where: { companyId: cid, conflictWithId: drop.id, conflictState: { in: ['OPEN', 'SAME'] }, id: { not: keep.id } }, data: { conflictWithId: keep.id } });
    }
    if (drop?.expenseId) {
      const e = await tx.expense.updateMany({ where: { id: drop.expenseId, status: { in: ['PENDING', 'RETURNED'] } }, data: { status: 'REJECTED', reviewNote: why, decidedById: ctx.user.id, decidedAt: new Date() } });
      if (e.count !== 1) {
        const cur = await tx.expense.findUniqueOrThrow({ where: { id: drop.expenseId } });
        if (cur.status === 'APPROVED') throw new DomainError('العملية الأخرى معتمدة. أعد مصروفها للمراجعة أولًا أو أبقِها هي.', 'The other transaction is approved. Return its expense for review first, or keep it.', 'APPROVED');
      }
    }
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'fuel.conflict', entity: 'integration', after: { decision, sameSource, transactions: [a.id, b.id], kept: keep?.id ?? null, droppedExpense: drop?.expenseId ?? null }, reason: note || null });
  });
}

// ---------------- العرض ----------------
export type LinkState = 'NOT_READY' | 'STOPPED' | 'NEVER' | 'OK' | 'FAILING';
export async function integrationOverview(ctx: Ctx) {
  requirePerm(ctx, 'integrations.view');
  const cid = ctx.user.companyId, keys = await providersFor(cid), now = new Date();
  // السجل يُقرأ قبل الأقفال عمدًا: تشغيل حي يحمل قفله من قبل إنشاء سجله حتى إغلاقه، فسجل «جارية» بلا قفل قائم بعده ميت حتمًا
  let lastRuns = await prisma.syncRun.findMany({ where: { companyId: cid }, orderBy: { id: 'desc' }, take: 25 });
  const [links, maps] = await Promise.all([
    prisma.providerLink.findMany({ where: { companyId: cid } }),
    prisma.providerVehicle.groupBy({ by: ['provider'], where: { companyId: cid }, _count: true }),
  ]);
  const live = (provider: string) => { const until = links.find((l) => l.provider === provider)?.lockedUntil; return !!until && until > now; };
  const dead = lastRuns.filter((r) => r.result === 'RUNNING' && !live(r.provider)).map((r) => r.id);
  if (dead.length) {
    // تشغيل مات مع إعادة تشغيل الخادم: يُغلق «فشلت» بدل أن يبقى «جارية» للأبد
    await closeDeadRuns({ companyId: cid, id: { in: dead } }, now);
    lastRuns = await prisma.syncRun.findMany({ where: { companyId: cid }, orderBy: { id: 'desc' }, take: 25 });
  }
  return {
    runs: lastRuns,
    providers: await Promise.all(keys.map(async (provider) => {
      const a = await adapterFor(cid, provider), ready = a.readiness(), l = links.find((x) => x.provider === provider);
      const enabled = l?.enabled ?? isDemo(provider);
      const state: LinkState = !ready.ready ? 'NOT_READY' : !enabled ? 'STOPPED' : l?.lastErrorCode ? 'FAILING' : l?.lastSuccessAt ? 'OK' : 'NEVER';
      return { provider, kind: a.kind, simulated: a.simulated, state, enabled: ready.ready && enabled, missing: ready.missing, lastSuccessAt: l?.lastSuccessAt ?? null, lastErrorAt: l?.lastErrorAt ?? null, lastErrorCode: l?.lastErrorCode ?? null, nextRetryAt: l?.nextRetryAt ?? null, mapped: maps.find((m) => m.provider === provider)?._count ?? 0 };
    })),
  };
}

export type FleetPosition = { vehicleId: number; lat: number; lng: number; positionAt: Date; receivedAt: Date; stale: boolean };
export type TrackingView = { source: 'DEMO' | 'AWTL' | null; disconnected: boolean; staleMinutes: number; points: FleetPosition[] };
/** مواقع الأسطول. المحاكاة للشركة التجريبية فقط، والحقيقية تظهر كآخر موقع معروف عند تأخرها أو انقطاع المزوّد. */
export async function fleetPositions(companyId: number, vehicleIds: number[], demo: (id: number, now: Date) => { lat: number; lng: number; at: Date }, now = new Date()): Promise<TrackingView> {
  const staleMinutes = await getSetting(companyId, 'tracking.staleMinutes');
  const [company, link, rows] = await Promise.all([
    prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { isDemo: true } }),
    prisma.providerLink.findUnique({ where: { companyId_provider: { companyId, provider: 'AWTL' } } }),
    prisma.vehiclePosition.findMany({ where: { companyId, provider: 'AWTL', vehicleId: { in: vehicleIds } } }),
  ]);
  const old = (d: Date | null | undefined) => !d || now.getTime() - d.getTime() > staleMinutes * 60_000;
  if (rows.length || !company.isDemo) {
    const disconnected = !link?.enabled || !!link.lastErrorCode || old(link.lastSuccessAt);
    return { source: rows.length ? 'AWTL' : null, disconnected, staleMinutes, points: rows.map((r) => ({ vehicleId: r.vehicleId, lat: r.lat, lng: r.lng, positionAt: r.positionAt, receivedAt: r.receivedAt, stale: disconnected || old(r.positionAt) })) };
  }
  return { source: 'DEMO', disconnected: false, staleMinutes, points: vehicleIds.map((id) => { const p = demo(id, now); return { vehicleId: id, lat: p.lat, lng: p.lng, positionAt: p.at, receivedAt: p.at, stale: false }; }) };
}
