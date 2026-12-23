// بيانات تجريبية مترابطة. كل الأسماء والأرقام وهمية ومخصصة للتجربة فقط.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { hashPassword } from '@/lib/auth';
import { computeVat, splitByWeights } from '@/lib/money';
import { riyadhLocalToDate, addDays, dayOf } from '@/lib/time';
import { DEFAULT_DRIVER, DEFAULT_OPS } from '@/lib/perms';
import { demoFuelAdapter, DEMO_PLATE_12 } from './fuel';
import { storageDir } from './files';
import { samplePdf } from './sample-files';
import { parseCalendarDate } from '@/lib/hijri';

export const SEED_NOW = riyadhLocalToDate('2026-12-21 12:00')!;
const T = (s: string) => {
  const d = riyadhLocalToDate(s);
  if (!d) throw new Error('bad seed time ' + s);
  return d;
};
const SAR = (n: number) => Math.round(n * 100);

export type SeedAccounts = { role: string; name: string; phone: string; password: string; mustChange: boolean }[];

export async function seedDemo(db: PrismaClient, opts: { fixedPasswords?: boolean } = {}): Promise<SeedAccounts> {
  const pw = (label: string) => (opts.fixedPasswords ? `Test-${label}-1234` : `${randomBytes(4).toString('hex')}-${randomBytes(2).toString('hex')}9`);
  const company = await db.company.create({ data: { name: 'حلم السعودية للخدمات اللوجستية — مساحة تجريبية', nameEn: 'HLM Saudi Logistics — demo workspace', isDemo: true } });
  const cid = company.id;

  const stages = [
    ['جديد', 'New', 'OPEN'],
    ['قيد المراجعة', 'Under review', 'WORKING'],
    ['جارٍ التنسيق مع مكتب التأجير أو الورشة', 'Coordinating with rental office or workshop', 'WORKING'],
    ['قيد الإصلاح', 'In repair', 'WORKING'],
    ['جاهز للاستلام', 'Ready for pickup', 'WORKING'],
    ['مغلق', 'Closed', 'CLOSED'],
    ['ملغى', 'Cancelled', 'CANCELLED'],
  ] as const;
  const st: Record<string, number> = {};
  for (let i = 0; i < stages.length; i++) {
    const s = await db.issueStage.create({ data: { companyId: cid, nameAr: stages[i][0], nameEn: stages[i][1], order: i + 1, kind: stages[i][2] } });
    st[stages[i][1]] = s.id;
  }
  const cats = [
    ['rent', 'إيجار', 'Rent'], ['fuel', 'وقود', 'Fuel'], ['repair', 'إصلاح غير مشمول', 'Non-covered repair'], ['wash', 'غسيل', 'Car wash'],
    ['parking', 'مواقف', 'Parking'], ['towing', 'سحب', 'Towing'], ['fees', 'رسوم إضافية', 'Extra fees'], ['other', 'أخرى', 'Other'],
  ];
  const cat: Record<string, number> = {};
  for (const [key, ar, en] of cats) cat[key] = (await db.expenseCategory.create({ data: { companyId: cid, key, nameAr: ar, nameEn: en } })).id;

  for (const [key, ar, en, mode, note] of [
    ['fuel', 'الوقود', 'Fuel', 'DEMO', 'مزوّد تجريبي — الربط الفعلي غير مفعّل'],
    ['tracking', 'التتبّع', 'Tracking', 'DEMO', 'تتبّع تجريبي — ليس موقعًا حيًا'],
    ['orders', 'تقارير الطلبات', 'Order reports', 'IMPORT', 'استيراد من القالب الموحّد'],
  ] as const) await db.dataSource.create({ data: { companyId: cid, key, nameAr: ar, nameEn: en, mode, note } });

  const owner = await db.role.create({ data: { companyId: cid, key: 'owner', nameAr: 'المالك', nameEn: 'Owner', kind: 'OWNER', permissions: '[]', system: true } });
  const ops = await db.role.create({ data: { companyId: cid, key: 'ops', nameAr: 'مسؤول التشغيل', nameEn: 'Operations manager', kind: 'STAFF', permissions: JSON.stringify([...DEFAULT_OPS, 'users.manage']), system: true } });
  const drv = await db.role.create({ data: { companyId: cid, key: 'driver', nameAr: 'المندوب', nameEn: 'Driver', kind: 'DRIVER', permissions: JSON.stringify([...DEFAULT_DRIVER, 'driver.history']), system: true } });

  const accounts: SeedAccounts = [];
  const mkUser = async (role: { id: number; nameAr: string }, name: string, phone: string, driverCode: string | null, mustChange = false) => {
    const password = pw(driverCode ?? (role.nameAr === 'المالك' ? 'owner' : 'ops'));
    const u = await db.user.create({ data: { companyId: cid, roleId: role.id, name, phone, driverCode, passwordHash: await hashPassword(password), mustChangePassword: mustChange } });
    accounts.push({ role: role.nameAr, name, phone, password, mustChange });
    return u;
  };
  const uOwner = await mkUser(owner, 'المالك (تجريبي)', '0500000001', null);
  const uOps = await mkUser(ops, 'مسؤول التشغيل (تجريبي)', '0500000002', null);
  const d = {
    d12: await mkUser(drv, 'مندوب تجريبي 1', '0500000011', 'D-1012'),
    d15: await mkUser(drv, 'مندوب تجريبي 2', '0500000012', 'D-1015'),
    d17: await mkUser(drv, 'مندوب تجريبي 3', '0500000013', 'D-1017'),
    d19: await mkUser(drv, 'مندوب تجريبي 4', '0500000014', 'D-1019'),
    d21: await mkUser(drv, 'مندوب تجريبي 5', '0500000015', 'D-1021'),
    d23: await mkUser(drv, 'مندوب تجريبي 6', '0500000016', 'D-1023', true),
  };

  const V = async (code: string, plate: string, make: string, model: string, year: number, ownership: 'RENTED' | 'OWNED', opStatus = 'ACTIVE', notes?: string) =>
    db.vehicle.create({ data: { companyId: cid, code, plate, make, model, year, ownership, opStatus, notes: notes ?? null, createdAt: T('2026-09-20 09:00') } });
  // أوصاف عامة بلا علامات تجارية: هذه البيانات تظهر في العرض العام وفي التصوير
  const v12 = await V('12', DEMO_PLATE_12, 'سيدان', 'صغيرة', 2024, 'RENTED', 'ACTIVE', 'مثال العرض: نوفمبر 2026');
  const v15 = await V('15', 'DEMO 1515', 'سيدان', 'متوسطة', 2023, 'RENTED');
  const v17 = await V('17', 'DEMO 1717', 'سيدان', 'صغيرة', 2024, 'RENTED', 'IN_REPAIR');
  const v19 = await V('19', 'DEMO 1919', 'سيدان', 'متوسطة', 2023, 'RENTED');
  const v21 = await V('21', 'DEMO 2121', 'سيدان', 'صغيرة', 2023, 'RENTED');
  const v23 = await V('23', 'DEMO 2323', 'سيدان', 'متوسطة', 2024, 'RENTED');
  const v25 = await V('25', 'DEMO 2525', 'سيدان', 'صغيرة', 2023, 'RENTED', 'STOPPED');
  const v30 = await V('30', 'DEMO 3030', 'هاتشباك', 'صغيرة', 2022, 'OWNED', 'ACTIVE', 'سيارة مملوكة: لا عقد إيجار ولا إهلاك ضمن التكلفة');

  // ---- مكاتب التأجير والعقود (افتراضات تسعير تجريبية تحتاج تأكيدًا)
  const offA = await db.rentalOffice.create({ data: { companyId: cid, name: 'مكتب تأجير تجريبي (أ)', contact: 'منسق العقود', phone: '0110000001', email: 'office-a@example.test' } });
  const offB = await db.rentalOffice.create({ data: { companyId: cid, name: 'مكتب تأجير تجريبي (ب)', contact: 'خدمة العملاء', phone: '0110000002', email: 'office-b@example.test' } });
  const note = 'افتراض تسعير تجريبي — يحتاج تأكيدًا من الجهة قبل الاعتماد';
  const cA = await db.contract.create({
    data: {
      companyId: cid, officeId: offA.id, number: 'DEMO-A-2026', startDate: '2026-01-01', endDate: '2027-01-05', pricingBasis: 'MONTHLY', pricingNote: note, kmLimit: 5000, kmLimitScope: 'PER_MONTH', alertDays: 30,
      notes: 'عقد جماعي لأربع سيارات بمبلغ لكل سيارة',
      vehicles: { create: [{ vehicleId: v12.id, rentAmount: SAR(900), startOdometer: 9800 }, { vehicleId: v15.id, rentAmount: SAR(950), startOdometer: 21000 }, { vehicleId: v17.id, rentAmount: SAR(900), startOdometer: 15500 }, { vehicleId: v19.id, rentAmount: SAR(920), startOdometer: 30000 }] },
      services: { create: [
        { type: 'PERIODIC_MAINTENANCE', terms: 'كل 10,000 كم في ورشة المكتب' },
        { type: 'BREAKDOWN_REPAIR', terms: 'مشمول عدا الفرامل والإطارات المستهلكة وسوء الاستخدام' },
        { type: 'ROADSIDE', terms: 'داخل الرياض' },
        { type: 'INSURANCE', terms: 'تأمين شامل بتحمّل 1,000 ريال' },
      ] },
    },
  });
  const cB = await db.contract.create({
    data: {
      companyId: cid, officeId: offB.id, number: 'DEMO-B-2026', startDate: '2026-06-01', endDate: '2027-05-31', pricingBasis: 'DAILY', pricingNote: note, alertDays: 45,
      vehicles: { create: [{ vehicleId: v21.id, rentAmount: SAR(35), startOdometer: 52000 }] },
      services: { create: [{ type: 'PERIODIC_MAINTENANCE' }, { type: 'INSURANCE' }, { type: 'REPLACEMENT', terms: 'سيارة بديلة خلال 24 ساعة عند العطل' }] },
    },
  });
  const cC = await db.contract.create({
    data: {
      companyId: cid, officeId: offB.id, number: 'DEMO-C-2026', startDate: '2026-09-01', endDate: '2027-08-31', pricingBasis: 'MONTHLY', pricingNote: note, kmLimit: 30000, kmLimitScope: 'CONTRACT_TOTAL', alertDays: 30,
      vehicles: { create: [{ vehicleId: v23.id, rentAmount: SAR(980), startOdometer: 8000 }, { vehicleId: v25.id, rentAmount: SAR(980), startOdometer: 12000 }] },
      services: { create: [{ type: 'PERIODIC_MAINTENANCE' }, { type: 'TIRES', terms: 'تغيير الإطارات كل 40,000 كم' }, { type: 'INSURANCE' }] },
    },
  });

  // ---- العهد (سابقة وحالية ومعلّقة وطلب تسليم)
  const C = (vehicleId: number, driverId: number, status: string, start: string | null, end: string | null, extra: Record<string, unknown> = {}) =>
    db.custody.create({ data: { vehicleId, driverId, status, assignedById: uOps.id, assignedAt: start ? new Date(T(start).getTime() - 3600_000) : T('2026-12-21 09:00'), startAt: start ? T(start) : null, pickupById: start ? driverId : null, endAt: end ? T(end) : null, endApprovedById: end ? uOps.id : null, ...extra } });
  await C(v12.id, d.d12.id, 'ACTIVE', '2026-10-01 08:00', null, { pickupOdometer: 18200, pickupFuel: 100 });
  await C(v15.id, d.d15.id, 'ACTIVE', '2026-11-01 08:00', null, { pickupOdometer: 33100, pickupFuel: 80 });
  await C(v17.id, d.d17.id, 'CLOSED', '2026-10-01 08:00', '2026-12-10 12:00');
  await C(v19.id, d.d17.id, 'ACTIVE', '2026-12-10 14:00', null, { pickupOdometer: 42100, pickupFuel: 70, pickupById: uOps.id, pickupOnBehalf: true });
  await C(v21.id, d.d19.id, 'RETURN_REQUESTED', '2026-10-15 08:00', null, { returnRequestedAt: T('2026-12-21 10:30'), returnOdometer: 61850, returnFuel: 40, returnNotes: 'إجازة نهاية الأسبوع' });
  await C(v23.id, d.d21.id, 'CLOSED', '2026-10-01 08:00', '2026-12-01 20:00');
  await C(v25.id, d.d23.id, 'CLOSED', '2026-11-01 08:00', '2026-11-20 12:00');
  await C(v30.id, d.d23.id, 'CLOSED', '2026-11-20 13:00', '2026-11-30 22:00');
  await C(v30.id, d.d23.id, 'CLOSED', '2026-12-02 08:00', '2026-12-02 16:00', { shiftLabel: 'صباحية' });
  await C(v30.id, d.d21.id, 'CLOSED', '2026-12-02 16:30', '2026-12-02 23:30', { shiftLabel: 'مسائية' });
  await C(v25.id, d.d23.id, 'CLOSED', '2026-12-03 08:00', '2026-12-16 15:00');
  await C(v23.id, d.d21.id, 'PENDING_PICKUP', null, null);

  // ---- قراءات العداد
  const R = (vehicleId: number, value: number, at: string, source = 'DRIVER', byId = uOps.id) => db.odometerReading.create({ data: { vehicleId, value, at: T(at), source, byId } });
  const series = async (vehicleId: number, start: number, from: string, to: string, perWeek: number, byId: number) => {
    let km = start;
    for (let day = from; day <= to; day = addDays(day, 7)) { await R(vehicleId, km, `${day} 21:00`, 'DRIVER', byId); km += perWeek; }
    return km;
  };
  await R(v12.id, 18200, '2026-10-01 08:00', 'PICKUP', d.d12.id);
  await series(v12.id, 18900, '2026-10-08', '2026-12-17', 760, d.d12.id);
  await R(v12.id, 26700, '2026-12-20 21:00', 'DRIVER', d.d12.id);
  await R(v15.id, 33100, '2026-11-01 08:00', 'PICKUP', d.d15.id);
  await series(v15.id, 33800, '2026-11-08', '2026-12-20', 700, d.d15.id);
  await R(v17.id, 39000, '2026-12-01 21:00', 'DRIVER', d.d17.id);
  await R(v17.id, 40150, '2026-12-10 11:30', 'RETURN', d.d17.id);
  await R(v19.id, 41000, '2026-11-30 21:00', 'MANUAL', uOps.id);
  await R(v19.id, 42100, '2026-12-10 14:00', 'PICKUP', uOps.id);
  await R(v19.id, 45700, '2026-12-20 21:00', 'DRIVER', d.d17.id); // 4,700 من 5,000 كم هذا الشهر
  await R(v21.id, 58000, '2026-11-15 21:00', 'DRIVER', d.d19.id);
  await R(v21.id, 61850, '2026-12-21 10:30', 'RETURN', d.d19.id);
  await R(v23.id, 24500, '2026-12-01 20:00', 'RETURN', d.d21.id);
  await R(v25.id, 31200, '2026-12-16 15:00', 'RETURN', d.d23.id);
  await R(v30.id, 77000, '2026-11-28 21:00', 'DRIVER', d.d23.id); // قراءة قديمة → تنبيه

  // ---- الحالات والتوقف
  const down = async (vehicleId: number, from: string, to: string | null, reason: string, statusTo: string, issueId?: number) => {
    await db.vehicleStatusLog.create({ data: { vehicleId, from: 'ACTIVE', to: statusTo, reason, byId: uOps.id, at: T(from) } });
    if (to) await db.vehicleStatusLog.create({ data: { vehicleId, from: statusTo, to: 'ACTIVE', reason: 'عادت للخدمة', byId: uOps.id, at: T(to) } });
    await db.downtime.create({ data: { vehicleId, startAt: T(from), endAt: to ? T(to) : null, reason, startedBy: uOps.id, endedBy: to ? uOps.id : null, issueId: issueId ?? null } });
  };

  // ---- البلاغات
  let num = 1000;
  const I = async (o: { vehicleId: number; reporterId: number; custodyId?: number | null; type: string; description: string; stage: string; coverage?: string; unusable?: boolean; assigneeId?: number | null; at: string; repairParty?: string; expectedAt?: string; cancelReason?: string }) => {
    const i = await db.issue.create({ data: { companyId: cid, number: ++num, vehicleId: o.vehicleId, reporterId: o.reporterId, custodyId: o.custodyId ?? null, type: o.type, description: o.description, unusable: !!o.unusable, stageId: st[o.stage], assigneeId: o.assigneeId ?? null, coverage: o.coverage ?? 'UNDECIDED', repairParty: o.repairParty ?? null, expectedAt: o.expectedAt ?? null, cancelReason: o.cancelReason ?? null, createdAt: T(o.at), updatedAt: T(o.at) } });
    await db.issueEvent.create({ data: { issueId: i.id, kind: 'CREATED', toVal: 'جديد', byId: o.reporterId, at: T(o.at) } });
    return i;
  };
  const ev = (issueId: number, kind: string, at: string, byId: number, fromVal: string | null, toVal: string | null, note: string | null = null) => db.issueEvent.create({ data: { issueId, kind, fromVal, toVal, note, byId, at: T(at) } });
  const c12 = await db.custody.findFirstOrThrow({ where: { vehicleId: v12.id, status: 'ACTIVE' } });

  const i1 = await I({ vehicleId: v12.id, reporterId: d.d12.id, custodyId: c12.id, type: 'BREAKDOWN', description: 'صوت احتكاك عند الفرملة', stage: 'Closed', coverage: 'NOT_COVERED', assigneeId: uOps.id, at: '2026-11-08 17:20', repairParty: 'ورشة تجريبية — الملز' });
  await ev(i1.id, 'ASSIGN', '2026-11-08 18:00', uOps.id, null, uOps.name);
  await ev(i1.id, 'COVERAGE', '2026-11-08 18:05', uOps.id, 'UNDECIDED', 'NOT_COVERED', 'الفرامل المستهلكة مستثناة في العقد');
  await down(v12.id, '2026-11-09 10:00', '2026-11-10 18:00', 'إصلاح الفرامل', 'IN_REPAIR', i1.id);
  const e1 = await db.repairEstimate.create({ data: { issueId: i1.id, amount: SAR(100), note: 'تغيير فحمات أمامية', status: 'APPROVED', createdById: uOps.id, createdAt: T('2026-11-09 09:00'), decidedById: uOwner.id, decidedAt: T('2026-11-09 09:30') } });
  await ev(i1.id, 'ESTIMATE', '2026-11-09 09:00', uOps.id, null, String(SAR(100)));
  await ev(i1.id, 'ESTIMATE', '2026-11-09 09:30', uOwner.id, 'PENDING', 'APPROVED');
  await ev(i1.id, 'INVOICE', '2026-11-10 18:00', uOps.id, null, String(SAR(100)));
  await ev(i1.id, 'STAGE', '2026-11-11 09:00', uOps.id, 'قيد الإصلاح', 'مغلق');

  const c17old = await db.custody.findFirstOrThrow({ where: { vehicleId: v17.id, driverId: d.d17.id } });
  const i2 = await I({ vehicleId: v17.id, reporterId: d.d17.id, custodyId: c17old.id, type: 'BREAKDOWN', description: 'ارتفاع حرارة المحرك وتنبيه في الطبلون', stage: 'In repair', coverage: 'COVERED', assigneeId: uOps.id, at: '2026-12-09 19:00', repairParty: 'ورشة مكتب التأجير (أ)', expectedAt: '2026-12-23' });
  await ev(i2.id, 'COVERAGE', '2026-12-10 09:00', uOps.id, 'UNDECIDED', 'COVERED', 'مشمول بعقد DEMO-A-2026');
  await ev(i2.id, 'STAGE', '2026-12-10 12:30', uOps.id, 'جديد', 'قيد الإصلاح');
  await down(v17.id, '2026-12-10 12:00', null, 'عطل في التبريد — مشمول بالعقد', 'IN_REPAIR', i2.id);

  const c25 = await db.custody.findFirstOrThrow({ where: { vehicleId: v25.id, startAt: T('2026-12-03 08:00') } });
  const i3 = await I({ vehicleId: v25.id, reporterId: d.d23.id, custodyId: c25.id, type: 'DAMAGE', description: 'إصلاح بعد الحادث #1: تضرر المصد الأمامي والمصباح. السيارة لا تصلح للقيادة الآن.', stage: 'Under review', coverage: 'NOT_COVERED', unusable: true, assigneeId: uOps.id, at: '2026-12-16 13:40', repairParty: 'ورشة تجريبية — السلي' });
  await ev(i3.id, 'NOTE', '2026-12-16 15:10', uOps.id, null, null, 'تم استلام تقرير الحادث. التأمين بتحمّل، والإصلاح غير مشمول.');
  await down(v25.id, '2026-12-16 15:00', null, 'حادث — بانتظار قرار الإصلاح', 'STOPPED', i3.id);
  await db.repairEstimate.create({ data: { issueId: i3.id, amount: SAR(1800), note: 'مصد أمامي ومصباح وسمكرة', status: 'PENDING', createdById: uOps.id, createdAt: T('2026-12-18 11:00') } });
  await ev(i3.id, 'ESTIMATE', '2026-12-18 11:00', uOps.id, null, String(SAR(1800)));

  // ---- الحوادث: سجل مستقل، وبلاغ الإصلاح أعلاه مرتبط به
  const file = async (entity: 'accident' | 'document', entityId: number, fileName: string, lines: string[], byId: number, at: Date) => {
    const buf = samplePdf(lines), storageKey = `${randomUUID()}.pdf`;
    mkdirSync(storageDir(), { recursive: true });
    writeFileSync(path.join(storageDir(), storageKey), buf);
    await db.attachment.create({ data: { companyId: cid, entity, entityId, fileName, mime: 'application/pdf', size: buf.length, storageKey, uploadedById: byId, createdAt: at } });
  };
  const aev = (accidentId: number, kind: string, at: string, byId: number, o: { fromVal?: string; toVal?: string; note?: string } = {}) => db.accidentEvent.create({ data: { accidentId, kind, ...o, byId, at: T(at) } });
  const a1 = await db.accident.create({ data: {
    companyId: cid, number: 1, vehicleId: v25.id, custodyId: c25.id, driverId: d.d23.id, reporterId: d.d23.id, assigneeId: uOps.id, status: 'FOLLOW_UP', unusable: true, occurredAt: T('2026-12-16 13:10'), createdAt: T('2026-12-16 13:40'), updatedAt: T('2026-12-18 11:00'),
    place: 'تقاطع تجريبي، حي الملز، الرياض', description: 'اصطدام خفيف عند الإشارة. تضرر المصد الأمامي والمصباح، ولا إصابات.', externalRef: 'SAMPLE-0001', externalBy: 'جهة خارجية (مثال)',
  } });
  await db.issue.update({ where: { id: i3.id }, data: { accidentId: a1.id } });
  await file('accident', a1.id, 'sample-accident-report.pdf', ['Accident #1 - vehicle 25'], d.d23.id, T('2026-12-16 13:40'));
  await aev(a1.id, 'CREATED', '2026-12-16 13:40', d.d23.id, { toVal: 'NEW', note: '1' });
  await aev(a1.id, 'STATUS', '2026-12-16 14:00', uOps.id, { fromVal: 'NEW', toVal: 'REVIEW' });
  await aev(a1.id, 'ASSIGN', '2026-12-16 14:01', uOps.id, { toVal: uOps.name });
  await aev(a1.id, 'ISSUE', '2026-12-16 14:05', uOps.id, { toVal: String(i3.id), note: String(i3.number) });
  await aev(a1.id, 'STATUS', '2026-12-18 11:00', uOps.id, { fromVal: 'REVIEW', toVal: 'FOLLOW_UP', note: 'بانتظار موافقة المالك على تقدير الإصلاح' });
  const a2 = await db.accident.create({ data: { companyId: cid, number: 2, vehicleId: v30.id, custodyId: null, driverId: null, reporterId: uOps.id, assigneeId: uOps.id, status: 'CLOSED', closeReason: 'أثر بسيط بلا إصلاح مطلوب ولا مطالبة', closedAt: T('2026-10-07 10:00'), occurredAt: T('2026-10-05 18:20'), createdAt: T('2026-10-05 19:00'), updatedAt: T('2026-10-07 10:00'), place: 'مواقف المكتب', description: 'احتكاك أثناء الوقوف، أثر بسيط على الباب.' } });
  await aev(a2.id, 'CREATED', '2026-10-05 19:00', uOps.id, { toVal: 'NEW' });
  await aev(a2.id, 'STATUS', '2026-10-06 09:00', uOps.id, { fromVal: 'NEW', toVal: 'REVIEW' });
  await aev(a2.id, 'STATUS', '2026-10-07 10:00', uOps.id, { fromVal: 'REVIEW', toVal: 'CLOSED', note: 'أثر بسيط بلا إصلاح مطلوب ولا مطالبة' });

  // ---- وثائق السيارات: بعضها سارٍ وبعضها قريب الانتهاء أو منتهٍ أو بلا تاريخ، وبعضها غير مرفوع
  const D = async (v: { id: number; code: string }, type: string, expiry: string | null, o: { cal?: 'HIJRI' | 'GREGORIAN'; version?: number; at?: string; current?: boolean; number?: string; notes?: string } = {}) => {
    const p = expiry ? parseCalendarDate(expiry, o.cal ?? 'GREGORIAN') : null;
    if (p === 'INVALID') throw new Error('bad seed document date ' + expiry);
    const at = T(o.at ?? '2026-10-01 10:00');
    const x = await db.vehicleDocument.create({ data: { companyId: cid, vehicleId: v.id, type, version: o.version ?? 1, isCurrent: o.current ?? true, number: o.number ?? null, issuer: 'جهة تجريبية', notes: o.notes ?? null, expiryCalendar: p?.calendar ?? null, expiryInput: p?.input ?? null, expiryDate: p?.day ?? null, uploadedById: uOps.id, createdAt: at, ...(o.current === false ? { replacedAt: T('2026-10-01 10:00'), replacedById: uOps.id } : {}) } });
    await file('document', x.id, `sample-${type.toLowerCase().replace('_', '-')}-${v.code}-v${x.version}.pdf`, [`${type} - vehicle ${v.code} - version ${x.version}`, `Recorded expiry: ${p?.day ?? 'not recorded'}`], uOps.id, at);
  };
  for (const v of [v12, v15, v17, v19, v21, v23, v30]) await D(v, 'OPERATION_CARD', '2027-09-30', { number: `SAMPLE-OC-${v.code}` });
  await D(v12, 'INSURANCE', '2027-06-01'); await D(v15, 'INSURANCE', '2026-12-10', { notes: 'بانتظار الوثيقة الجديدة من مكتب التأجير' }); await D(v17, 'INSURANCE', '2027-01-05'); await D(v19, 'INSURANCE', '2027-06-01'); await D(v21, 'INSURANCE', '2027-06-01'); await D(v23, 'INSURANCE', '2027-06-01'); await D(v25, 'INSURANCE', '2027-06-01'); await D(v30, 'INSURANCE', '2027-06-01');
  await D(v12, 'PERIODIC_INSPECTION', '2026-10-15', { at: '2026-01-10 10:00', current: false }); await D(v12, 'PERIODIC_INSPECTION', '2027-10-15', { version: 2 });
  await D(v19, 'PERIODIC_INSPECTION', '2027-04-20'); await D(v21, 'PERIODIC_INSPECTION', '2027-04-20'); await D(v30, 'PERIODIC_INSPECTION', '2027-11-18');
  await D(v12, 'VEHICLE_LICENSE', '1449-05-20', { cal: 'HIJRI' }); await D(v15, 'VEHICLE_LICENSE', null); await D(v17, 'VEHICLE_LICENSE', '1449-02-10', { cal: 'HIJRI' }); await D(v19, 'VEHICLE_LICENSE', '1449-02-10', { cal: 'HIJRI' }); await D(v25, 'VEHICLE_LICENSE', '1449-02-10', { cal: 'HIJRI' });

  const c15 = await db.custody.findFirstOrThrow({ where: { vehicleId: v15.id, status: 'ACTIVE' } });
  const i4 = await I({ vehicleId: v15.id, reporterId: d.d15.id, custodyId: c15.id, type: 'TIRES', description: 'إطار خلفي ممزق', stage: 'Ready for pickup', coverage: 'NOT_COVERED', assigneeId: uOps.id, at: '2026-12-12 12:00', repairParty: 'محل إطارات تجريبي' });
  const e4 = await db.repairEstimate.create({ data: { issueId: i4.id, amount: SAR(400), note: 'إطاران خلفيان', status: 'APPROVED', createdById: uOps.id, createdAt: T('2026-12-12 13:00'), decidedById: uOwner.id, decidedAt: T('2026-12-12 13:20') } });
  await ev(i4.id, 'ESTIMATE', '2026-12-12 13:20', uOwner.id, 'PENDING', 'APPROVED');
  await ev(i4.id, 'INVOICE', '2026-12-13 16:00', uOps.id, null, String(SAR(460)), 'أعلى من التقدير المعتمد');

  const c21 = await db.custody.findFirstOrThrow({ where: { vehicleId: v21.id } });
  const i5 = await I({ vehicleId: v21.id, reporterId: d.d19.id, custodyId: c21.id, type: 'PERIODIC', description: 'موعد الصيانة الدورية (تغيير زيت) حسب العداد', stage: 'Coordinating with rental office or workshop', coverage: 'COVERED', assigneeId: uOps.id, at: '2026-12-18 10:00', repairParty: 'مكتب تأجير تجريبي (ب)', expectedAt: '2026-12-24' });
  await ev(i5.id, 'NOTE', '2026-12-18 12:00', uOps.id, null, null, 'تم التواصل مع المكتب لتحديد الموعد.');
  const c19 = await db.custody.findFirstOrThrow({ where: { vehicleId: v19.id, status: 'ACTIVE' } });
  await I({ vehicleId: v19.id, reporterId: d.d17.id, custodyId: c19.id, type: 'DAMAGE', description: 'خدش في الباب الخلفي الأيسر', stage: 'New', at: '2026-12-20 20:15' });
  await I({ vehicleId: v12.id, reporterId: d.d12.id, custodyId: c12.id, type: 'OTHER', description: 'لمبة تنبيه ضغط الإطارات', stage: 'Cancelled', at: '2026-12-19 09:00', cancelReason: 'تم ضبط ضغط الإطارات في المحطة' });

  // ---- المصاريف
  const rate = 1500;
  const E = async (o: { vehicleId?: number | null; cat: string; description: string; source?: string; sourceRef?: string | null; docDate: string; start: string; end: string; amount: number; mode?: 'INCLUSIVE' | 'EXCLUSIVE' | 'EXEMPT'; status?: string; issueId?: number; estimateId?: number; contractId?: number; overrun?: boolean; allocations?: { vehicleId: number; total: number }[]; docException?: string | null; createdById?: number; decidedAt?: string }) => {
    const mode = o.mode ?? 'INCLUSIVE';
    const v = computeVat(o.amount, mode, mode === 'EXEMPT' ? 0 : rate);
    const status = o.status ?? 'APPROVED';
    let allocs: { vehicleId: number; net: number; vat: number; total: number }[] = [];
    if (o.allocations) {
      const nets = splitByWeights(v.net, o.allocations.map((a) => a.total));
      allocs = o.allocations.map((a, k) => ({ vehicleId: a.vehicleId, total: a.total, net: nets[k], vat: a.total - nets[k] }));
    }
    return db.expense.create({
      data: {
        companyId: cid, vehicleId: o.vehicleId ?? null, categoryId: cat[o.cat], description: o.description, source: o.source ?? 'MANUAL', sourceRef: o.sourceRef ?? null,
        docDate: o.docDate, serviceStart: o.start, serviceEnd: o.end, vatMode: mode, vatRateBp: mode === 'EXEMPT' ? 0 : rate, ...v, status,
        issueId: o.issueId ?? null, estimateId: o.estimateId ?? null, contractId: o.contractId ?? null, overrun: !!o.overrun, overrunApproved: false,
        docException: o.docException ?? (o.source === 'CONTRACT' ? null : 'نسخة تجريبية بلا مستند مرفوع'), createdById: o.createdById ?? uOps.id,
        createdAt: T(`${o.docDate} 10:00`), decidedById: status === 'APPROVED' || status === 'RETURNED' ? uOwner.id : null, decidedAt: status === 'APPROVED' || status === 'RETURNED' ? T(o.decidedAt ?? `${o.docDate} 12:00`) : null,
        allocations: allocs.length ? { create: allocs } : undefined,
      },
    });
  };
  const rent = (v: { id: number; code: string }, c: { id: number; number: string }, start: string, end: string, amount: number, status = 'APPROVED', docDate?: string) =>
    E({ vehicleId: v.id, cat: 'rent', description: `إيجار ${c.number} — السيارة ${v.code}`, source: 'CONTRACT', sourceRef: `${c.number}:${v.id}:${start}:${end}`, docDate: docDate ?? start, start, end, amount, contractId: c.id, status });
  for (const [v, amt] of [[v12, 900], [v15, 950], [v17, 900], [v19, 920]] as const) {
    await rent(v, cA, '2026-10-01', '2026-10-31', SAR(amt));
    await rent(v, cA, '2026-11-01', '2026-11-30', SAR(amt), 'APPROVED', '2026-12-02'); // إيجار نوفمبر اعتُمد في ديسمبر ويظهر في نوفمبر
  }
  await rent(v12, cA, '2026-12-01', '2026-12-31', SAR(900));
  await rent(v15, cA, '2026-12-01', '2026-12-31', SAR(950));
  await rent(v17, cA, '2026-12-01', '2026-12-31', SAR(900), 'PENDING');
  await rent(v19, cA, '2026-12-01', '2026-12-31', SAR(920), 'PENDING');
  await rent(v21, cB, '2026-11-01', '2026-11-30', SAR(35 * 30));
  await rent(v23, cC, '2026-11-01', '2026-11-30', SAR(980));
  await rent(v23, cC, '2026-12-01', '2026-12-31', SAR(980), 'PENDING');
  // فترة خدمة تمتد على شهرين: توزّع حسب الأيام
  await rent(v25, cC, '2026-10-15', '2026-11-14', SAR(980));
  await rent(v25, cC, '2026-11-15', '2026-12-14', SAR(980));

  await E({ vehicleId: v12.id, cat: 'repair', description: 'تغيير فحمات الفرامل — بلاغ #1001', source: 'ISSUE', docDate: '2026-11-10', start: '2026-11-10', end: '2026-11-10', amount: SAR(100), issueId: i1.id, estimateId: e1.id });
  await E({ vehicleId: v15.id, cat: 'repair', description: 'إطاران خلفيان — بلاغ #1004 (أعلى من التقدير)', source: 'ISSUE', docDate: '2026-12-13', start: '2026-12-13', end: '2026-12-13', amount: SAR(460), issueId: i4.id, estimateId: e4.id, overrun: true, status: 'PENDING' });
  await E({ cat: 'wash', description: 'غسيل جماعي لثلاث سيارات', docDate: '2026-12-05', start: '2026-12-05', end: '2026-12-05', amount: SAR(230), allocations: [{ vehicleId: v12.id, total: 7667 }, { vehicleId: v15.id, total: 7667 }, { vehicleId: v19.id, total: 7666 }] });
  await E({ vehicleId: v30.id, cat: 'parking', description: 'مواقف المطار', docDate: '2026-12-03', start: '2026-12-03', end: '2026-12-03', amount: SAR(25), mode: 'EXEMPT' });
  await E({ vehicleId: v21.id, cat: 'wash', description: 'غسيل داخلي وخارجي', docDate: '2026-12-02', start: '2026-12-02', end: '2026-12-02', amount: SAR(40) });
  await E({ vehicleId: v25.id, cat: 'towing', description: 'سحب بعد الحادث — بلاغ #1003', docDate: '2026-12-16', start: '2026-12-16', end: '2026-12-16', amount: SAR(350), status: 'PENDING', issueId: i3.id });
  await E({ vehicleId: v30.id, cat: 'fees', description: 'رسوم فحص دوري', docDate: '2026-11-18', start: '2026-11-18', end: '2026-11-18', amount: SAR(100), mode: 'EXCLUSIVE' });
  const ret = await E({ vehicleId: v19.id, cat: 'fees', description: 'رسوم تأخير تسليم', docDate: '2026-12-08', start: '2026-12-08', end: '2026-12-08', amount: SAR(120), status: 'RETURNED' });
  await db.expenseRevision.create({ data: { expenseId: ret.id, before: JSON.stringify({ status: 'APPROVED', total: SAR(120) }), reason: 'المبلغ في الفاتورة 102 ريال وليس 120', byId: uOwner.id, at: T('2026-12-19 10:00') } });
  await db.expense.update({ where: { id: ret.id }, data: { reviewNote: 'المبلغ في الفاتورة 102 ريال وليس 120' } });

  // الوقود من المزوّد التجريبي: حتى نهاية نوفمبر معتمد، وديسمبر بعضه معلّق
  const fuel = await demoFuelAdapter.fetchTransactions({ plates: [v12, v15, v17, v19, v21, v23, v25, v30].map((v) => v.plate), until: SEED_NOW });
  const byPlate = new Map([v12, v15, v17, v19, v21, v23, v25, v30].map((v) => [v.plate, v]));
  for (const t of fuel) {
    const v = byPlate.get(t.plate)!;
    const day = dayOf(t.at);
    // لا وقود أثناء توقف السيارات المتوقفة
    if ((v.id === v17.id && day >= '2026-12-10') || (v.id === v25.id && day >= '2026-12-16')) continue;
    await E({ vehicleId: v.id, cat: 'fuel', description: `${t.station} — ${t.liters} لتر`, source: 'FUEL_PROVIDER', sourceRef: t.externalId, docDate: day, start: day, end: day, amount: t.amount, status: day < '2026-12-15' ? 'APPROVED' : 'PENDING', docException: 'سجل المزوّد (تجريبي)', decidedAt: `${day} 22:00` });
  }
  await db.dataSource.updateMany({ where: { companyId: cid, key: 'fuel' }, data: { lastSyncAt: SEED_NOW } });

  // ---- التسويات
  await db.settlement.create({ data: { companyId: cid, vehicleId: v17.id, kind: 'DISCOUNT', source: 'مكتب تأجير تجريبي (أ)', reason: 'خصم عن أيام التوقف بسبب عطل مشمول', serviceStart: '2026-12-10', serviceEnd: '2026-12-15', amount: SAR(150), status: 'APPROVED', createdById: uOps.id, createdAt: T('2026-12-16 10:00'), decidedById: uOwner.id, decidedAt: T('2026-12-16 12:00') } });
  await db.settlement.create({ data: { companyId: cid, vehicleId: v25.id, kind: 'REFUND', source: 'مكتب تأجير تجريبي (ب)', reason: 'استرداد جزء من الإيجار عن فترة الحادث', serviceStart: '2026-12-16', serviceEnd: '2026-12-20', amount: SAR(200), status: 'PENDING', createdById: uOps.id, createdAt: T('2026-12-20 10:00') } });

  // ---- تقارير الطلبات
  const imp = async (sourceName: string, fileName: string, start: string, end: string, rows: { kind: 'SINGLE' | 'DAILY'; orderRef?: string; at?: string; day?: string; code: string; count: number }[], errors: { row: number; ar: string; en: string; code: string | null; day: string | null }[] = []) => {
    const b = await db.orderImport.create({ data: { companyId: cid, sourceName, fileName, fileHash: 'seed-' + fileName, periodStart: start, periodEnd: end, status: 'COMMITTED', totalRows: rows.length + errors.length, validRows: rows.length, errorRows: errors.length, conflictRows: 0, errors: JSON.stringify({ errors, conflicts: [] }), createdById: uOps.id, createdAt: T(`${end} 23:00`), committedAt: T(`${end} 23:05`) } });
    await db.orderRow.createMany({ data: rows.map((r) => ({ companyId: cid, importId: b.id, kind: r.kind, sourceName, orderRef: r.orderRef ?? null, orderAt: r.at ? T(r.at) : null, day: r.day ?? r.at!.slice(0, 10), driverCode: r.code, count: r.count, committed: true })) });
  };
  const nov: { kind: 'DAILY'; day: string; code: string; count: number }[] = [];
  for (let k = 1; k <= 30; k++) {
    const day = `2026-11-${String(k).padStart(2, '0')}`;
    nov.push({ kind: 'DAILY', day, code: 'D-1012', count: k <= 20 ? 13 : 14 }); // 20×13 + 10×14 = 400
    nov.push({ kind: 'DAILY', day, code: 'D-1015', count: 12 + (k % 5) });
    nov.push({ kind: 'DAILY', day, code: 'D-1017', count: 11 + (k % 4) });
    nov.push({ kind: 'DAILY', day, code: 'D-1019', count: 10 + (k % 6) });
    nov.push({ kind: 'DAILY', day, code: 'D-1021', count: 9 + (k % 3) });
    nov.push({ kind: 'DAILY', day, code: 'D-1023', count: 10 + (k % 5) }); // يوم 20: سيارتان → لا يُنسب
  }
  await imp('تطبيق التوصيل (تجريبي)', 'orders-2026-11.xlsx', '2026-11-01', '2026-11-30', nov);
  const dec: { kind: 'SINGLE' | 'DAILY'; orderRef?: string; at?: string; day?: string; code: string; count: number }[] = [];
  let ord = 70000;
  for (let k = 1; k <= 20; k++) {
    const day = `2026-12-${String(k).padStart(2, '0')}`;
    for (let n = 0; n < 12; n++) dec.push({ kind: 'SINGLE', orderRef: `DEMO-${++ord}`, at: `${day} ${String(11 + n).padStart(2, '0')}:${String((n * 7) % 60).padStart(2, '0')}`, code: 'D-1012', count: 1 });
    dec.push({ kind: 'DAILY', day, code: 'D-1015', count: 13 + (k % 4) });
    dec.push({ kind: 'DAILY', day, code: 'D-1017', count: k === 10 ? 9 : 12 }); // يوم 10: سيارتان (17 ثم 19)
    if (k <= 20) dec.push({ kind: 'DAILY', day, code: 'D-1019', count: 11 });
    if (k <= 2) dec.push({ kind: 'DAILY', day, code: 'D-1021', count: 8 });
    if (k >= 2 && k <= 16) dec.push({ kind: 'DAILY', day, code: 'D-1023', count: 10 });
  }
  await imp('تطبيق التوصيل (تجريبي)', 'orders-2026-12-01-20.csv', '2026-12-01', '2026-12-20', dec, [{ row: 999, ar: 'رقم المندوب D-9999 غير مسجل في المنصة.', en: 'driver_code D-9999 is not registered.', code: 'D-9999', day: '2026-12-18' }]);
  await db.dataSource.updateMany({ where: { companyId: cid, key: 'orders' }, data: { lastSyncAt: T('2026-12-20 23:05'), note: 'تطبيق التوصيل (تجريبي)' } });

  // ---- تنبيهات داخلية
  await db.notification.createMany({ data: [
    { companyId: cid, userId: uOwner.id, kind: 'approval', title: 'فاتورة إصلاح أعلى من التقدير تحتاج موافقتك (بلاغ #1004)', link: '/approvals', createdAt: T('2026-12-13 16:05') },
    { companyId: cid, userId: uOwner.id, kind: 'approval', title: 'تقدير إصلاح للبلاغ #1003 بانتظار موافقتك', link: '/approvals', createdAt: T('2026-12-18 11:05') },
    { companyId: cid, userId: uOps.id, kind: 'custody.return', title: 'طلب تسليم السيارة 21', link: '/custody', createdAt: T('2026-12-21 10:31') },
    { companyId: cid, userId: uOps.id, kind: 'issue.unusable', title: 'تنبيه: المندوب أفاد أن السيارة 25 لا تصلح للاستخدام', link: `/issues/${i3.id}`, createdAt: T('2026-12-16 13:41') },
    { companyId: cid, userId: d.d21.id, kind: 'custody.assigned', title: 'تم تعيين السيارة 23 لك. أكّد الاستلام.', link: '/driver', createdAt: T('2026-12-21 09:00') },
  ] });
  await db.auditLog.create({ data: { companyId: cid, actorId: null, action: 'demo.seed', entity: 'company', entityId: cid, reason: 'تهيئة البيانات التجريبية' } });
  void cB; void v23;
  return accounts;
}

export async function isEmpty(db: PrismaClient) {
  return (await db.company.count()) === 0;
}
