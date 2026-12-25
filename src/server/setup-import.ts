import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, hashPassword, normalizePhone, requirePerm, tempPassword } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { isOnlineDemo } from '@/lib/online';
import type { Perm } from '@/lib/perms';
import { dayEndExclusive, dayStart, isDay, riyadhLocalToDate } from '@/lib/time';
import { latinDigits, readTable } from './orders';
import { validateVehicle } from './vehicles';

/**
 * استيراد بيانات البداية: السيارات، ثم المناديب، ثم العهد السابقة.
 * رفع ← معاينة لا تغيّر شيئًا ← اعتماد. عند الاعتماد يُعاد التحقق داخل المعاملة نفسها، ويُحفظ الكل أو لا شيء.
 * رفع الملف نفسه مرتين لا يكرر شيئًا: السجل المطابق يُتجاوز، والمتعارض يُرفض مع السبب، ولا يُعدَّل أي سجل قائم.
 */
export type SetupKind = 'VEHICLES' | 'DRIVERS' | 'CUSTODY';
export const SETUP: Record<SetupKind, { perm: Perm; cols: readonly string[]; required: number; timeCols: number[] }> = {
  VEHICLES: { perm: 'vehicles.manage', cols: ['code', 'plate', 'make', 'model', 'year', 'ownership', 'notes'], required: 6, timeCols: [] },
  DRIVERS: { perm: 'users.manage', cols: ['driver_code', 'name', 'phone'], required: 3, timeCols: [] },
  CUSTODY: { perm: 'custody.manage', cols: ['vehicle_code', 'driver_code', 'start', 'end', 'start_odometer', 'end_odometer', 'notes'], required: 4, timeCols: [3, 4] },
};
export const isSetupKind = (k: unknown): k is SetupKind => typeof k === 'string' && k in SETUP;
export const setupKinds = (ctx: Ctx) => (Object.keys(SETUP) as SetupKind[]).filter((k) => ctx.kind !== 'DRIVER' && ctx.perms.has(SETUP[k].perm));
/** نسخة العرض المستضافة موارد محدودة وزوار مشتركون، فحدّها أصغر */
export const MAX_SETUP_ROWS = isOnlineDemo() ? 50 : 2000;
const MAX_BYTES = isOnlineDemo() ? 512 * 1024 : 3 * 1024 * 1024;
/** حساب مستورد لم تصدر له كلمة مرور بعد: قيمة لا تطابق أي كلمة، فلا يمكن الدخول به */
const NO_PASSWORD = '!';

export type SetupIssue = { row: number; type: 'error' | 'exists'; ar: string; en: string };
type Raw = { row: number; v: string[] };
type Vehicle = ReturnType<typeof validateVehicle>;
type Driver = { driverCode: string; name: string; phone: string };
type Past = { vehicleId: number; driverId: number; start: string; end: string | null; startOdometer: number | null; endOdometer: number | null; notes: string | null };
type Checked<T> = { ok: { row: number; d: T }[]; issues: SetupIssue[] };

const OWNERSHIP: Record<string, string> = { rented: 'RENTED', 'مؤجرة': 'RENTED', 'مستأجرة': 'RENTED', 'إيجار': 'RENTED', 'ايجار': 'RENTED', owned: 'OWNED', 'مملوكة': 'OWNED', 'ملك': 'OWNED' };
const digits = latinDigits; // الأرقام العربية والفارسية إلى لاتينية
const plateKey = (p: string) => digits(p).replace(/[\s-]+/g, '').toUpperCase();

