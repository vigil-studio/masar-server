import { prisma } from '@/lib/db';
import { getSetting } from '@/lib/settings';
import { addDays, daysInclusive, dayStart, monthRange, todayRiyadh } from '@/lib/time';

export type Alert = { kind: 'CONTRACT_END' | 'KM_LIMIT' | 'ODOMETER_STALE' | 'UNUSABLE'; vehicleId: number | null; contractId?: number; severity: 'high' | 'mid'; ar: string; en: string; link: string };

/** التنبيهات تُحسب عند العرض من البيانات الفعلية (لا مهام خلفية) */
export async function computeAlerts(companyId: number, now = new Date()): Promise<Alert[]> {
  const today = todayRiyadh(now);
  const out: Alert[] = [];
  const contracts = await prisma.contract.findMany({ where: { companyId, archived: false, endDate: { gte: today } }, include: { vehicles: { include: { vehicle: true } } } });
  const kmPct = await getSetting(companyId, 'km.alertPercent');
  for (const c of contracts) {
    const left = daysInclusive(today, c.endDate) - 1;
    if (left <= c.alertDays) {
      out.push({ kind: 'CONTRACT_END', vehicleId: null, contractId: c.id, severity: left <= 7 ? 'high' : 'mid', ar: `العقد ${c.number} ينتهي خلال ${left} يوم (${c.endDate})`, en: `Contract ${c.number} ends in ${left} day(s) (${c.endDate})`, link: `/contracts/${c.id}` });
    }
    if (c.kmLimit && c.kmLimitScope) {
      for (const cv of c.vehicles) {
        const latest = await prisma.odometerReading.findFirst({ where: { vehicleId: cv.vehicleId, supersededById: null }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
        if (!latest) continue;
        let base: number | null = null;
        if (c.kmLimitScope === 'CONTRACT_TOTAL') base = cv.startOdometer;
        else {
          const m = monthRange(today);
          const before = await prisma.odometerReading.findFirst({ where: { vehicleId: cv.vehicleId, supersededById: null, at: { lt: dayStart(m.from) } }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
          const firstIn = await prisma.odometerReading.findFirst({ where: { vehicleId: cv.vehicleId, supersededById: null, at: { gte: dayStart(m.from) } }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
          base = before?.value ?? firstIn?.value ?? null;
        }
        if (base == null) continue;
        const used = latest.value - base;
        const pct = Math.round((used / c.kmLimit) * 100);
        if (pct >= kmPct) {
          const scopeAr = c.kmLimitScope === 'PER_MONTH' ? 'هذا الشهر' : 'طوال العقد';
          const scopeEn = c.kmLimitScope === 'PER_MONTH' ? 'this month' : 'for the contract';
          out.push({ kind: 'KM_LIMIT', vehicleId: cv.vehicleId, contractId: c.id, severity: pct >= 100 ? 'high' : 'mid', ar: `السيارة ${cv.vehicle.code}: ${used} من ${c.kmLimit} كم ${scopeAr} (${pct}٪) — حسب قراءة ${latest.at.toISOString().slice(0, 10)}`, en: `Vehicle ${cv.vehicle.code}: ${used} of ${c.kmLimit} km ${scopeEn} (${pct}%) — reading of ${latest.at.toISOString().slice(0, 10)}`, link: `/vehicles/${cv.vehicleId}` });
        }
      }
    }
  }
  const staleDays = await getSetting(companyId, 'odometer.staleDays');
  const vehicles = await prisma.vehicle.findMany({ where: { companyId, archived: false } });
  const staleBefore = dayStart(addDays(today, -staleDays));
  for (const v of vehicles) {
    if (v.opStatus === 'OUT_OF_SERVICE') continue;
    const last = await prisma.odometerReading.findFirst({ where: { vehicleId: v.id, supersededById: null }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
    if (!last || last.at < staleBefore) {
      out.push({ kind: 'ODOMETER_STALE', vehicleId: v.id, severity: 'mid', ar: last ? `السيارة ${v.code}: آخر قراءة عداد قديمة (${last.at.toISOString().slice(0, 10)})` : `السيارة ${v.code}: لا توجد قراءة عداد`, en: last ? `Vehicle ${v.code}: odometer reading is stale (${last.at.toISOString().slice(0, 10)})` : `Vehicle ${v.code}: no odometer reading`, link: `/vehicles/${v.id}` });
    }
  }
  const unusable = await prisma.issue.findMany({ where: { companyId, unusable: true, stage: { kind: { in: ['OPEN'] } } }, include: { vehicle: true } });
  for (const i of unusable) {
    if (i.vehicle.opStatus !== 'ACTIVE') continue;
    out.push({ kind: 'UNUSABLE', vehicleId: i.vehicleId, severity: 'high', ar: `بلاغ #${i.number}: المندوب أفاد أن السيارة ${i.vehicle.code} لا تصلح للاستخدام — الحالة لم تتغير`, en: `Issue #${i.number}: driver says vehicle ${i.vehicle.code} is unusable — status unchanged`, link: `/issues/${i.id}` });
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}

/** موقع تجريبي ثابت حول الرياض — ليس موقعًا حيًا */
export function demoPosition(vehicleId: number, now = new Date()) {
  const base = [24.7136, 46.6753];
  const t = Math.floor(now.getTime() / 600_000); // يتغير كل 10 دقائق
  const a = (vehicleId * 1.7 + t * 0.05) % (2 * Math.PI);
  const r = 0.03 + ((vehicleId * 37) % 9) * 0.008;
  return { lat: +(base[0] + Math.sin(a) * r).toFixed(5), lng: +(base[1] + Math.cos(a) * r * 1.2).toFixed(5), at: new Date(t * 600_000) };
}
