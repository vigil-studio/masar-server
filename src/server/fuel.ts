import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError } from '@/lib/errors';
import { SYNC_ERROR } from '@/lib/labels';
import { addDays, dayOf, dayStart, todayRiyadh } from '@/lib/time';
import { activeFuelProviders, runSync } from './integrations/runner';

export type FuelTx = { externalId: string; plate: string; at: Date; liters: number; amount: number; station: string };

/** مولّد بيانات العرض. المزوّدون الفعليون وطبقة المزامنة في src/server/integrations. */
export interface DemoFuelGenerator { fetchTransactions(input: { plates: string[]; until: Date }): Promise<FuelTx[]> }

// مولّد أرقام ثابت (نفس النتائج في كل تشغيل)
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** مزوّد تجريبي يحاكي سجلات الوقود. البيانات وهمية بالكامل. */
export const demoFuelAdapter: DemoFuelGenerator = {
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

/** زر «جلب السجلات» في صفحة الوقود: للشركة التجريبية يشغّل المحاكاة، ولغيرها يشغّل المزوّد المفعّل فعلًا أو يرفض بوضوح. */
export async function syncFuel(ctx: Ctx, until = new Date()) {
  requirePerm(ctx, 'fuel.sync');
  const provider = await activeFuelProviders(ctx.user.companyId);
  if (!provider.length) throw new DomainError('لا يوجد مزوّد وقود مربوط. فعّل الربط من صفحة «الربط» بعد استلام بيانات المزوّد.', 'No fuel provider is connected. Enable one from the Integrations page after receiving the provider details.', 'NOT_CONNECTED');
  let added = 0, skipped = 0, unknown = 0, invalid = 0, conflicts = 0;
  for (const p of provider) {
    const r = await runSync(ctx, p, { now: until });
    added += r.added; skipped += r.duplicates; unknown += r.unmatched; invalid += r.invalid; conflicts += r.conflicts;
    if (r.result === 'FAILED') {
      const e = SYNC_ERROR[r.errorCode ?? 'INTERNAL'] ?? SYNC_ERROR.INTERNAL;
      throw new DomainError(e.ar + (added ? ` ما وصل قبل الخطأ محفوظ: ${added} عملية جديدة.` : ''), e.en + (added ? ` What arrived before the error is saved: ${added} new.` : ''), r.errorCode ?? 'FAILED');
    }
  }
  return { added, skipped, unknown, invalid, conflicts, today: todayRiyadh() };
}