/** تكرار داخل الملف: الصفان المتطابقان يُحسبان مرة، والمتعارضان يُرفضان معًا لأننا لا نعرف الصحيح منهما */
function dedupe<T>(rows: { row: number; d: T }[], keys: ((d: T) => string)[], issues: SetupIssue[]) {
  const bad = new Set<number>(), same = new Set<number>();
  for (const key of keys) {
    const seen = new Map<string, { row: number; d: T }>();
    for (const r of rows) {
      const k = key(r.d), f = seen.get(k);
      if (!f) seen.set(k, r);
      else if (JSON.stringify(f.d) === JSON.stringify(r.d)) same.add(r.row);
      else { bad.add(f.row); bad.add(r.row); }
    }
  }
  for (const row of bad) issues.push({ row, type: 'error', ar: 'متعارض مع صف آخر في الملف له الرقم نفسه.', en: 'Conflicts with another row in the file that has the same identifier.' });
  for (const row of same) if (!bad.has(row)) issues.push({ row, type: 'exists', ar: 'صف مكرر في الملف.', en: 'Duplicate row in the file.' });
  return rows.filter((r) => !bad.has(r.row) && !same.has(r.row));
}
const fail = (issues: SetupIssue[], row: number, e: unknown) => { if (!(e instanceof DomainError)) throw e; issues.push({ row, type: 'error', ar: e.ar, en: e.en }); };

async function checkVehicles(tx: Tx, cid: number, raw: Raw[]): Promise<Checked<Vehicle>> {
  const issues: SetupIssue[] = [], ok: { row: number; d: Vehicle }[] = [];
  for (const { row, v } of raw) {
    try { ok.push({ row, d: validateVehicle({ code: digits(v[0]), plate: v[1], make: v[2], model: v[3], year: Number(digits(v[4])), ownership: OWNERSHIP[v[5].toLowerCase()] ?? v[5], notes: v[6] }) }); } catch (e) { fail(issues, row, e); }
  }
  const all = await tx.vehicle.findMany({ where: { companyId: cid }, select: { id: true, code: true, plate: true } });
  const byCode = new Map(all.map((x) => [x.code, x.id])), byPlate = new Map(all.map((x) => [plateKey(x.plate), x.id]));
  const fresh = dedupe(ok, [(d) => d.code, (d) => plateKey(d.plate)], issues).filter(({ row, d }) => {
    const a = byCode.get(d.code), b = byPlate.get(plateKey(d.plate));
    if (a === undefined && b === undefined) return true;
    issues.push(a === b ? { row, type: 'exists', ar: `السيارة ${d.code} مسجلة مسبقًا، ولن تُعدّل.`, en: `Vehicle ${d.code} is already registered and will not be changed.` }
      : { row, type: 'error', ar: `الرقم ${d.code} أو اللوحة مسجل لسيارة أخرى.`, en: `Number ${d.code} or the plate belongs to another vehicle.` });
    return false;
  });
  return { ok: fresh, issues };
}

