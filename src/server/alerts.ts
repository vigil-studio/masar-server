import { arDays, enDays } from '@/lib/text';
import { prisma } from '@/lib/db';
import { getSetting } from '@/lib/settings';
import { fleetReadings } from './odometer';
import type { Ctx } from '@/lib/auth';
import { addDays, dayOf, daysInclusive, dayStart, monthRange, todayRiyadh } from '@/lib/time';

export type Alert = { kind: 'CONTRACT_END' | 'KM_LIMIT' | 'ODOMETER_STALE' | 'UNUSABLE'; vehicleId: number | null; contractId?: number; severity: 'high' | 'mid'; ar: string; en: string; link: string };

/** التنبيهات تُحسب عند العرض من البيانات الفعلية (لا مهام خلفية) */
export async function computeAlerts(companyId: number, now = new Date()): Promise<Alert[]> {
  const today = todayRiyadh(now);
  const out: Alert[] = [];
  const contracts = await prisma.contract.findMany({ where: { companyId, archived: false, endDate: { gte: today } }, include: { vehicles: { include: { vehicle: true } } } });
  const kmPct = await getSetting(companyId, 'km.alertPercent');
  const monthFrom = monthRange(today).from;
  const readings = await fleetReadings(companyId, dayStart(monthFrom));
  for (const c of contracts) {
    const left = daysInclusive(today, c.endDate) - 1;
    if (left <= c.alertDays) {
      out.push({ kind: 'CONTRACT_END', vehicleId: null, contractId: c.id, severity: left <= 7 ? 'high' : 'mid', ar: `العقد ${c.number} ينتهي ${left === 0 ? 'اليوم' : `خلال ${arDays(left, true)}`} (${c.endDate})`, en: `Contract ${c.number} ends ${left === 0 ? 'today' : `in ${enDays(left)}`} (${c.endDate})`, link: `/contracts/${c.id}` });
    }
    // عقد لم يبدأ بعد (تجديد أُدخل مبكرًا) لا يُقاس عليه استهلاك العقد الحالي
    if (c.kmLimit && c.kmLimitScope && c.startDate <= today) {
      for (const cv of c.vehicles) {
        const rd = readings.get(cv.vehicleId), latest = rd?.last;
        if (!latest) continue;
        let base: number | null = null;
        if (c.kmLimitScope === 'CONTRACT_TOTAL') base = cv.startOdometer;
        else if (c.startDate > monthFrom) {
          // بدأ وسط الشهر: القياس من بدايته، لا من أول الشهر
          base = cv.startOdometer ?? (await prisma.odometerReading.findFirst({ where: { vehicleId: cv.vehicleId, supersededById: null, at: { gte: dayStart(c.startDate) } }, orderBy: [{ at: 'asc' }, { id: 'asc' }], select: { value: true } }))?.value ?? null;
        } else base = rd?.before?.value ?? rd?.first?.value ?? null;
        if (base == null) continue;
        const used = latest.value - base;
        const pct = Math.round((used / c.kmLimit) * 100);
        if (pct >= kmPct) {
          const scopeAr = c.kmLimitScope === 'PER_MONTH' ? 'هذا الشهر' : 'طوال العقد';
          const scopeEn = c.kmLimitScope === 'PER_MONTH' ? 'this month' : 'for the contract';
          out.push({ kind: 'KM_LIMIT', vehicleId: cv.vehicleId, contractId: c.id, severity: pct >= 100 ? 'high' : 'mid', ar: `السيارة ${cv.vehicle.code}: ${used} من ${c.kmLimit} كم ${scopeAr} (${pct}٪) — حسب قراءة ${dayOf(latest.at)}`, en: `Vehicle ${cv.vehicle.code}: ${used} of ${c.kmLimit} km ${scopeEn} (${pct}%) — reading of ${dayOf(latest.at)}`, link: `/vehicles/${cv.vehicleId}` });
        }
      }
    }
  }
  const staleDays = await getSetting(companyId, 'odometer.staleDays');
  const vehicles = await prisma.vehicle.findMany({ where: { companyId, archived: false } });
  const staleBefore = dayStart(addDays(today, -staleDays));
  for (const v of vehicles) {
    if (v.opStatus === 'OUT_OF_SERVICE') continue;
    const last = readings.get(v.id)?.last;
    if (!last || last.at < staleBefore) {
      out.push({ kind: 'ODOMETER_STALE', vehicleId: v.id, severity: 'mid', ar: last ? `السيارة ${v.code}: آخر قراءة عداد قديمة (${dayOf(last.at)})` : `السيارة ${v.code}: لا توجد قراءة عداد`, en: last ? `Vehicle ${v.code}: odometer reading is stale (${dayOf(last.at)})` : `Vehicle ${v.code}: no odometer reading`, link: `/vehicles/${v.id}` });
    }
  }
  const unusable = await prisma.issue.findMany({ where: { companyId, unusable: true, stage: { kind: { in: ['OPEN'] } } }, include: { vehicle: true } });
  for (const i of unusable) {
    if (i.vehicle.opStatus !== 'ACTIVE') continue;
    out.push({ kind: 'UNUSABLE', vehicleId: i.vehicleId, severity: 'high', ar: `بلاغ #${i.number}: المندوب أفاد أن السيارة ${i.vehicle.code} لا تصلح للاستخدام — الحالة لم تتغير`, en: `Issue #${i.number}: driver says vehicle ${i.vehicle.code} is unusable — status unchanged`, link: `/issues/${i.id}` });
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}

/** تنبيهات يحق لهذا المستخدم رؤيتها: تنبيه العقد يحتاج صلاحية العقود، وتنبيه البلاغ صلاحية البلاغات، والباقي صلاحية السيارات */
export async function alertsFor(ctx: Ctx, now = new Date()): Promise<Alert[]> {
  const p = ctx.perms;
  const sees = (a: Alert) => (a.kind === 'CONTRACT_END' || a.kind === 'KM_LIMIT' ? p.has('contracts.view') : a.kind === 'UNUSABLE' ? p.has('issues.view') || p.has('issues.manage') : p.has('vehicles.view'));
  return (await computeAlerts(ctx.user.companyId, now)).filter(sees);
}

/** عدد العقود القريبة من الانتهاء لشارة القائمة، بلا حساب بقية التنبيهات في كل صفحة */
export async function endingContracts(companyId: number, now = new Date()) {
  const today = todayRiyadh(now);
  const cs = await prisma.contract.findMany({ where: { companyId, archived: false, endDate: { gte: today, lte: addDays(today, 366) } }, select: { endDate: true, alertDays: true } });
  return cs.filter((c) => daysInclusive(today, c.endDate) - 1 <= c.alertDays).length;
}

/** موقع تجريبي ثابت حول الرياض — ليس موقعًا حيًا */
export function demoPosition(vehicleId: number, now = new Date()) {
  const base = [24.7136, 46.6753];
  const t = Math.floor(now.getTime() / 600_000); // يتغير كل 10 دقائق
  const a = (vehicleId * 1.7 + t * 0.05) % (2 * Math.PI);
  const r = 0.03 + ((vehicleId * 37) % 9) * 0.008;
  return { lat: +(base[0] + Math.sin(a) * r).toFixed(5), lng: +(base[1] + Math.cos(a) * r * 1.2).toFixed(5), at: new Date(t * 600_000) };
}
