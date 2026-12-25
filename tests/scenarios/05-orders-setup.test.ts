import { rejectedImpact } from '@/server/rejected';
import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { closeRejected, commitImport, discardImport, previewImport } from '@/server/orders';
import { commitSetup, previewSetup } from '@/server/setup-import';
import { addDays } from '@/lib/time';
import { TODAY, at, back, cost, csv, freshDriver, freshVehicle, load, no, ops, pair, span, uid } from './kit';

const D = '2025-03-10', E = '2025-03-31';
const open = () => pair(at('2025-03-01', 0), at('2025-04-01', 0));
const batch = (id: number) => prisma.orderImport.findUniqueOrThrow({ where: { id } });
const view = async (rows: string[], o: object = {}) => previewImport(await ops(), { sourceName: uid('م'), periodStart: '2025-03-01', periodEnd: E, fileName: 'x.csv', buf: csv(...rows), ...o });

describe('ملف الطلبات: الصفوف المرفوضة', () => {
  it.each<[string, (c: string) => string[]]>([
    ['مندوب غير مسجل', () => [`daily,,,${D},ZZ-404,5`]], ['بلا رقم مندوب', () => [`daily,,,${D},,5`]], ['نوع صف غير معروف', (c) => [`weekly,,,${D},${c},5`]], ['طلب بلا رقم', (c) => [`single,,${D} 10:00,,${c},`]],
    ['وقت غير موجود', (c) => [`single,A1,${D} 25:00,,${c},`]], ['خارج فترة التقرير', (c) => [`daily,,,2025-04-01,${c},5`]], ['عدد سالب', (c) => [`daily,,,${D},${c},-5`]], ['عدد بكسر', (c) => [`daily,,,${D},${c},5.5`]], ['عدد 2001 في يوم', (c) => [`daily,,,${D},${c},2001`]],
  ])('%s', async (_n, f) => { const { code } = await open(); expect(await batch(await view(f(code)))).toMatchObject({ validRows: 0, errorRows: 1 }); });
  it('رقم طلب مكرر في الملف: يُقبل الأول فقط', async () => { const { code } = await open(); expect(await batch(await view([`single,K1,${D} 10:00,,${code},`, `single,K1,${D} 11:00,,${code},`]))).toMatchObject({ validRows: 1, errorRows: 1 }); });
  it('إجماليان مختلفان لليوم نفسه: يُرفض الاثنان', async () => { const { code } = await open(); expect(await batch(await view([`daily,,,${D},${code},5`, `daily,,,${D},${code},9`]))).toMatchObject({ validRows: 0, errorRows: 2 }); });
  it('إجمالي يومي مع طلبات مفردة لليوم نفسه: لا يُجمعان', async () => { const { code } = await open(); expect((await batch(await view([`daily,,,${D},${code},5`, `single,K1,${D} 10:00,,${code},`]))).validRows).toBe(1); });
});