async function checkDrivers(tx: Tx, cid: number, raw: Raw[]): Promise<Checked<Driver>> {
  const issues: SetupIssue[] = [], ok: { row: number; d: Driver }[] = [];
  const err = (row: number, ar: string, en: string) => issues.push({ row, type: 'error', ar, en });
  for (const { row, v } of raw) {
    const driverCode = digits(v[0]), name = v[1].replace(/\s+/g, ' '), phone = normalizePhone(v[2]);
    if (!/^[A-Za-z0-9-]{2,20}$/.test(driverCode)) err(row, 'رقم المندوب: من 2 إلى 20 من الحروف الإنجليزية والأرقام والشرطة.', 'Driver ID: 2 to 20 letters, digits or dashes.');
    else if (name.length < 2 || name.length > 80) err(row, 'اسم المندوب مطلوب.', 'Driver name is required.');
    else if (!phone) err(row, 'رقم الجوال غير صحيح. الصيغة: 05XXXXXXXX', 'Invalid mobile number. Format: 05XXXXXXXX');
    else ok.push({ row, d: { driverCode, name, phone } });
  }
  const mine = new Map((await tx.user.findMany({ where: { companyId: cid, driverCode: { not: null } }, select: { id: true, driverCode: true } })).map((u) => [u.driverCode!, u.id]));
  // الجوال فريد في المنصة كلها، لكن لا نقرأ إلا أرقام الملف نفسه، لا مستخدمي كل الشركات
  const inFile = [...new Set(ok.map((x) => x.d.phone))], phones = new Map<string, { id: number; companyId: number }>();
  for (let i = 0; i < inFile.length; i += 900) for (const u of await tx.user.findMany({ where: { phone: { in: inFile.slice(i, i + 900) } }, select: { id: true, phone: true, companyId: true } })) phones.set(u.phone, u);
  const fresh = dedupe(ok, [(d) => d.driverCode, (d) => d.phone], issues).filter(({ row, d }) => {
    const a = mine.get(d.driverCode), owner = phones.get(d.phone), b = owner?.id;
    if (a === undefined && b === undefined) return true;
    // رقم مسجل في شركة أخرى: يُرفض برسالة محايدة لا تؤكد وجوده هناك
    if (owner && owner.companyId !== cid) err(row, 'لا يمكن استخدام رقم الجوال في هذا الصف. راجعه أو تواصل مع الدعم.', 'The mobile number in this row cannot be used. Check it or contact support.');
    else if (a === b) issues.push({ row, type: 'exists', ar: `المندوب ${d.driverCode} مسجل مسبقًا، ولن يُعدّل.`, en: `Driver ${d.driverCode} is already registered and will not be changed.` });
    else err(row, `رقم المندوب ${d.driverCode} أو جواله مسجل لحساب آخر.`, `Driver ID ${d.driverCode} or its mobile belongs to another account.`);
    return false;
  });
  return { ok: fresh, issues };
}

