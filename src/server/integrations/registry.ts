import { prisma } from '@/lib/db';
import { addDays } from '@/lib/time';
import { demoFuelAdapter } from '../fuel';
import { loadCredentials } from './credentials';
import { petroappAdapter } from './petroapp';
import { ProviderError, type Adapter, type FuelAdapter, type ProviderKey, type TrackingAdapter } from './types';

/** إدريس «نظام واعي»: صفحة المساعدة الرسمية تؤكد وجود API للشركاء يُفعّل لكل شركة، لكن مرجع الـendpoints غير منشور. لا نكتب ربطًا بالتخمين. */
const waie: FuelAdapter = {
  provider: 'WAIE', kind: 'FUEL', simulated: false, overlapDays: 7, firstImportDays: 31, windowDays: 1, syntheticIds: false,
  readiness: () => ({ ready: false, missing: [
    { ar: 'تفعيل API Access من مدير حساب إدريس', en: 'API Access enabled by the Aldrees account manager' },
    { ar: 'توثيق الـAPI من داخل بوابة واعي', en: 'API documentation from inside the WAIE portal' },
    { ar: 'صلاحية قراءة فقط للعمليات والأسطول', en: 'Read-only access to transactions and fleet' },
  ] }),
  async fetchRange() { throw new ProviderError('NOT_CONNECTED'); },
};
/** AWTL، المتقدمة التقنية اللاسلكية (awtl.com.sa، والدخول من awtltrack.com). لا توثيق API منشور، فتوفره وتفعيله مشروطان برد المزوّد. */
const awtl: TrackingAdapter = {
  provider: 'AWTL', kind: 'TRACKING', simulated: false,
  readiness: () => ({ ready: false, missing: [
    { ar: 'رد AWTL: هل يتوفر API لحساب الشركة، وشروط تفعيله', en: 'AWTL’s answer: whether an API is available for the company account, and how it is enabled' },
    { ar: 'توثيق الـAPI والبيانات المتاحة ومعدل التحديث', en: 'API documentation, available data and refresh interval' },
    { ar: 'حساب قراءة فقط، بلا أوامر على السيارة', en: 'A read-only account with no vehicle commands' },
  ] }),
  async fetchPositions() { throw new ProviderError('NOT_CONNECTED'); },
};

/** محاكاة للشركة التجريبية فقط. (أ) نفس بيانات العرض السابقة، و(ب) مصدر ثانٍ فيه عملية تشبه عملية من (أ) لعرض التعارض. */
function demo(provider: 'DEMO' | 'DEMO2'): FuelAdapter {
  return {
    provider, kind: 'FUEL', simulated: true, overlapDays: 400, firstImportDays: 400, windowDays: 1000, syntheticIds: false,
    readiness: () => ({ ready: true, missing: [] }),
    async fetchRange({ vehicles, until }) {
      const txs = await demoFuelAdapter.fetchTransactions({ plates: vehicles.map((v) => v.externalId), until });
      const map = (t: (typeof txs)[number]) => ({ externalId: t.externalId, externalVehicleId: t.plate, externalPlate: t.plate, at: t.at, amount: t.amount, quantityMl: t.liters * 1000, station: t.station, documentRef: null });
      if (provider === 'DEMO') return txs.map(map);
      const last = new Map<string, (typeof txs)[number]>();
      for (const t of txs) last.set(t.plate, t);
      return [...last.values()].slice(-3).map((t, i) => {
        const same = i === 0; // الأولى تطابق عملية المصدر (أ) بفارق دقائق، والبقية مستقلة
        const at = same ? new Date(t.at.getTime() + 6 * 60_000) : new Date(t.at.getTime() - 26 * 3600_000);
        return { ...map(t), externalId: `B-${t.externalId}`, at, amount: same ? t.amount : t.amount + 1700, quantityMl: same ? t.liters * 1000 : t.liters * 1000 + 7000, station: 'محطة تجريبية — مصدر ثانٍ' };
      });
    },
  };
}

const petro = { a: null as FuelAdapter | null };
export function getAdapter(p: ProviderKey): Adapter {
  if (p === 'DEMO' || p === 'DEMO2') return demo(p);
  if (p === 'PETROAPP') return (petro.a ??= petroappAdapter());
  return p === 'WAIE' ? waie : awtl;
}
const own = new Map<number, { version: string; adapter: FuelAdapter }>();
/** محوّل المزوّد بمفاتيح الشركة المحفوظة من صفحة الربط، وإن لم توجد فمن متغيرات البيئة */
export async function adapterFor(companyId: number, p: ProviderKey): Promise<Adapter> {
  if (p !== 'PETROAPP') return getAdapter(p);
  const saved = await loadCredentials(companyId, p);
  if (!saved) return getAdapter(p);
  const hit = own.get(companyId);
  if (hit?.version === saved.version) return hit.adapter;
  const { baseUrl = '', username = '', password = '', statuses = '' } = saved.values;
  const adapter = petroappAdapter({ baseUrl, username, password, statuses: statuses.split(',').map((s) => s.trim()).filter(Boolean) });
  own.set(companyId, { version: saved.version, adapter });
  return adapter;
}
export const REAL_PROVIDERS: ProviderKey[] = ['WAIE', 'PETROAPP', 'AWTL'];
export const DEMO_PROVIDERS: ProviderKey[] = ['DEMO', 'DEMO2'];

/** المزوّدون المسموحون للشركة. المحاكاة لا تعمل أبدًا لشركة حقيقية. */
export async function providersFor(companyId: number): Promise<ProviderKey[]> {
  const c = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { isDemo: true } });
  return c.isDemo ? [...DEMO_PROVIDERS, ...REAL_PROVIDERS] : REAL_PROVIDERS;
}
export const windowsOf = (from: string, to: string, size: number) => {
  const out: { from: string; to: string }[] = [];
  for (let d = from; d <= to; d = addDays(d, size)) { const e = addDays(d, size - 1); out.push({ from: d, to: e < to ? e : to }); }
  return out;
};
