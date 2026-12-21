import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError } from '@/lib/errors';
import { computeVat } from '@/lib/money';
import { addDays, dayOf, dayStart, todayRiyadh } from '@/lib/time';
import { getSetting } from '@/lib/settings';
import { notifyByPerm } from './notify';

export type FuelTx = { externalId: string; plate: string; at: Date; liters: number; amount: number; station: string };

/** واجهة مزوّد الوقود. التنفيذ الفعلي يُكتب عند توفر توثيق API رسمي وصلاحية من حساب العميل. */
export interface FuelProviderAdapter {
  key: string;
  nameAr: string;
  nameEn: string;
  mode: 'DEMO' | 'NOT_CONNECTED' | 'CONNECTED';
  fetchTransactions(input: { plates: string[]; until: Date }): Promise<FuelTx[]>;
}

/** مزوّد مستقبلي (مثل بتروآب): غير مفعّل. لا endpoints مخترعة. */
export const futureProviderAdapter: FuelProviderAdapter = {
  key: 'provider', nameAr: 'مزوّد الوقود (غير مفعّل)', nameEn: 'Fuel provider (not connected)', mode: 'NOT_CONNECTED',
  async fetchTransactions() {
    throw new DomainError('الربط مع مزوّد الوقود غير مفعّل: يحتاج توثيق API رسميًا وصلاحية من حساب العميل.', 'Fuel provider integration is not connected: needs official API documentation and client account access.');
  },
};

// مولّد أرقام ثابت (نفس النتائج في كل تشغيل)
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** مزوّد تجريبي يحاكي سجلات الوقود. البيانات وهمية بالكامل. */
export const demoFuelAdapter: FuelProviderAdapter = {
  key: 'demo', nameAr: 'مزوّد وقود تجريبي', nameEn: 'Demo fuel provider', mode: 'DEMO',
  async fetchTransactions({ plates, until }) {
    const out: FuelTx[] = [];
    const end = dayOf(until);
    for (const plate of plates) {
      const seed = [...plate].reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
      const r = rng(seed);
      const fixed = plate === DEMO_PLATE_12;
      for (let d = '2026-10-01'; d <= end; d = addDays(d, fixed ? 7 : 3 + Math.floor(r() * 3))) {
        // السيارة 12: أربع تعبئات أسبوعية بـ 50 ريال (مثال العرض: 200 ريال في نوفمبر)
        const day = d;
        const amount = fixed ? 5000 : 4000 + Math.round(r() * 60) * 100;
        const at = new Date(dayStart(day).getTime() + (8 + Math.floor(r() * 12)) * 3600_000);
        if (at > until) break;
        out.push({ externalId: `DEMO-${plate.replace(/\W/g, '')}-${day}`, plate, at, liters: Math.round(amount / 233), amount, station: fixed ? 'محطة تجريبية — الملز' : 'محطة تجريبية' });
      }
    }
    return out;
  },
};
export const DEMO_PLATE_12 = 'DEMO 1212';

export function activeFuelAdapter(): FuelProviderAdapter {
  return demoFuelAdapter;
}

/** جلب سجلات الوقود: كل عملية تُسجّل مرة واحدة (sourceRef فريد) وتنتظر اعتماد المالك */
export async function syncFuel(ctx: Ctx, until = new Date()) {
  requirePerm(ctx, 'fuel.sync');
  const cid = ctx.user.companyId;
  const adapter = activeFuelAdapter();
  const vehicles = await prisma.vehicle.findMany({ where: { companyId: cid } });
  const byPlate = new Map(vehicles.map((v) => [v.plate, v]));
  const txs = await adapter.fetchTransactions({ plates: vehicles.map((v) => v.plate), until });
  const fuelCat = await prisma.expenseCategory.findFirstOrThrow({ where: { companyId: cid, key: 'fuel' } });
  const rate = await getSetting(cid, 'vat.defaultRateBp');
  const existing = new Set((await prisma.expense.findMany({ where: { companyId: cid, source: 'FUEL_PROVIDER' }, select: { sourceRef: true } })).map((e) => e.sourceRef));
  let added = 0, skipped = 0, unknown = 0;
  await prisma.$transaction(async (tx) => {
    for (const t of txs) {
      if (existing.has(t.externalId)) { skipped++; continue; }
      const v = byPlate.get(t.plate);
      if (!v) { unknown++; continue; }
      const day = dayOf(t.at);
      await tx.expense.create({
        data: {
          companyId: cid, vehicleId: v.id, categoryId: fuelCat.id, description: `${t.station} — ${t.liters} لتر`, source: 'FUEL_PROVIDER', sourceRef: t.externalId,
          docDate: day, serviceStart: day, serviceEnd: day, vatMode: 'INCLUSIVE', vatRateBp: rate, ...computeVat(t.amount, 'INCLUSIVE', rate), docException: 'سجل المزوّد (تجريبي)',
          status: 'PENDING', createdById: ctx.user.id,
        },
      });
      added++;
    }
    await tx.dataSource.updateMany({ where: { companyId: cid, key: 'fuel' }, data: { lastSyncAt: new Date() } });
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'fuel.sync', entity: 'data_source', after: { adapter: adapter.key, added, skipped, unknown } });
    if (added) await notifyByPerm(tx, cid, 'OWNER', { kind: 'approval', title: `${added} عملية وقود بانتظار الاعتماد`, link: '/approvals?type=fuel' }, ctx.user.id);
  });
  return { added, skipped, unknown, today: todayRiyadh() };
}