const readingsOf = (d: Past) => [
  ...(d.startOdometer != null ? [{ value: d.startOdometer, at: new Date(d.start), source: 'PICKUP' }] : []),
  ...(d.end && d.endOdometer != null ? [{ value: d.endOdometer, at: new Date(d.end), source: 'RETURN' }] : []),
];
const FAR = new Date('2999-01-01T00:00:00Z').getTime();
async function checkCustody(tx: Tx, cid: number, raw: Raw[], now = new Date()): Promise<Checked<Past>> {
  const issues: SetupIssue[] = [], ok: { row: number; d: Past }[] = [];
  const err = (row: number, ar: string, en: string) => { issues.push({ row, type: 'error', ar, en }); };
  const vs = new Map((await tx.vehicle.findMany({ where: { companyId: cid }, select: { id: true, code: true, opStatus: true, archived: true } })).map((v) => [v.code, v]));
  const ds = new Map((await tx.user.findMany({ where: { companyId: cid, driverCode: { not: null }, role: { kind: 'DRIVER' } }, select: { id: true, driverCode: true, active: true } })).map((u) => [u.driverCode!, u]));
  const codeOf = new Map([...vs.values()].map((v) => [v.id, v.code])), drvOf = new Map([...ds.values()].map((d) => [d.id, d.driverCode!]));
  for (const { row, v: raws } of raw) {
    const v = raws.map(digits), car = vs.get(v[0]), drv = ds.get(v[1]);
    if (!car) { err(row, `السيارة ${v[0] || '(فارغ)'} غير مسجلة. استورد السيارات أولًا.`, `Vehicle ${v[0] || '(empty)'} is not registered. Import vehicles first.`); continue; }
    if (!drv) { err(row, `المندوب ${v[1] || '(فارغ)'} غير مسجل. استورد المناديب أولًا.`, `Driver ${v[1] || '(empty)'} is not registered. Import drivers first.`); continue; }
    // تاريخ بلا وقت: البداية أول اليوم، والنهاية آخره
    const start = isDay(v[2]) ? dayStart(v[2]) : riyadhLocalToDate(v[2]), end = !v[3] ? null : isDay(v[3]) ? dayEndExclusive(v[3]) : riyadhLocalToDate(v[3]);
    if (!start || (v[3] && !end)) { err(row, 'التاريخ غير صحيح. الصيغة: YYYY-MM-DD أو YYYY-MM-DD HH:mm', 'Invalid date. Format: YYYY-MM-DD or YYYY-MM-DD HH:mm'); continue; }
    if (start > now || (end && end > now)) { err(row, 'التاريخ في المستقبل. للعهدة القائمة اترك النهاية فارغة.', 'Date is in the future. For a current custody leave the end empty.'); continue; }
    if (end && end <= start) { err(row, 'نهاية العهدة قبل بدايتها.', 'Custody ends before it starts.'); continue; }
    const odo = (s: string) => (s === '' ? null : /^\d{1,7}$/.test(s.replace(/[,٬]/g, '')) ? Number(s.replace(/[,٬]/g, '')) : NaN), a = odo(v[4]), z = odo(v[5]);
    if (Number.isNaN(a) || Number.isNaN(z) || (z != null && !end) || (a != null && z != null && z < a)) { err(row, 'قراءة العداد غير صحيحة.', 'Invalid odometer reading.'); continue; }
    if (!end && (car.archived || car.opStatus !== 'ACTIVE')) { err(row, `السيارة ${car.code} غير جاهزة، فلا تُسجّل عليها عهدة قائمة.`, `Vehicle ${car.code} is not ready, so it cannot have a current custody.`); continue; }
    if (!end && !drv.active) { err(row, `حساب المندوب ${v[1]} معطّل، فلا تُسجّل عليه عهدة قائمة.`, `Driver ${v[1]} is deactivated and cannot have a current custody.`); continue; }
    ok.push({ row, d: { vehicleId: car.id, driverId: drv.id, start: start.toISOString(), end: end?.toISOString() ?? null, startOdometer: a, endOdometer: z, notes: raws[6]?.slice(0, 300) || null } });
  }
  type Span = { row: number | null; vehicleId: number; driverId: number; s: number; e: number };
  const old = await tx.custody.findMany({ where: { vehicle: { companyId: cid }, status: { not: 'CANCELLED' } }, select: { vehicleId: true, driverId: true, startAt: true, endAt: true } });
  const known = new Set(old.map((c) => `${c.vehicleId}|${c.driverId}|${c.startAt?.toISOString()}`));
  const rows = dedupe(ok, [(d) => `${d.vehicleId}|${d.driverId}|${d.start}`], issues).filter(({ row, d }) => {
    if (!known.has(`${d.vehicleId}|${d.driverId}|${d.start}`)) return true;
    issues.push({ row, type: 'exists', ar: 'العهدة مسجلة مسبقًا، ولن تُعدّل.', en: 'This custody is already registered and will not be changed.' });
    return false;
  });
  // تعيين بانتظار الاستلام ليس له بداية: يحجز السيارة والمندوب من الآن
  const spans: Span[] = [...old.map((c) => ({ row: null, vehicleId: c.vehicleId, driverId: c.driverId, s: c.startAt?.getTime() ?? now.getTime(), e: c.endAt?.getTime() ?? FAR })),
    ...rows.map(({ row, d }) => ({ row, vehicleId: d.vehicleId, driverId: d.driverId, s: Date.parse(d.start), e: d.end ? Date.parse(d.end) : FAR }))];
  const clash = new Map<number, string[]>();
  for (const who of ['vehicleId', 'driverId'] as const) {
    const groups = new Map<number, Span[]>();
    for (const s of spans) (groups.get(s[who]) ?? groups.set(s[who], []).get(s[who])!).push(s);
    for (const [id, g] of groups) {
      g.sort((a, b) => a.s - b.s);
      let top: Span | null = null; // العهدة الأبعد نهاية حتى الآن
      for (const x of g) {
        if (top && x.s < top.e) for (const [hit, other] of [[x, top], [top, x]] as const) if (hit.row != null) {
          const where = other.row != null ? ['مع الصف ' + other.row, `with row ${other.row}`] : ['مع عهدة مسجلة', 'with a registered custody'];
          if (!clash.has(hit.row)) clash.set(hit.row, who === 'vehicleId' ? [`السيارة ${codeOf.get(id)} لها عهدتان متداخلتان ${where[0]}. اكتب الوقت إن تبدّلت في اليوم نفسه.`, `Vehicle ${codeOf.get(id)} has overlapping custodies ${where[1]}. Add the time if it changed hands on the same day.`]
            : [`المندوب ${drvOf.get(id)} له عهدتان متداخلتان ${where[0]}.`, `Driver ${drvOf.get(id)} has overlapping custodies ${where[1]}.`]);
        }
        if (!top || x.e > top.e) top = x;
      }
    }
  }
  // العداد لا ينقص مع الزمن، لا داخل الملف ولا مع القراءات المسجلة
  const line = new Map<number, { row: number | null; at: number; value: number }[]>();
  const put = (id: number, x: { row: number | null; at: number; value: number }) => { (line.get(id) ?? line.set(id, []).get(id)!).push(x); };
  for (const { row, d } of rows) if (!clash.has(row)) for (const x of readingsOf(d)) put(d.vehicleId, { row, at: x.at.getTime(), value: x.value });
  if (line.size) for (const o of await tx.odometerReading.findMany({ where: { vehicle: { companyId: cid }, supersededById: null }, select: { vehicleId: true, at: true, value: true } })) if (line.has(o.vehicleId)) put(o.vehicleId, { row: null, at: o.at.getTime(), value: o.value });
  // مرور واحد: رفض قراءة يكشف ما قبلها، فنقارن بآخر قراءة باقية. الباقي لا ينقص، فلا يرفضه الفحص نفسه عند الاعتماد
  for (const [id, list] of line) {
    list.sort((a, b) => a.at - b.at || a.value - b.value);
    const kept: typeof list = [];
    for (const x of list) {
      let keep = true;
      for (let top = kept.at(-1); top && keep && x.value < top.value; top = kept.at(-1)) {
        if (x.row == null && top.row == null) break;
        for (const y of [top, x]) if (y.row != null && !clash.has(y.row)) clash.set(y.row, [`عداد السيارة ${codeOf.get(id)} ينقص مع الزمن: ${top.value} ثم ${x.value}.`, `Odometer of vehicle ${codeOf.get(id)} goes backwards: ${top.value} then ${x.value}.`]);
        if (top.row != null) kept.pop();
        if (x.row != null) keep = false;
      }
      if (keep) kept.push(x);
    }
  }
  for (const [row, [ar, en]] of clash) err(row, ar, en);
  return { ok: rows.filter((r) => !clash.has(r.row)), issues };
}