describe('الاستيراد', () => {
  it('عناوين أعمدة مختلفة، ملف فارغ، فترة مستقبلية، مصدر بلا اسم: مرفوض', async () => { await no(view([], { buf: Buffer.from('a,b,c\n1,2,3') }), /القالب/); await no(view([], { buf: Buffer.from('') })); await no(view([], { periodEnd: addDays(TODAY, 1) }), /المستقبل/); await no(view([], { sourceName: ' ' })); });
  it('المعاينة وحدها لا تغيّر الأرقام', async () => { const { v, code } = await open(); await view([`daily,,,${D},${code},50`]); expect((await cost(v.id, '2025-03-01', E)).orders.matched).toBe(0); });
  it('ملف فيه مرفوض لا يُعتمد بلا تأكيد', async () => { const { code } = await open(), id = await view([`daily,,,${D},${code},5`, `daily,,,${D},ZZ-9,5`]); await no(commitImport(await ops(), id, false), /مرفوضة/); await commitImport(await ops(), id, true); });
  it('لا تُعتمد الدفعة مرتين', async () => { const { code } = await open(), id = await load('2025-03-01', E, [`daily,,,${D},${code},5`]); await no(commitImport(await ops(), id, true)); });
  it('الدفعة الملغاة لا تُعتمد', async () => { const o = await ops(), { code } = await open(), id = await view([`daily,,,${D},${code},5`]); await discardImport(o, id); await no(commitImport(o, id, true)); });
  it('الملف نفسه مرة ثانية مرفوض', async () => { const { code } = await open(), s = uid('م'), r = [`daily,,,${D},${code},5`]; await load('2025-03-01', E, r, s); await no(load('2025-03-01', E, r, s), 'DUPLICATE'); });
  it('تصدير جديد فيه طلب سابق: لا يُحسب مرتين', async () => { const { v, code } = await open(), s = uid('م'); await load('2025-03-01', E, [`single,R1,${D} 10:00,,${code},`], s); await load('2025-03-01', E, [`single,R1,${D} 10:00,,${code},`, `single,R2,${D} 11:00,,${code},`], s); expect((await cost(v.id, '2025-03-01', E)).orders.matched).toBe(2); });
  it('الرقم نفسه من تطبيقين مختلفين طلبان', async () => { const { v, code } = await open(); await load('2025-03-01', E, [`single,RX1,${D} 10:00,,${code},`]); const o = await ops(), id = await view([`single,RX1,${D} 10:30,,${code},`]); await no(commitImport(o, id, true), 'CONFIRM_SOURCE'); await commitImport(o, id, true, { confirmOtherSource: true }); expect((await cost(v.id, '2025-03-01', E)).orders.matched).toBe(2); });
  it('إغلاق المرفوض يحتاج سببًا ويتم مرة', async () => { const o = await ops(), { code } = await open(), id = await load('2025-03-01', E, [`daily,,,${D},${code},5`, `daily,,,${D},ZZ-8,5`]); await no(closeRejected(o, id, ''), /سبب/); await closeRejected(o, id, 'مندوب قديم'); await no(closeRejected(o, id, 'مرة ثانية'), 'CONFLICT'); });
  it('صف مرفوض قديم بكتابة أخرى للرقم والمصدر يسقط أثره إذا وصل الطلب', () => {
    const batch = { id: 1, sourceName: 'جاهز ', periodStart: D, periodEnd: D, errors: [{ row: 2, ar: 'x', en: 'x', code: 'ZZ', ref: 'ord-1', day: D }] };
    const got = (ref: string, sourceName: string) => rejectedImpact([batch], [{ importId: 2, sourceName, kind: 'SINGLE', orderRef: ref, day: D, driverCode: 'ZZ', count: 1 }], new Map(), new Map(), D, D).unattributed;
    expect(got('ORD-1', 'جاهز')).toBe(0); expect(got('ORD-2', 'جاهز')).toBe(1); expect(got('ORD-1', 'هنقرستيشن')).toBe(1);
  });
  it('المندوب لا يستورد', async () => { const d = await freshDriver(); await no(previewImport(d.ctx, { sourceName: 'م', periodStart: D, periodEnd: D, fileName: 'x.csv', buf: csv() }), 'FORBIDDEN'); });
});

describe('نسبة الطلب للسيارة الصحيحة', () => {
  it('تبديل السيارة ظهرًا: كل طلب للسيارة التي كانت معه', async () => {
    const a = await pair(at(D, 0), at(D, 12)), b = await freshVehicle(); await span(b.id, a.d.user.id, at(D, 12), at(D, 24)); await load(D, D, [`single,X1,${D} 11:59,,${a.code},`, `single,X2,${D} 12:00,,${a.code},`]);
    expect((await cost(a.v.id, D, D)).orders.matched).toBe(1); expect((await cost(b.id, D, D)).orders.matched).toBe(1);
  });
  it('إجمالي يومي في يوم التبديل لا يُنسب بالتخمين، ولا تُعرض تكلفة ناقصة كأنها كاملة', async () => {
    const a = await pair(at(D, 0), at(D, 12)), b = await freshVehicle(); await span(b.id, a.d.user.id, at(D, 12), at(D, 24)); await load(D, D, [`daily,,,${D},${a.code},30`]);
    expect(await cost(a.v.id, D, D)).toMatchObject({ perOrder: null, orders: { matched: 0, status: 'INCOMPLETE', ambiguousRows: 1 } });
  });
  it('طلب بعد تسليم السيارة لا يُنسب لها', async () => { const a = await pair(at(D, 0), at(D, 12)); await load(D, D, [`single,X9,${D} 13:00,,${a.code},`]); expect((await cost(a.v.id, D, D)).orders.matched).toBe(0); });
  it('لا تقرير للفترة: «لا يوجد تقرير» وليس صفرًا', async () => { const v = await freshVehicle(); expect(await cost(v.id, '2021-01-01', '2021-01-31')).toMatchObject({ perOrder: null, orders: { status: 'NO_REPORT' } }); });
});

