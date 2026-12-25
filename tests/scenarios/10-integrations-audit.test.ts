import { afterEach, describe, it, expect, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { loadCtx, type Ctx } from '@/lib/auth';
import { MAX_AMOUNT } from '@/lib/money';
import { decideExpense, reopenFuel } from '@/server/expenses';
import { clearCredentials, loadCredentials, saveCredentials } from '@/server/integrations/credentials';
import { keepRecordLabel } from '@/server/integrations/conflict-label';
import { retryAfter } from '@/server/integrations/http';
import { petroappAdapter } from '@/server/integrations/petroapp';
import { adapterFor, envOwner } from '@/server/integrations/registry';
import { integrationOverview, linkOf, mapVehicle, resolveConflict, runSync, setIntegrationEnabled } from '@/server/integrations/runner';
import { LIMITS, MAX_RETRY_AFTER_MS, ProviderError, type Adapter, type FuelAdapter, type FuelItem, type ProviderKey } from '@/server/integrations/types';
import { TODAY, back, no, owner, uid } from './kit';

/** لا شبكة هنا أبدًا: كل محوّل يعمل بردود مصطنعة، والمحوّل الحقيقي يُفحص بجاهزيته فقط ولا يُشغّل. */
const petro = { baseUrl: 'https://api.provider.example', username: 'svc', password: 'S3cret-Value-1', statuses: '1, 2' };
const cfg = { ...petro, statuses: ['1'] };
const sleep = async () => {};
const ENV = ['PETROAPP_BASE_URL', 'PETROAPP_USERNAME', 'PETROAPP_PASSWORD', 'PETROAPP_ACCEPTED_STATUSES', 'PETROAPP_COMPANY_ID'];
afterEach(() => { vi.restoreAllMocks(); for (const k of ENV) delete process.env[k]; });
const setEnv = (companyId?: string | number) => { Object.assign(process.env, { PETROAPP_BASE_URL: 'https://env.provider.example', PETROAPP_USERNAME: 'env-user', PETROAPP_PASSWORD: 'env-secret', PETROAPP_ACCEPTED_STATUSES: '1' }); if (companyId !== undefined) process.env.PETROAPP_COMPANY_ID = String(companyId); };

/** شركة فعلية مستقلة بمالكها وبند الوقود وسيارة، فلا تتداخل الاختبارات */
async function real() {
  const c = await prisma.company.create({ data: { name: uid('شركة'), nameEn: 'real', isDemo: false } });
  const r = await prisma.role.create({ data: { companyId: c.id, nameAr: 'مالك', nameEn: 'owner', kind: 'OWNER', permissions: '[]' } });
  const u = await prisma.user.create({ data: { companyId: c.id, roleId: r.id, name: 'مالك', phone: uid('t'), passwordHash: 'x' } });
  await prisma.expenseCategory.create({ data: { companyId: c.id, key: 'fuel', nameAr: 'وقود', nameEn: 'Fuel' } });
  const v = await prisma.vehicle.create({ data: { companyId: c.id, code: uid('V'), plate: uid('P'), make: 'T', model: 'T', year: 2024, ownership: 'RENTED', opStatus: 'ACTIVE' } });
  return { id: c.id, w: (await loadCtx(u.id))! as Ctx, v };
}
const item = (o: Partial<FuelItem> = {}): FuelItem => ({ externalId: uid('x'), externalVehicleId: '7', at: new Date(Date.now() - 5 * 3600_000), amount: 10000, quantityMl: 40000, station: 'محطة', documentRef: null, ...o });
const fuel = (fetchRange: FuelAdapter['fetchRange'], o: Partial<FuelAdapter> = {}): FuelAdapter => ({ provider: 'WAIE', kind: 'FUEL', simulated: false, overlapDays: 3, firstImportDays: 1, windowDays: 40, syntheticIds: false, readiness: () => ({ ready: true, missing: [] }), fetchRange, ...o });
const on = async (w: Ctx, a: Adapter) => { await setIntegrationEnabled(w, a.provider, true, a); return linkOf(w.user.companyId, a.provider); };
const rest = (id: number) => prisma.providerLink.update({ where: { id }, data: { nextRetryAt: null, failures: 0 } });
const link = (id: number) => prisma.providerLink.findUniqueOrThrow({ where: { id } });
const stateOf = async (w: Ctx, p: ProviderKey = 'PETROAPP') => (await integrationOverview(w)).providers.find((x) => x.provider === p)!;

const bill = (o: object = {}) => ({ vehicle_id: 7, bill_date: `${TODAY} 00:00:00`, cost: '57.50', num_of_liters: '25', station_name: 'محطة', status: '1', ...o });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
/** خادم بتروآب مصطنع: يعدّ مرات الدخول ويجيب عن صفحات الفواتير */
function server(bills: (page: number, from: string, token: string) => Response | { data: unknown; last_page: number }) {
  const s = { logins: 0, pages: 0, f: (async (u: string, i: RequestInit) => {
    if (u.endsWith('/get_apiKey')) return json({ success: true, data: { api_key: `k${++s.logins}`, expires_in: 86400 } });
    s.pages++;
    const q = new URL(u).searchParams, r = bills(Number(q.get('page')), q.get('from')!, new Headers(i.headers).get('authorization')!.slice(7));
    return r instanceof Response ? r : json({ success: true, data: r });
  }) as unknown as typeof fetch };
  return s;
}
const range = { from: TODAY, to: TODAY, until: new Date(), vehicles: [] };
const err = (p: Promise<unknown>) => p.then(() => { throw new Error('كان يجب أن يفشل'); }, (e) => e as ProviderError);

describe('مفاتيح البيئة تخص شركة واحدة', () => {
  it('شركة العرض لا تشغّل المزوّد الحقيقي ولو ضُبطت البيئة وشُغّل الربط في القاعدة', async () => {
    const w = await owner(), cid = w.user.companyId;
    setEnv(cid);
    expect(await envOwner()).toBeNull();
    expect(await stateOf(w)).toMatchObject({ state: 'NOT_READY', enabled: false });
    await no(setIntegrationEnabled(w, 'PETROAPP', true), 'NOT_CONNECTED');
    const l = await linkOf(cid, 'PETROAPP');
    await prisma.providerLink.update({ where: { id: l.id }, data: { enabled: true, nextRetryAt: null } });
    const before = await prisma.fuelTransaction.count({ where: { companyId: cid } });
    await no(runSync(w, 'PETROAPP', { sleep }), 'NOT_CONNECTED');
    await prisma.providerLink.update({ where: { id: l.id }, data: { enabled: false } });
    expect(await prisma.syncRun.count({ where: { companyId: cid, provider: 'PETROAPP' } })).toBe(0);
    expect(await prisma.fuelTransaction.count({ where: { companyId: cid } })).toBe(before);
  });
  it('مع شركتين فعليتين: لا تُعطى لأي منهما حتى يُحدَّد الرقم، ثم لها وحدها', async () => {
    const a = await real(), b = await real();
    setEnv();
    expect(await envOwner()).toBeNull();
    for (const x of [a, b]) expect((await stateOf(x.w)).state).toBe('NOT_READY');
    setEnv(a.id);
    expect((await stateOf(a.w)).state).toBe('STOPPED');
    expect((await stateOf(b.w)).state).toBe('NOT_READY');
    for (const bad of ['abc', '0', '-1', `${a.id} `.repeat(2), '99999999']) { setEnv(bad); expect(await envOwner()).toBeNull(); }
  });
  it('شركة فعلية وحيدة: تعمل بلا تحديد رقم كما كانت', async () => {
    const a = await real(), others = (await prisma.company.findMany({ where: { isDemo: false, id: { not: a.id } }, select: { id: true } })).map((x) => x.id);
    await prisma.company.updateMany({ where: { id: { in: others } }, data: { isDemo: true } });
    try { setEnv(); expect(await envOwner()).toBe(a.id); expect((await stateOf(a.w)).state).toBe('STOPPED'); } finally { await prisma.company.updateMany({ where: { id: { in: others } }, data: { isDemo: false } }); }
  });
  it('مفاتيح محفوظة تعذّرت قراءتها توقف الربط وتطلب إدخالها، ولا تُعوَّض بالبيئة', async () => {
    const a = await real();
    await saveCredentials(a.w, 'PETROAPP', petro); await setIntegrationEnabled(a.w, 'PETROAPP', true);
    await prisma.providerCredential.updateMany({ where: { companyId: a.id }, data: { sealed: 'Fe26.2*1*تالف' } });
    setEnv(a.id);
    const s = await stateOf(a.w);
    expect(s.state).toBe('NOT_READY'); expect(s.missing).toHaveLength(1); expect(s.missing[0].ar).toContain('إعادة إدخال');
    const e = await no(runSync(a.w, 'PETROAPP', { sleep }), 'NOT_CONNECTED'); expect(e.ar).toContain('إعادة إدخال');
    await saveCredentials(a.w, 'PETROAPP', petro);
    expect((await stateOf(a.w)).state).toBe('NEVER');
  });
});

describe('فاتورة معطوبة لا توقف المزامنة', () => {
  it('الحالة تُفحص أولًا، وغير المقروء المقبول يُعد «غير صالح»، والمؤشر يتقدم', async () => {
    const { w, v } = await real();
    const s = server((_p, from) => ({ last_page: 1, data: from !== TODAY ? [] : [bill(), bill({ status: 'draft', bill_date: null }), bill({ bill_date: '20/12/2026' }), bill({ cost: '1,234.50' }), bill({ cost: 'abc' }), null] }));
    const a = petroappAdapter(cfg, s.f, 0), l = await on(w, a);
    await mapVehicle(w, 'PETROAPP', v.id, '7');
    const r = await runSync(w, 'PETROAPP', { adapter: a, sleep });
    expect(r).toMatchObject({ result: 'PARTIAL', errorCode: null, added: 1, invalid: 3, fetched: 4 });
    expect((await link(l.id)).cursor).toBe(TODAY);
    expect((await prisma.syncRun.findUniqueOrThrow({ where: { id: r.runId } })).invalid).toBe(3);
    expect(await runSync(w, 'PETROAPP', { adapter: a, sleep })).toMatchObject({ added: 0, duplicates: 1, invalid: 3 });
  });
  it('عملية معكوسة (مبلغ سالب أو صفر) تُعد «غير صالحة» ولا تمر بصمت', async () => {
    const { w } = await real(), a = fuel(async () => [item({ amount: -5000 }), item({ amount: 0 })]);
    await on(w, a);
    expect(await runSync(w, 'WAIE', { adapter: a, sleep })).toMatchObject({ result: 'PARTIAL', invalid: 2, added: 0 });
  });
  it('إعادة المحاولة لا تعدّ غير الصالح مرتين', async () => {
    const { w } = await real(); let n = 0;
    const a = fuel(async ({ invalid }) => { invalid?.(2); if (!n++) throw new ProviderError('UNAVAILABLE'); return []; });
    await on(w, a);
    expect(await runSync(w, 'WAIE', { adapter: a, sleep })).toMatchObject({ attempts: 2, invalid: 2, fetched: 2 });
  });
  it.each<[string, unknown]>([['success ليست true', { success: false, data: { data: [] } }], ['البيانات ليست قائمة', { success: true, data: { data: {} } }], ['بلا بيانات', { success: true }]])('غلاف الرد نفسه غير صحيح (%s): يبقى خطأ واضحًا', async (_n, body) => {
    const s = server(() => json(body));
    expect((await err(petroappAdapter(cfg, s.f, 0).fetchRange(range))).code).toBe('BAD_RESPONSE');
  });
  it.each<[string, Partial<FuelItem>]>([
    ['مبلغ فوق حد السجل الواحد', { amount: MAX_AMOUNT + 1 }],
    ['مبلغ يتجاوز سعة العمود', { amount: 9_000_000_000 }],
    ['لترات تتجاوز سعة العمود', { quantityMl: 9_000_000_000 }],
    ['رقم عملية بنص معطوب', { externalId: 'x\ud800' }],
    ['رقم سيارة بنص معطوب', { externalVehicleId: '\udc00' }],
  ])('%s: يُرفض وحده، والبقية تُحفظ والمؤشر يتقدم', async (_n, bad) => {
    const { w, v } = await real(), a = fuel(async () => [item(), item(bad), item({ amount: MAX_AMOUNT, at: new Date(Date.now() - 9 * 3600_000) })]), l = await on(w, a);
    await mapVehicle(w, 'WAIE', v.id, '7');
    expect(await runSync(w, 'WAIE', { adapter: a, sleep })).toMatchObject({ result: 'PARTIAL', errorCode: null, added: 2, invalid: 1 });
    expect(await link(l.id)).toMatchObject({ cursor: TODAY, failures: 0, lastErrorCode: null });
    expect(await prisma.expense.count({ where: { companyId: w.user.companyId } })).toBe(2);
  });
});

describe('رمز دخول بتروآب', () => {
  it('رمز محفوظ أُلغي مبكرًا: دخول واحد من جديد وتكمل المزامنة', async () => {
    let valid = 'k1';
    const s = server((_p, _f, token) => (token === valid ? { data: [bill()], last_page: 1 } : json({}, 401))), a = petroappAdapter(cfg, s.f, 0);
    expect(await a.fetchRange(range)).toHaveLength(1); expect(await a.fetchRange(range)).toHaveLength(1);
    expect(s.logins).toBe(1);
    valid = 'k2';
    expect(await a.fetchRange(range)).toHaveLength(1);
    expect(s.logins).toBe(2);
  });
  it('رمز جديد مرفوض أيضًا: خطأ صلاحية بلا تكرار، ولا يبقى الرمز المرفوض', async () => {
    const s = server(() => json({}, 401)), a = petroappAdapter(cfg, s.f, 0);
    expect((await err(a.fetchRange(range))).code).toBe('AUTH');
    expect([s.logins, s.pages]).toEqual([1, 1]);
    expect((await err(a.fetchRange(range))).code).toBe('AUTH');
    expect([s.logins, s.pages]).toEqual([2, 2]);
  });
  it('حفظ القيم نفسها يعيد المحاولة فعلًا: يصفّر التباعد ويُسقط المحوّل القديم', async () => {
    const { id, w } = await real();
    expect((await saveCredentials(w, 'PETROAPP', petro)).changed.length).toBe(4);
    await setIntegrationEnabled(w, 'PETROAPP', true);
    const a = await adapterFor(id, 'PETROAPP'), l = await linkOf(id, 'PETROAPP');
    await prisma.providerLink.update({ where: { id: l.id }, data: { failures: 5, lastErrorCode: 'AUTH', nextRetryAt: new Date(Date.now() + 3600_000) } });
    expect((await saveCredentials(w, 'PETROAPP', petro)).changed).toEqual([]);
    expect(await link(l.id)).toMatchObject({ failures: 0, lastErrorCode: null, nextRetryAt: null, enabled: true });
    expect(await adapterFor(id, 'PETROAPP')).not.toBe(a);
    expect((await loadCredentials(id, 'PETROAPP'))!.values.password).toBe(petro.password);
  });
  it('إزالة المفاتيح تُسقط المحوّل من الذاكرة', async () => {
    const { id, w } = await real();
    await saveCredentials(w, 'PETROAPP', petro); const a = await adapterFor(id, 'PETROAPP');
    await clearCredentials(w, 'PETROAPP');
    const b = await adapterFor(id, 'PETROAPP'); expect(b).not.toBe(a); expect(b.readiness().ready).toBe(false);
  });
});

describe('حدود ما نقبله من المزوّد', () => {
  it.each<[string, (p: number) => { data: unknown; last_page: number }, number]>([
    ['صفحة أكبر بكثير من الموثق', () => ({ data: Array(101).fill(bill()), last_page: 1 }), 1],
    ['عدد صفحات غير معقول', () => ({ data: [], last_page: 501 }), 1],
    ['مجموع يوم غير معقول', () => ({ data: Array(100).fill(bill({ status: 'x' })), last_page: 400 }), 51],
  ])('%s: تتوقف النافذة', async (_n, page, asked) => {
    const s = server(page);
    expect((await err(petroappAdapter(cfg, s.f, 0).fetchRange(range))).code).toBe('BAD_RESPONSE'); expect(s.pages).toBe(asked);
  });
  it('نافذة تجاوزت وقتها تتوقف ولا تُعاد', async () => {
    let now = 0; const s = server(() => { now += 60; return { data: [], last_page: 400 }; });
    const e = await err(petroappAdapter(cfg, s.f, 0, { windowMs: 100, now: () => now }).fetchRange(range));
    expect(e.code).toBe('TIMEOUT'); expect(e.retryable).toBe(false); expect(s.pages).toBe(2);
  });
  it('النصوص الطويلة تُقصّ في الجدولين، ورقم السيارة الطويل يُرفض ولا يُقصّ', async () => {
    const { id, w, v } = await real();
    const a = fuel(async () => [item({ station: 'م'.repeat(9000), externalPlate: 'ب'.repeat(900), documentRef: 'د'.repeat(900) }), item({ externalVehicleId: '7'.repeat(LIMITS.vehicleId + 1) })]);
    await on(w, a); await mapVehicle(w, 'WAIE', v.id, '7');
    expect(await runSync(w, 'WAIE', { adapter: a, sleep })).toMatchObject({ added: 1, invalid: 1 });
    const t = await prisma.fuelTransaction.findFirstOrThrow({ where: { companyId: id }, include: { expense: true } });
    expect([t.station!.length, t.externalPlate!.length, t.documentRef!.length]).toEqual([LIMITS.station, LIMITS.plate, LIMITS.documentRef]);
    expect(t.expense!.description.length).toBeLessThan(LIMITS.station + 30);
    await no(mapVehicle(w, 'WAIE', v.id, '7'.repeat(LIMITS.vehicleId + 1)), /أطول/);
  });
  it('قصّ اسم المحطة في منتصف رمز لا يُسقط الدفعة', async () => {
    const { id, w } = await real(), a = fuel(async () => [item({ station: `${'a'.repeat(LIMITS.station - 1)}😀` })]);
    await on(w, a);
    expect(await runSync(w, 'WAIE', { adapter: a, sleep })).toMatchObject({ errorCode: null, unmatched: 1 });
    expect((await prisma.fuelTransaction.findFirstOrThrow({ where: { companyId: id } })).station).toBe('a'.repeat(LIMITS.station - 1));
  });
});

describe('Retry-After', () => {
  it.each<[string | null, number | undefined]>([[null, undefined], ['', undefined], ['كلام', undefined], ['7', 7000], ['0', 0], ['-5', 0], ['31536000', MAX_RETRY_AFTER_MS], ['99999999999999', MAX_RETRY_AFTER_MS], ['9'.repeat(400), MAX_RETRY_AFTER_MS], ['Wed, 21 Oct 2015 07:28:00 GMT', 0], ['Fri, 31 Dec 9999 23:59:59 GMT', MAX_RETRY_AFTER_MS]])('«%s» → %s', (v, want) => { expect(retryAfter(v)).toBe(want); });
  it.each([1e17, Infinity, NaN, 365 * 86400_000])('محوّل يضع %s مباشرة: السجل يُغلق والقفل يتحرر والموعد خلال يوم', async (ms) => {
    const { w } = await real(), a = fuel(async () => { const e = new ProviderError('RATE_LIMIT'); e.retryAfterMs = ms; throw e; }), l = await on(w, a);
    const r = await runSync(w, 'WAIE', { adapter: a, sleep });
    expect(r).toMatchObject({ result: 'FAILED', errorCode: 'RATE_LIMIT' });
    expect((await prisma.syncRun.findUniqueOrThrow({ where: { id: r.runId } })).finishedAt).not.toBeNull();
    const x = await link(l.id); expect(x.lockedUntil).toBeNull(); expect(x.failures).toBe(1);
    expect(x.nextRetryAt!.getTime()).toBeGreaterThan(Date.now()); expect(x.nextRetryAt!.getTime()).toBeLessThanOrEqual(Date.now() + MAX_RETRY_AFTER_MS);
  });
});

describe('تعارض داخل المصدر نفسه', () => {
  const at = new Date(Date.now() - 5 * 3600_000);
  const two = () => [item({ externalId: uid('h'), at, amount: 10000 }), item({ externalId: uid('h'), at, amount: 11550, quantityMl: 49570 })];
  const synth = (items: FuelItem[]) => fuel(async () => items, { provider: 'PETROAPP', syntheticIds: true });
  it('الخياران مختلفان بالعربية والإنجليزية، ولو تطابقت كل البيانات', () => {
    const [a, b] = two().map((x) => ({ ...x, provider: 'PETROAPP' }));
    for (const l of ['ar', 'en'] as const) { expect(keepRecordLabel(a, 0, l)).not.toBe(keepRecordLabel(b, 1, l)); expect(keepRecordLabel(a, 0, l)).not.toBe(keepRecordLabel(a, 1, l)); expect(keepRecordLabel(b, 1, l)).toContain('115.50'); expect(keepRecordLabel(b, 1, l)).toContain('49.57'); }
    expect(keepRecordLabel({ ...a, quantityMl: null }, 0, 'en')).not.toContain(' L ');
  });
  it('سبب الرفض يصف الحالة: تعديل لدى المصدر، لا «بين مزوّدين»', async () => {
    const { id, w, v } = await real(), a = synth(two()); await on(w, a); await mapVehicle(w, 'PETROAPP', v.id, '7');
    expect((await runSync(w, 'PETROAPP', { adapter: a, sleep })).conflicts).toBe(1);
    const [x, y] = await prisma.fuelTransaction.findMany({ where: { companyId: id }, orderBy: { amount: 'asc' } });
    await resolveConflict(w, x.id, 'SAME', y.id);
    const [ex, ey] = [await prisma.expense.findUniqueOrThrow({ where: { id: x.expenseId! } }), await prisma.expense.findUniqueOrThrow({ where: { id: y.expenseId! } })];
    expect([ex.status, ey.status]).toEqual(['REJECTED', 'PENDING']);
    expect(ex.reviewNote).toContain('المصدر ذاته'); expect(ex.reviewNote).not.toContain('بين مزوّدين');
  });
  it('عمليات وصلت قبل ربط السيارة: ربطها يكشف التعارض نفسه', async () => {
    const { id, w, v } = await real(), a = synth(two()); await on(w, a);
    expect(await runSync(w, 'PETROAPP', { adapter: a, sleep })).toMatchObject({ unmatched: 2, conflicts: 0 });
    expect((await mapVehicle(w, 'PETROAPP', v.id, '7')).attached).toBe(2);
    expect(await prisma.fuelTransaction.count({ where: { companyId: id, conflictState: 'OPEN' } })).toBe(2);
  });
});

describe('حسم التعارض: عملية واحدة تُحسب مرة واحدة، لا صفرًا ولا مرتين', () => {
  const at = new Date(Date.now() - 5 * 3600_000);
  const ver = (amount: number) => item({ externalId: uid('h'), at, amount, quantityMl: null });
  /** سيارة مربوطة ومزوّد بلا أرقام عمليات. push: مزامنة تجلب نسخة جديدة وتعيد سجلها */
  async function bed() {
    const { id, w, v } = await real(); let next: FuelItem[] = [];
    const a = fuel(async () => next, { provider: 'PETROAPP', syntheticIds: true }); await on(w, a); await mapVehicle(w, 'PETROAPP', v.id, '7');
    const push = async (...items: FuelItem[]) => { next = items; await runSync(w, 'PETROAPP', { adapter: a, sleep }); return prisma.fuelTransaction.findMany({ where: { companyId: id, externalId: { in: items.map((i) => i.externalId) } }, orderBy: { id: 'asc' } }); };
    const row = (x: { id: number }) => prisma.fuelTransaction.findUniqueOrThrow({ where: { id: x.id }, include: { expense: true } });
    const live = async () => (await prisma.expense.findMany({ where: { companyId: id, status: { not: 'REJECTED' } } })).map((e) => e.total);
    return { w, push, row, live };
  }
  it('إبقاء سجل رُفض مصروفه من قبل يُمنع من الجهتين، ولا يتغير شيء، وإبقاء الآخر يعمل', async () => {
    for (const from of [0, 1]) {
      const { w, push, row, live } = await bed(), pair = await push(ver(10000), ver(12000)), [x, y] = pair;
      await decideExpense(w, x.expenseId!, false, 'رُفض بالخطأ');
      const e = await no(resolveConflict(w, pair[from].id, 'SAME', x.id), 'KEEP_REJECTED'); expect(e.ar).toContain('أبقِ السجل الآخر');
      expect([(await row(x)).conflictState, (await row(y)).conflictState]).toEqual(['OPEN', 'OPEN']); expect(await live()).toEqual([12000]);
      await resolveConflict(w, pair[from].id, 'SAME', y.id);
      expect(await live()).toEqual([12000]); expect((await row(x)).conflictState).toBe('SAME');
    }
  });
  it('أو يُعاد فتح المرفوض أولًا ثم يُبقى هو', async () => {
    const { w, push, live } = await bed(), [x] = await push(ver(10000), ver(12000));
    await decideExpense(w, x.expenseId!, false, 'رُفض بالخطأ'); await reopenFuel(w, x.expenseId!, 'هو الصحيح');
    await resolveConflict(w, x.id, 'SAME', x.id);
    expect(await live()).toEqual([10000]);
  });
  it('مصروفان رفضهما المالك معًا: التعارض يُحسم ولا يُحبس، ويُعاد فتح واحد فقط', async () => {
    const { w, push, live } = await bed(), [x, y] = await push(ver(10000), ver(12000));
    for (const t of [x, y]) await decideExpense(w, t.expenseId!, false, 'ليست لنا');
    await resolveConflict(w, x.id, 'SAME', x.id); expect(await live()).toEqual([]);
    await reopenFuel(w, x.expenseId!, 'لنا فعلًا'); await no(reopenFuel(w, y.expenseId!, 'لنا فعلًا'), 'DUPLICATE');
    expect(await live()).toEqual([10000]);
  });
  it('ثلاث نسخ: استبعاد نسخة ينقل تعارضها المفتوح للباقية، ولا تُحسب إلا واحدة', async () => {
    const { w, push, row, live } = await bed(), [x] = await push(ver(10000)), [y] = await push(ver(12000)), [z] = await push(ver(14000));
    expect((await row(z)).conflictWithId).toBe(x.id);
    await resolveConflict(w, y.id, 'SAME', y.id);
    expect(await row(x)).toMatchObject({ conflictState: 'SAME', conflictWithId: y.id }); expect(await row(z)).toMatchObject({ conflictState: 'OPEN', conflictWithId: y.id });
    await no(reopenFuel(w, x.expenseId!, 'محاولة'), 'DUPLICATE');
    await resolveConflict(w, z.id, 'SAME', z.id);
    expect(await live()).toEqual([14000]);
    for (const t of [x, y]) await no(reopenFuel(w, t.expenseId!, 'محاولة'), 'DUPLICATE');
  });
  it('نسخة تصل بعد الحسم تُقارن بالسجل القائم، لا بالمستبعد', async () => {
    const { w, push, row } = await bed(), [x, y] = await push(ver(10000), ver(12000));
    await resolveConflict(w, x.id, 'SAME', y.id);
    const [z] = await push(ver(14000));
    expect(await row(z)).toMatchObject({ conflictState: 'OPEN', conflictWithId: y.id });
  });
  it('استبعاد معتمد يُمنع ولا يتغير شيء', async () => {
    const { w, push, row, live } = await bed(), [x] = await push(ver(10000));
    await decideExpense(w, x.expenseId!, true); const [y] = await push(ver(12000));
    await no(resolveConflict(w, y.id, 'SAME', y.id), 'APPROVED');
    expect([(await row(x)).conflictState, (await row(y)).conflictState]).toEqual(['OPEN', 'OPEN']); expect((await live()).sort()).toEqual([10000, 12000]);
  });
});

describe('قفل المزامنة وسجلها', () => {
  const running = (companyId: number) => prisma.syncRun.create({ data: { companyId, provider: 'WAIE', trigger: 'MANUAL', result: 'RUNNING' } });
  const result = async (id: number) => (await prisma.syncRun.findUniqueOrThrow({ where: { id } })).result;
  it('سجل بقي «جارية» بعد موت الخادم: يُغلق عند العرض إذا انتهى القفل، ولا يُمس إن كان القفل قائمًا', async () => {
    const { id, w } = await real(), l = await linkOf(id, 'WAIE'), r = await running(id);
    await prisma.providerLink.update({ where: { id: l.id }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
    expect((await integrationOverview(w)).runs[0].result).toBe('RUNNING');
    await prisma.providerLink.update({ where: { id: l.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    const shown = (await integrationOverview(w)).runs[0];
    expect(shown).toMatchObject({ id: r.id, result: 'FAILED', errorCode: 'INTERNAL' }); expect(shown.finishedAt).not.toBeNull();
  });
  it('وعند المزامنة التالية أيضًا، ولشركتها فقط', async () => {
    const a = await real(), b = await real(), ra = await running(a.id), rb = await running(b.id), x = fuel(async () => []); await on(a.w, x);
    expect((await runSync(a.w, 'WAIE', { adapter: x, sleep })).result).toBe('OK');
    expect([await result(ra.id), await result(rb.id)]).toEqual(['FAILED', 'RUNNING']);
  });
  it('نبضة أثناء النافذة تمدّد القفل', async () => {
    const { w } = await real(); const seen: number[] = []; let id = 0;
    const a = fuel(async ({ beat }) => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 5)); await beat!(); seen.push((await link(id)).lockedUntil!.getTime()); } return []; });
    id = (await on(w, a)).id;
    expect((await runSync(w, 'WAIE', { adapter: a, sleep, beatMs: 0 })).result).toBe('OK');
    expect(seen[1]).toBeGreaterThan(seen[0]); expect(seen[2]).toBeGreaterThan(seen[1]);
    expect((await link(id)).lockedUntil).toBeNull();
  });
  it('تشغيل فقد قفله يتوقف، ولا يحرر قفل غيره ولا يغيّر المؤشر', async () => {
    const { w } = await real(), other = new Date(Date.now() + 5 * 60_000); let id = 0;
    const a = fuel(async ({ beat }) => { await prisma.providerLink.update({ where: { id }, data: { lockedUntil: other } }); await beat!(); return [item()]; });
    id = (await on(w, a)).id;
    const r = await runSync(w, 'WAIE', { adapter: a, sleep, beatMs: 0 });
    expect(r).toMatchObject({ result: 'FAILED', attempts: 1, added: 0, unmatched: 0 });
    expect(await link(id)).toMatchObject({ lockedUntil: other, cursor: null, failures: 0 });
  });
  it('فشل الإغلاق نفسه: نتيجة «فشلت» والقفل محرر، بلا خطأ عام', async () => {
    const { id: cid, w } = await real(), log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = fuel(async () => { await prisma.syncRun.deleteMany({ where: { companyId: cid } }); return []; }), l = await on(w, a);
    expect(await runSync(w, 'WAIE', { adapter: a, sleep })).toMatchObject({ result: 'FAILED', errorCode: 'INTERNAL' });
    expect(await link(l.id)).toMatchObject({ lockedUntil: null, lastErrorCode: 'INTERNAL' }); expect(log).toHaveBeenCalled();
  });
  it('تجاوز مدة التشغيل: يتوقف بعد تقدّم فعلي، وكل مزامنة تصل ليوم أحدث حتى تكتمل', async () => {
    const { w } = await real(); let days = 0;
    const a = fuel(async () => { days++; await new Promise((r) => setTimeout(r, 30)); return []; }, { windowDays: 1, firstImportDays: 5 }), l = await on(w, a);
    expect(await runSync(w, 'WAIE', { adapter: a, sleep, budgetMs: 10 })).toMatchObject({ result: 'FAILED', errorCode: 'TIMEOUT' });
    expect(days).toBe(1); expect((await link(l.id)).cursor).toBe(back(5));
    await rest(l.id); days = 0;
    expect((await runSync(w, 'WAIE', { adapter: a, sleep, budgetMs: 10 })).errorCode).toBe('TIMEOUT');
    expect(days).toBe(5); expect((await link(l.id)).cursor).toBe(back(4)); // ثلاثة أيام تداخل، ويوم المؤشر، ثم يوم جديد
    await rest(l.id);
    expect((await runSync(w, 'WAIE', { adapter: a, sleep })).result).toBe('OK'); expect((await link(l.id)).cursor).toBe(TODAY);
  });
  it('خطأ أثناء أيام التداخل لا يُرجع المؤشر للخلف', async () => {
    const { w } = await real(); let n = 0;
    const a = fuel(async () => { if (++n === 2) throw new ProviderError('BAD_RESPONSE'); return []; }, { windowDays: 1 }), l = await on(w, a);
    await prisma.providerLink.update({ where: { id: l.id }, data: { cursor: TODAY } });
    expect((await runSync(w, 'WAIE', { adapter: a, sleep })).errorCode).toBe('BAD_RESPONSE');
    expect((await link(l.id)).cursor).toBe(TODAY);
  });
});

describe('نسخ متعددة تصل معًا', () => {
  const synth = (items: () => FuelItem[]) => fuel(async () => items(), { provider: 'PETROAPP', syntheticIds: true });
  const all = (companyId: number) => prisma.fuelTransaction.findMany({ where: { companyId }, include: { expense: true }, orderBy: { id: 'asc' } });
  const three = () => { const at = new Date(Date.now() - 5 * 3600_000); return [10000, 12000, 14000].map((amount) => item({ at, amount })); };
  /** يحسم المالك كل المفتوح ويُبقي أول نسخة قائمة، ثم يعتمد كل ما بقي معلّقًا */
  const settle = async (w: Ctx, cid: number) => {
    for (let k = 0; k < 5; k++) { const o = (await all(cid)).find((r) => r.conflictState === 'OPEN'); if (!o) break; await resolveConflict(w, o.id, 'SAME', o.conflictWithId!); }
    for (const r of await all(cid)) if (r.expense?.status === 'PENDING') await decideExpense(w, r.expenseId!, true);
    return (await all(cid)).filter((r) => r.expense?.status === 'APPROVED').length;
  };
  it('ثلاث نسخ في مزامنة واحدة: كلها تُنبّه، ولا تُعتمد إلا واحدة', async () => {
    const { id, w, v } = await real(), a = synth(three); await on(w, a); await mapVehicle(w, 'PETROAPP', v.id, '7');
    expect(await runSync(w, 'PETROAPP', { adapter: a, sleep })).toMatchObject({ added: 3, conflicts: 2 });
    expect((await all(id)).map((r) => r.conflictState)).toEqual(['OPEN', 'OPEN', 'OPEN']);
    expect(await settle(w, id)).toBe(1);
  });
  it('وصلت قبل ربط السيارة ثم رُبطت: الحكم نفسه', async () => {
    const { id, w, v } = await real(), a = synth(three); await on(w, a); await runSync(w, 'PETROAPP', { adapter: a, sleep });
    await mapVehicle(w, 'PETROAPP', v.id, '7');
    expect((await all(id)).map((r) => r.conflictState)).toEqual(['OPEN', 'OPEN', 'OPEN']); expect(await settle(w, id)).toBe(1);
  });
  it('حسمان في اللحظة نفسها على نسخ مترابطة: لا تبقى نسختان تُحسبان', async () => {
    const { id, w, v } = await real(), a = synth(three); await on(w, a); await mapVehicle(w, 'PETROAPP', v.id, '7'); await runSync(w, 'PETROAPP', { adapter: a, sleep });
    const [x, y, z] = await all(id); expect(z.conflictWithId).toBe(x.id);
    await Promise.allSettled([resolveConflict(w, x.id, 'SAME', y.id), resolveConflict(w, z.id, 'SAME', z.id)]);
    expect(await settle(w, id)).toBe(1);
  });
  it('سجل حُكم بأنه مختلف لا يتغير رابطه عند حسم تعارض آخر', async () => {
    const { id, w, v } = await real(), at = new Date(Date.now() - 5 * 3600_000); let next = [item({ at, amount: 10000 }), item({ at, amount: 12000 })];
    const a = synth(() => next); await on(w, a); await mapVehicle(w, 'PETROAPP', v.id, '7'); await runSync(w, 'PETROAPP', { adapter: a, sleep });
    const [x, y] = await all(id); await resolveConflict(w, x.id, 'DIFFERENT');
    const c = await prisma.fuelTransaction.create({ data: { companyId: id, provider: 'WAIE', externalId: uid('f'), externalVehicleId: '7', vehicleId: v.id, at, amount: 12100, conflictState: 'OPEN', conflictWithId: y.id } });
    await resolveConflict(w, c.id, 'SAME', c.id);
    expect(await prisma.fuelTransaction.findUnique({ where: { id: x.id } })).toMatchObject({ conflictState: 'DIFFERENT', conflictWithId: y.id });
  });
});

describe('السر لا يُرسل لعنوان جديد', () => {
  it.each(['WAIE', 'AWTL'])('%s: إضافة عنوان لأول مرة أو تغييره أو حذفه يطلب المفتاح من جديد', async (p) => {
    const { id, w } = await real(), get = async () => (await loadCredentials(id, p as ProviderKey))!.values;
    await saveCredentials(w, p, { apiKey: 'KEY-1' });
    await no(saveCredentials(w, p, { apiKey: '', baseUrl: 'https://other.example' }), 'SECRET_AGAIN');
    expect(await get()).toEqual({ apiKey: 'KEY-1' });
    await saveCredentials(w, p, { apiKey: 'KEY-1', baseUrl: 'https://good.example' });
    await no(saveCredentials(w, p, { apiKey: '', baseUrl: 'https://other.example' }), 'SECRET_AGAIN');
    await no(saveCredentials(w, p, { apiKey: '', baseUrl: '' }), 'SECRET_AGAIN');
    await saveCredentials(w, p, { apiKey: '', baseUrl: 'https://good.example/' });
    expect(await get()).toEqual({ apiKey: 'KEY-1', baseUrl: 'https://good.example' });
  });
});