const check = (tx: Tx, kind: SetupKind, cid: number, raw: Raw[]): Promise<Checked<Vehicle | Driver | Past>> =>
  kind === 'VEHICLES' ? checkVehicles(tx, cid, raw) : kind === 'DRIVERS' ? checkDrivers(tx, cid, raw) : checkCustody(tx, cid, raw);

export async function previewSetup(ctx: Ctx, input: { kind: string; fileName: string; buf: Buffer }) {
  if (!isSetupKind(input.kind)) throw new DomainError('اختر نوع الملف.', 'Choose the file type.');
  const kind = input.kind, def = SETUP[kind], cid = ctx.user.companyId;
  requirePerm(ctx, def.perm);
  if (input.buf.length > MAX_BYTES) throw new DomainError('حجم الملف أكبر من المسموح.', 'The file is too large.', 'FILE_TOO_LARGE');
  // سقف فك الضغط يشتقه القارئ من حد الصفوف وعدد الأعمدة
  const table = await readTable(input.buf, input.fileName, { sheet: kind.toLowerCase(), cols: def.cols.length, timeCols: def.timeCols, midnightAsDay: true, maxRows: MAX_SETUP_ROWS });
  if (!table.length) throw new DomainError('الملف فارغ.', 'The file is empty.');
  const header = table[0].map((h) => h.toLowerCase().trim());
  if (def.cols.slice(0, def.required).some((c, k) => header[k] !== c)) throw new DomainError(`عناوين الأعمدة لا تطابق القالب: ${def.cols.join(', ')}`, `Column headers do not match the template: ${def.cols.join(', ')}`);
  if (table.length < 2) throw new DomainError('لا توجد صفوف في الملف.', 'The file has no rows.');
  if (table.length > MAX_SETUP_ROWS + 1) throw new DomainError(`الحد ${MAX_SETUP_ROWS} صف في الملف. قسّمه على أكثر من ملف.`, `Max ${MAX_SETUP_ROWS} rows per file. Split it into several files.`, 'TOO_MANY_ROWS');
  // رقم الصف كما هو في الملف (الصفوف الفارغة لا تغيّر الترقيم)
  const raw = table.slice(1).map((r, k) => ({ row: table.lines?.[k + 1] ?? k + 2, v: def.cols.map((_, c) => (r[c] ?? '').trim()) }));
  const r = await check(prisma, kind, cid, raw);
  const good = new Set(r.ok.map((x) => x.row));
  const errorRows = new Set(r.issues.filter((i) => i.type === 'error').map((i) => i.row)).size, existingRows = r.issues.filter((i) => i.type === 'exists').length;
  return prisma.$transaction(async (tx) => {
    await tx.setupImport.updateMany({ where: { companyId: cid, createdById: ctx.user.id, kind, status: 'PREVIEW' }, data: { status: 'DISCARDED', rows: '[]' } });
    const b = await tx.setupImport.create({ data: {
      companyId: cid, kind, fileName: input.fileName.slice(0, 120), fileHash: createHash('sha256').update(input.buf).digest('hex'), status: 'PREVIEW', totalRows: raw.length, validRows: r.ok.length, errorRows, existingRows,
      rows: JSON.stringify(raw.filter((x) => good.has(x.row))), issues: JSON.stringify(r.issues.sort((a, b) => a.row - b.row)), createdById: ctx.user.id,
    } });
    return b.id;
  });
}

