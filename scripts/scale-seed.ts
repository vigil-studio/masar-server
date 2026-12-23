/**
 * بيانات مصطنعة بحجم كبير لاختبار الأداء فقط (افتراضيًا 300 سيارة و300 مندوب ومالك و3 مسؤولي تشغيل).
 * يكتب في قاعدة جديدة داخل .tmp/scale فقط، ويرفض أي قاعدة موجودة. لا يقرأ DATABASE_URL ولا يلمس قاعدة التشغيل.
 * التشغيل: npm run scale:seed            أو   npm run scale:seed -- --cars=600
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';

const num = (k: string, d: number) => Number(process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d);
const CARS = num('cars', 300), OPS = num('ops', 3);
export const SCALE_PASSWORD = 'Scale-test-1234'; // كلمة اختبار لقاعدة محلية مؤقتة فقط

(async () => {
  if (!Number.isInteger(CARS) || CARS < 10 || CARS > 2000) throw new Error('--cars must be 10..2000');
  const dir = path.resolve('.tmp/scale', `cars-${CARS}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const file = path.join(dir, 'scale.db').replace(/\\/g, '/');
  if (existsSync(file)) throw new Error('refusing to write into an existing database: ' + file);
  mkdirSync(path.join(dir, 'storage'), { recursive: true });
  process.env.DATABASE_URL = `file:${file}`; process.env.STORAGE_DIR = path.join(dir, 'storage');
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: process.env });
  const { PrismaClient } = await import('@prisma/client');
  const { hashPassword } = await import('../src/lib/auth');
  const { DEFAULT_DRIVER, DEFAULT_OPS } = await import('../src/lib/perms');
  const { addDays, dayStart, todayRiyadh } = await import('../src/lib/time');
  const { computeVat } = await import('../src/lib/money');
  const { samplePdf } = await import('../src/server/sample-files');
  const db = new PrismaClient();
  if (await db.company.count()) throw new Error('database is not empty');
  const t0 = Date.now(), today = todayRiyadh(), at = (day: string, h = 9) => new Date(dayStart(day).getTime() + h * 3600_000);
  let s = 20261223; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32), ri = (n: number) => Math.floor(r() * n);
  const chunk = async <T,>(rows: T[], fn: (x: T[]) => Promise<unknown>) => { for (let i = 0; i < rows.length; i += 400) await fn(rows.slice(i, i + 400)); };

  const c = await db.company.create({ data: { name: `أسطول اختبار ${CARS}`, nameEn: `Load-test fleet ${CARS}`, isDemo: true } }), cid = c.id;
  const stages = await db.issueStage.createManyAndReturn({ data: ([['جديد', 'New', 'OPEN'], ['قيد الإصلاح', 'In repair', 'WORKING'], ['مغلق', 'Closed', 'CLOSED'], ['ملغى', 'Cancelled', 'CANCELLED']] as const).map(([nameAr, nameEn, kind], i) => ({ companyId: cid, nameAr, nameEn, kind, order: i + 1 })) });
  const cats = await db.expenseCategory.createManyAndReturn({ data: [['rent', 'إيجار', 'Rent'], ['fuel', 'وقود', 'Fuel'], ['repair', 'إصلاح', 'Repair'], ['wash', 'غسيل', 'Car wash'], ['towing', 'سحب', 'Towing'], ['other', 'أخرى', 'Other']].map(([key, nameAr, nameEn]) => ({ companyId: cid, key, nameAr, nameEn })) });
  const cat = (k: string) => cats.find((x) => x.key === k)!.id;
  await db.dataSource.createMany({ data: [['fuel', 'الوقود', 'Fuel', 'DEMO'], ['tracking', 'التتبّع', 'Tracking', 'DEMO'], ['orders', 'تقارير الطلبات', 'Order reports', 'IMPORT']].map(([key, nameAr, nameEn, mode]) => ({ companyId: cid, key, nameAr, nameEn, mode })) });
  const role = (key: string, nameAr: string, nameEn: string, kind: string, p: string[]) => db.role.create({ data: { companyId: cid, key, nameAr, nameEn, kind, permissions: JSON.stringify(p), system: true } });
  const [rO, rS, rD] = [await role('owner', 'المالك', 'Owner', 'OWNER', []), await role('ops', 'مسؤول التشغيل', 'Operations', 'STAFF', DEFAULT_OPS), await role('driver', 'المندوب', 'Driver', 'DRIVER', [...DEFAULT_DRIVER, 'driver.history'])];
  const passwordHash = await hashPassword(SCALE_PASSWORD), u = (roleId: number, name: string, phone: string, driverCode: string | null = null) => ({ companyId: cid, roleId, name, phone, driverCode, passwordHash, mustChangePassword: false });
  const owner = await db.user.create({ data: u(rO.id, 'مالك اختبار', '0570000001') });
  const ops = await db.user.createManyAndReturn({ data: Array.from({ length: OPS }, (_, i) => u(rS.id, `تشغيل اختبار ${i + 1}`, `05700001${String(i + 1).padStart(2, '0')}`)) });
  const drivers = await db.user.createManyAndReturn({ data: Array.from({ length: CARS }, (_, i) => u(rD.id, `مندوب اختبار ${i + 1}`, `0571${String(i + 1).padStart(6, '0')}`, `L-${1000 + i}`)) });
  const vs = await db.vehicle.createManyAndReturn({ data: Array.from({ length: CARS }, (_, i) => ({ companyId: cid, code: String(i + 1), plate: `LOAD ${1000 + i}`, make: 'سيدان', model: 'اختبار', year: 2022 + (i % 4), ownership: i % 8 ? 'RENTED' : 'OWNED', opStatus: i % 20 === 7 ? 'IN_REPAIR' : i % 40 === 9 ? 'STOPPED' : 'ACTIVE', createdAt: at(addDays(today, -200)) })) });
  const op = () => ops[ri(OPS)].id;

  const offices = await db.rentalOffice.createManyAndReturn({ data: Array.from({ length: 6 }, (_, i) => ({ companyId: cid, name: `مكتب اختبار ${i + 1}` })) });
  const rented = vs.filter((v) => v.ownership === 'RENTED');
  for (let i = 0, n = 1; i < rented.length; i += 5, n++) await db.contract.create({ data: { companyId: cid, officeId: offices[n % 6].id, number: `LOAD-${n}`, startDate: addDays(today, -180), endDate: addDays(today, 5 + ((n * 13) % 300)), pricingBasis: 'MONTHLY', alertDays: 30, kmLimit: 5000, kmLimitScope: 'PER_MONTH', vehicles: { create: rented.slice(i, i + 5).map((v) => ({ vehicleId: v.id, rentAmount: 90000 + ri(30) * 1000, startOdometer: 10000 })) }, services: { create: [{ type: 'PERIODIC_MAINTENANCE' }, { type: 'INSURANCE' }] } } });

  // عهدة سابقة وعهدة حالية لكل سيارة عاملة، وبعضها بانتظار استلام أو اعتماد تسليم
  const half = addDays(today, -60), cust: Prisma.CustodyCreateManyInput[] = [];
  vs.forEach((v, i) => {
    const prev = drivers[(i + 1) % CARS];
    cust.push({ vehicleId: v.id, driverId: prev.id, status: 'CLOSED', assignedById: owner.id, assignedAt: at(addDays(today, -150)), startAt: at(addDays(today, -150)), endAt: at(half) });
    if (v.opStatus !== 'ACTIVE') return;
    const st = i % 50 === 3 ? 'PENDING_PICKUP' : i % 50 === 4 ? 'RETURN_REQUESTED' : 'ACTIVE';
    cust.push({ vehicleId: v.id, driverId: drivers[i].id, status: st, assignedById: owner.id, assignedAt: at(half, 10), startAt: st === 'PENDING_PICKUP' ? null : at(half, 11) });
  });
  const cs = await db.custody.createManyAndReturn({ data: cust }); const cur = new Map(cs.filter((x) => x.status !== 'CLOSED').map((x) => [x.vehicleId, x]));
  const od: Prisma.OdometerReadingCreateManyInput[] = [];
  for (const v of vs) for (let k = 0, km = 12000 + ri(30000); k < 26; k++) { km += 600 + ri(900); od.push({ vehicleId: v.id, value: km, at: at(addDays(today, -180 + k * 7), 8), source: 'MANUAL', byId: owner.id }); }
  await chunk(od, (d) => db.odometerReading.createMany({ data: d }));

  const iss = await db.issue.createManyAndReturn({ data: Array.from({ length: CARS * 4 }, (_, i) => { const v = vs[i % CARS], d = addDays(today, -ri(170)), k = i % 10 < 7 ? 2 : i % 10 < 9 ? 1 : 0; return { companyId: cid, number: 1001 + i, vehicleId: v.id, reporterId: drivers[i % CARS].id, custodyId: cur.get(v.id)?.id ?? null, type: ['BREAKDOWN', 'TIRES', 'PERIODIC', 'DAMAGE', 'OTHER'][i % 5], description: `بلاغ اختبار ${i + 1}`, stageId: stages[k].id, assigneeId: k ? op() : null, createdAt: at(d), updatedAt: at(d, 12) }; }) });
  const acc = await db.accident.createManyAndReturn({ data: Array.from({ length: Math.round(CARS * 0.6) }, (_, i) => { const v = vs[(i * 7) % CARS], d = addDays(today, -ri(170)), st = ['CLOSED', 'CLOSED', 'CLOSED', 'NEW', 'REVIEW', 'FOLLOW_UP'][i % 6]; return { companyId: cid, number: i + 1, vehicleId: v.id, custodyId: cur.get(v.id)?.id ?? null, driverId: drivers[vs.indexOf(v)].id, reporterId: drivers[vs.indexOf(v)].id, assigneeId: st === 'NEW' ? null : op(), status: st, ...(st === 'CLOSED' ? { closeReason: 'اختبار', closedAt: at(d, 20) } : {}), occurredAt: at(d, 6), place: `شارع اختبار ${i % 40}`, description: `حادث اختبار ${i + 1}`, createdAt: at(d, 7), updatedAt: at(d, 20) }; }) });
  await db.accidentEvent.createMany({ data: acc.map((a) => ({ accidentId: a.id, kind: 'CREATED', toVal: 'NEW', byId: a.reporterId, at: a.createdAt })) });

  // مصاريف ستة أشهر: إيجار شهري، ووقود كل ~4 أيام، ومتفرقات، وتكاليف حوادث
  const ex: Prisma.ExpenseCreateManyInput[] = [];
  const push = (vehicleId: number, k: string, a: number, start: string, end: string, o: object = {}) => { const st = start > addDays(today, -4) ? 'PENDING' : 'APPROVED'; ex.push({ companyId: cid, vehicleId, categoryId: cat(k), description: `${k} اختبار`, source: 'MANUAL', docDate: start, serviceStart: start, serviceEnd: end, vatMode: 'INCLUSIVE', vatRateBp: 1500, ...computeVat(a, 'INCLUSIVE', 1500), status: st, docException: 'اختبار', createdById: ops[0].id, createdAt: at(start), decidedById: st === 'APPROVED' ? owner.id : null, decidedAt: st === 'APPROVED' ? at(start, 20) : null, ...o }); };
  for (const v of vs) {
    if (v.ownership === 'RENTED') for (let m = 0; m < 6; m++) push(v.id, 'rent', 95000, addDays(today, -180 + m * 30), addDays(today, -151 + m * 30));
    for (let d = 180; d > 0; d -= 3 + ri(3)) push(v.id, 'fuel', 5000 + ri(60) * 100, addDays(today, -d), addDays(today, -d), { source: 'FUEL_PROVIDER', sourceRef: `LOAD-${v.id}-${d}` });
    push(v.id, 'wash', 4000, addDays(today, -ri(100)), today > addDays(today, -1) ? addDays(today, -1) : today);
  }
  acc.forEach((a, i) => { if (i % 3 === 0) { const d = addDays(today, -5 - ri(100)); push(a.vehicleId, 'towing', 35000, d, d, { accidentId: a.id }); } });
  await chunk(ex, (d) => db.expense.createMany({ data: d }));
  const fx = await db.expense.findMany({ where: { source: 'FUEL_PROVIDER' }, select: { id: true, vehicleId: true, total: true, sourceRef: true, serviceStart: true } });
  await chunk(fx, (d) => db.fuelTransaction.createMany({ data: d.map((e) => ({ companyId: cid, provider: 'DEMO', externalId: e.sourceRef!, externalVehicleId: `LOAD ${e.vehicleId}`, vehicleId: e.vehicleId, at: at(e.serviceStart, 10), amount: e.total, quantityMl: 40000, expenseId: e.id })) }));

  const TYPES = ['OPERATION_CARD', 'INSURANCE', 'PERIODIC_INSPECTION', 'VEHICLE_LICENSE'];
  const dd = vs.flatMap((v, i) => TYPES.flatMap((type, k) => ((i + k) % 11 === 0 ? [] : [{ companyId: cid, vehicleId: v.id, type, version: 1, isCurrent: true, uploadedById: ops[0].id, ...((i + k) % 9 === 0 ? {} : { expiryDate: addDays(today, -40 + ri(400)), expiryCalendar: 'GREGORIAN' }) }])));
  const docs = await db.vehicleDocument.createManyAndReturn({ data: dd.map((d) => ({ ...d, expiryInput: 'expiryDate' in d ? d.expiryDate : undefined })) });
  const pdf = samplePdf(['load test']); const att = docs.map((d) => ({ companyId: cid, entity: 'document', entityId: d.id, fileName: 'load.pdf', mime: 'application/pdf', size: pdf.length, storageKey: `${randomUUID()}.pdf`, uploadedById: ops[0].id }));
  for (const a of att) writeFileSync(path.join(dir, 'storage', a.storageKey), pdf);
  await chunk(att, (d) => db.attachment.createMany({ data: d }));

  const imp = await db.orderImport.create({ data: { companyId: cid, sourceName: 'اختبار', fileName: 'load.csv', fileHash: 'load', periodStart: addDays(today, -60), periodEnd: today, status: 'COMMITTED', totalRows: 0, validRows: 0, errorRows: 0, conflictRows: 0, errors: '{"errors":[],"conflicts":[]}', createdById: ops[0].id, committedAt: new Date() } });
  const ord = drivers.flatMap((d) => Array.from({ length: 60 }, (_, k) => ({ companyId: cid, importId: imp.id, kind: 'DAILY', sourceName: 'اختبار', day: addDays(today, -60 + k), driverCode: d.driverCode!, count: 8 + ri(9), committed: true })));
  await chunk(ord, (d) => db.orderRow.createMany({ data: d }));

  const counts = { vehicles: vs.length, drivers: drivers.length, ops: OPS, custodies: cs.length, contracts: await db.contract.count(), odometer: od.length, issues: iss.length, accidents: acc.length, expenses: ex.length, documents: docs.length, orderRows: ord.length };
  writeFileSync(path.join(dir, 'info.json'), JSON.stringify({ synthetic: true, cars: CARS, db: file, storage: path.join(dir, 'storage'), counts }, null, 2));
  await db.$disconnect();
  console.log(JSON.stringify({ dir, seconds: Math.round((Date.now() - t0) / 1000), counts }));
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