describe('بيانات البداية', () => {
  const file = (rows: string[]) => Buffer.from(rows.join('\n')), up = async (kind: string, rows: string[]) => previewSetup(await ops(), { kind, fileName: 'x.csv', buf: file(rows) });
  const got = (id: number) => prisma.setupImport.findUniqueOrThrow({ where: { id } });
  const V = 'code,plate,make,model,year,ownership,notes', R = 'driver_code,name,phone', C = 'vehicle_code,driver_code,start,end,start_odometer,end_odometer,notes';
  const code = () => uid('').slice(-9).toUpperCase();
  it.each(['مؤجرة', 'مستأجرة', 'ايجار', 'RENTED'])('ملكية «%s» = مستأجرة', async (w) => { const c = code(); await commitSetup(await ops(), await up('VEHICLES', [V, `${c},PL ${c},سيدان,أ,2024,${w},`]), false); expect((await prisma.vehicle.findFirstOrThrow({ where: { code: c } })).ownership).toBe('RENTED'); });
  it('سيارة صحيحة وأخرى خاطئة: لا اعتماد بلا تأكيد، ثم تدخل الصحيحة فقط', async () => { const o = await ops(), a = code(), b = code(), id = await up('VEHICLES', [V, `${a},PL ${a},س,أ,2024,مملوكة,`, `${b},PL ${b},س,أ,1900,مملوكة,`]); expect(await got(id)).toMatchObject({ validRows: 1, errorRows: 1 }); await no(commitSetup(o, id, false)); expect(await commitSetup(o, id, true)).toBe(1); expect(await prisma.vehicle.count({ where: { code: b } })).toBe(0); });
  it('جوال مسجل لحساب آخر مرفوض', async () => { expect(await got(await up('DRIVERS', [R, `N-${code()},مندوب,0500000001`]))).toMatchObject({ validRows: 0, errorRows: 1 }); });
  it('جوال بصيغ مختلفة للشخص نفسه يُكتشف كتعارض', async () => { const p = `5${String(Date.now()).slice(-8)}`; expect((await got(await up('DRIVERS', [R, `N-${code()},مندوب أ,0${p}`, `N-${code()},مندوب ب,+966${p}`]))).errorRows).toBe(2); });
  const cust = async (f: (v: string, d: string) => string[]) => { const v = await freshVehicle(), d = await freshDriver(); return got(await up('CUSTODY', [C, ...f(v.code, d.user.driverCode!)])); };
  it.each<[string, (v: string, d: string) => string[], number]>([
    ['متداخلتان في اليوم نفسه', (v, d) => [`${v},${d},2025-01-01,2025-01-10,,,`, `${v},${d},2025-01-10,2025-01-20,,,`], 2], ['نهاية قبل البداية', (v, d) => [`${v},${d},2025-02-10,2025-02-01,,,`], 1],
    ['عداد ينقص', (v, d) => [`${v},${d},2025-01-01,2025-01-10,5000,4000,`], 1], ['سيارة غير مسجلة', (_v, d) => [`NOPE,${d},2025-01-01,,,,`], 1], ['بداية في المستقبل', (v, d) => [`${v},${d},${addDays(TODAY, 2)},,,,`], 1],
  ])('عهدة مرفوضة: %s', async (_n, f, errorRows) => { expect(await cust(f)).toMatchObject({ validRows: 0, errorRows }); });
  it('عهدتان متتاليتان بالوقت مقبولتان', async () => { expect(await cust((v, d) => [`${v},${d},2025-01-01 08:00,2025-01-10 12:00,100,900,`, `${v},${d},2025-01-10 12:00,2025-01-20 08:00,900,1500,`])).toMatchObject({ validRows: 2, errorRows: 0 }); });
});