/** الدفعة لمن يملك صلاحية نوعها في شركته فقط */
export async function getSetup(ctx: Ctx, id: number) {
  const b = await prisma.setupImport.findFirst({ where: { id, companyId: ctx.user.companyId } });
  if (!b) throw new NotFoundError();
  if (!setupKinds(ctx).includes(b.kind as SetupKind)) throw new ForbiddenError();
  return { b, kind: b.kind as SetupKind, rows: JSON.parse(b.rows) as Raw[], issues: JSON.parse(b.issues) as SetupIssue[] };
}

export async function commitSetup(ctx: Ctx, id: number, acceptRejected: boolean) {
  const { b, kind, rows } = await getSetup(ctx, id), cid = ctx.user.companyId, me = ctx.user.id;
  if (b.status !== 'PREVIEW') throw new DomainError('هذه الدفعة ليست في المعاينة.', 'This batch is not in preview.', 'CONFLICT');
  if (!b.validRows) throw new DomainError('لا توجد صفوف جديدة صالحة للاستيراد.', 'There are no new valid rows to import.');
  if (b.errorRows && !acceptRejected) throw new DomainError('في الملف صفوف مرفوضة. صحّحها وأعد الرفع، أو أكّد استيراد الصالح فقط.', 'The file has rejected rows. Fix and re-upload, or confirm importing valid rows only.');
  try {
    await prisma.$transaction(async (tx) => {
      const r = await tx.setupImport.updateMany({ where: { id, status: 'PREVIEW' }, data: { status: 'COMMITTED', committedAt: new Date(), rows: '[]' } });
      if (r.count !== 1) throw new DomainError('تم التعامل مع الدفعة.', 'Batch already handled.', 'CONFLICT');
      const c = await check(tx, kind, cid, rows);
      if (c.issues.length) throw new DomainError('تغيّرت البيانات منذ المعاينة. أعد رفع الملف لمراجعتها.', 'Data changed since the preview. Upload the file again to review it.', 'CONFLICT');
      if (kind === 'VEHICLES') await tx.vehicle.createMany({ data: c.ok.map((x) => ({ ...(x.d as Vehicle), companyId: cid })) });
      else if (kind === 'DRIVERS') {
        const role = await tx.role.findFirst({ where: { companyId: cid, kind: 'DRIVER' }, orderBy: [{ system: 'desc' }, { id: 'asc' }] });
        if (!role) throw new DomainError('لا يوجد دور مندوب.', 'There is no driver role.');
        await tx.user.createMany({ data: c.ok.map((x) => ({ ...(x.d as Driver), companyId: cid, roleId: role.id, passwordHash: NO_PASSWORD, mustChangePassword: true, createdById: me })) });
      } else {
        await tx.custody.createMany({ data: c.ok.map((x) => {
        const d = x.d as Past, startAt = new Date(d.start), note = `عهدة سابقة مستوردة (دفعة ${id})`;
        return { vehicleId: d.vehicleId, driverId: d.driverId, status: d.end ? 'CLOSED' : 'ACTIVE', assignedById: me, assignedAt: startAt, startAt, pickupById: me, pickupOnBehalf: true, pickupOdometer: d.startOdometer, pickupNotes: d.notes ? `${note}: ${d.notes}` : note, endAt: d.end ? new Date(d.end) : null, returnOdometer: d.end ? d.endOdometer : null, endApprovedById: d.end ? me : null };
        }) });
        await tx.odometerReading.createMany({ data: c.ok.flatMap((x) => readingsOf(x.d as Past).map((o) => ({ ...o, vehicleId: (x.d as Past).vehicleId, byId: me, note: `استيراد العهد السابقة (دفعة ${id})` }))) });
      }
      await audit(tx, { companyId: cid, actorId: me, action: `setup.${kind.toLowerCase()}`, entity: 'setup_import', entityId: id, after: { added: c.ok.length, rejected: b.errorRows, existing: b.existingRows } });
    }, { timeout: 30_000 });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('سُجّلت بيانات متعارضة للتو. أعد رفع الملف.', 'Conflicting data was just saved. Upload the file again.', 'CONFLICT');
    throw e;
  }
  return b.validRows;
}

export async function discardSetup(ctx: Ctx, id: number) {
  await getSetup(ctx, id);
  await prisma.setupImport.updateMany({ where: { id, companyId: ctx.user.companyId, status: 'PREVIEW' }, data: { status: 'DISCARDED', rows: '[]' } });
}

/** حسابات مناديب مستوردة لم تصدر لها كلمة مرور */
const waiting = (cid: number) => ({ companyId: cid, active: true, passwordHash: NO_PASSWORD, role: { kind: 'DRIVER' } });
export const countWaiting = (ctx: Ctx) => prisma.user.count({ where: waiting(ctx.user.companyId) });
export const PASSWORD_BATCH = isOnlineDemo() ? 10 : 50;
/**
 * يصدر كلمات مرور مؤقتة لأول دفعة من الحسابات المستوردة. تُرجع مرة واحدة ولا تُحفظ إلا بصمتها.
 * على دفعات لأن حساب البصمة مقصود أن يكون بطيئًا، ولأن الأفضل إصدارها وقت التسليم.
 */
export async function issuePasswords(ctx: Ctx, take = PASSWORD_BATCH) {
  requirePerm(ctx, 'users.manage');
  const users = await prisma.user.findMany({ where: waiting(ctx.user.companyId), orderBy: { id: 'asc' }, take, select: { id: true, name: true, phone: true, driverCode: true } });
  if (!users.length) throw new DomainError('لا توجد حسابات بانتظار كلمة مرور.', 'No accounts are waiting for a password.');
  const made: { u: (typeof users)[number]; password: string; hash: string }[] = [];
  for (const u of users) { const password = tempPassword(); made.push({ u, password, hash: await hashPassword(password) }); }
  return prisma.$transaction(async (tx) => {
    const out: { driverCode: string; name: string; phone: string; password: string }[] = [];
    for (const m of made) {
      const r = await tx.user.updateMany({ where: { id: m.u.id, passwordHash: NO_PASSWORD }, data: { passwordHash: m.hash, mustChangePassword: true, sessionVersion: { increment: 1 } } });
      if (r.count) out.push({ driverCode: m.u.driverCode ?? '', name: m.u.name, phone: m.u.phone, password: m.password });
    }
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'user.issue_passwords', entity: 'user', after: { count: out.length } });
    return out;
  }, { timeout: 30_000 });
}

const EXAMPLES: Record<SetupKind, string[][]> = {
  VEHICLES: [['101', 'DEMO 1010', 'سيدان', 'صغيرة', '2024', 'rented', ''], ['102', 'DEMO 1020', 'هاتشباك', 'صغيرة', '2023', 'owned', 'مثال مصطنع']],
  DRIVERS: [['D-2001', 'مندوب مثال 1', '0500000201'], ['D-2002', 'مندوب مثال 2', '0500000202']],
  CUSTODY: [['101', 'D-2001', '2026-10-01 08:00', '2026-11-15 17:00', '12000', '15400', ''], ['101', 'D-2002', '2026-11-15 18:00', '', '15400', '', 'عهدة قائمة: النهاية فارغة']],
};
const HELP: Record<SetupKind, string[][]> = {
  VEHICLES: [['code', 'الرقم الداخلي للسيارة، حتى 12 حرفًا، ولا يتكرر'], ['plate', 'اللوحة، ولا تتكرر'], ['make', 'الشركة المصنّعة'], ['model', 'الموديل'], ['year', 'سنة الصنع'], ['ownership', 'rented أو مؤجرة، owned أو مملوكة'], ['notes', 'اختياري']],
  DRIVERS: [['driver_code', 'رقم المندوب الثابت كما يظهر في تقارير الطلبات'], ['name', 'الاسم'], ['phone', '05XXXXXXXX، ولا يتكرر']],
  CUSTODY: [['vehicle_code', 'الرقم الداخلي للسيارة بعد تسجيلها'], ['driver_code', 'رقم المندوب بعد تسجيله'], ['start', 'البداية: YYYY-MM-DD HH:mm أو التاريخ وحده'], ['end', 'النهاية، أو فارغ إذا كانت العهدة قائمة الآن'], ['start_odometer', 'اختياري'], ['end_odometer', 'اختياري'], ['notes', 'اختياري']],
};
export async function setupTemplate(kind: SetupKind, format: 'csv' | 'xlsx', example: boolean): Promise<Buffer> {
  const { cols } = SETUP[kind], rows = example ? EXAMPLES[kind] : [];
  if (format === 'csv') return Buffer.from('\ufeff' + [cols.join(','), ...rows.map((r) => r.join(','))].join('\r\n') + '\r\n', 'utf8');
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet(kind.toLowerCase());
  ws.addRow([...cols]); ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  ws.columns.forEach((c) => { c.width = 20; c.numFmt = '@'; }); // نص، حتى لا يحذف Excel الصفر من أول الجوال
  const h = wb.addWorksheet('تعليمات', { views: [{ rightToLeft: true }] });
  for (const l of [['العمود', 'المعنى'], ...HELP[kind], [], ['', `الحد ${MAX_SETUP_ROWS} صف في الملف. لا تكتب صيغًا في الخلايا.`]]) h.addRow(l);
  h.getColumn(1).width = 18; h.getColumn(2).width = 70;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
