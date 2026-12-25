import { createHash } from 'node:crypto';
import { prisma } from '@/lib/db';
import { addDays } from '@/lib/time';
import { demoFuelAdapter } from '../fuel';
import { onCredentialsChanged, savedCredentials } from './credentials';
import { petroappAdapter, petroappConfig } from './petroapp';
import { ProviderError, type Adapter, type FuelAdapter, type ProviderKey, type Readiness, type TrackingAdapter } from './types';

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

/** بتروآب بلا أي إعداد: يعرض ما ينقص ولا يتصل. هو ما يُعطى لكل من لا يملك مفاتيح تخصه. */
const petroBlank = petroappAdapter({ baseUrl: '', username: '', password: '', statuses: [] });
/** محوّل بلا شركة: للمحاكاة ولوصف المزوّد فقط. لا يحمل مفاتيح أي شركة ولا مفاتيح البيئة؛ المفاتيح تأتي من adapterFor وحدها. */
export function getAdapter(p: ProviderKey): Adapter {
  if (p === 'DEMO' || p === 'DEMO2') return demo(p);
  if (p === 'PETROAPP') return petroBlank;
  return p === 'WAIE' ? waie : awtl;
}
/** محوّل لا يعمل، يشرح السبب أولًا ثم ما ينقص. يُبقي صفات المزوّد (مثل syntheticIds) ولا يتصل بأحد. */
const blocked = (base: FuelAdapter, why: Readiness['missing'][number], rest = base.readiness().missing): FuelAdapter => ({
  ...base, readiness: () => ({ ready: false, missing: [why, ...rest] }), async fetchRange() { throw new ProviderError('NOT_CONNECTED'); },
});
const DEMO_BLOCK = { ar: 'مساحة شركة فعلية: الربط الحقيقي لا يعمل في نسخة العرض', en: 'A real company workspace: real integrations do not run in the demo' };
const UNREADABLE = { ar: 'إعادة إدخال مفاتيح الربط: تعذّرت قراءة المحفوظة (تغيّر سر الخادم)', en: 'Re-entering the API keys: the saved ones could not be read (the server secret changed)' };

/**
 * مفاتيح البيئة PETROAPP_* حساب شركة واحدة، فلا تُستخدم إلا لها:
 * - إن حُدّد PETROAPP_COMPANY_ID فهي لتلك الشركة وحدها، بشرط أن تكون شركة فعلية. قيمة غير رقمية تعني: ليست لأحد.
 * - وإن لم يُحدَّد فهي للشركة الفعلية الوحيدة في القاعدة. عند وجود شركتين فعليتين أو أكثر لا تُعطى لأي منهما حتى يُحدَّد الرقم.
 * - لا تُعطى لشركة عرض أبدًا (دخولها مشترك)، ولا لشركة لها سجل مفاتيح محفوظ، مقروءًا كان أو غير مقروء.
 */
export async function envOwner(): Promise<number | null> {
  const raw = (process.env.PETROAPP_COMPANY_ID ?? '').trim();
  if (raw) {
    if (!/^[1-9]\d{0,8}$/.test(raw)) return null;
    const c = await prisma.company.findUnique({ where: { id: Number(raw) }, select: { id: true, isDemo: true } });
    return c && !c.isDemo ? c.id : null;
  }
  const real = await prisma.company.findMany({ where: { isDemo: false }, select: { id: true }, take: 2 });
  return real.length === 1 ? real[0].id : null;
}
const key = (companyId: number, p: ProviderKey) => `${companyId}:${p}`;
const own = new Map<string, { version: string; adapter: FuelAdapter }>();
onCredentialsChanged((companyId, p) => { own.delete(key(companyId, p)); });
const cached = (companyId: number, version: string, make: () => FuelAdapter) => {
  const k = key(companyId, 'PETROAPP'), hit = own.get(k);
  if (hit?.version === version) return hit.adapter;
  const adapter = make();
  own.set(k, { version, adapter });
  return adapter;
};
/**
 * محوّل المزوّد لشركة بعينها. بتروآب: مفاتيح الشركة المحفوظة من صفحة الربط، وإن لم يكن لها سجل فمفاتيح البيئة إن كانت تخصها (envOwner).
 * غير ذلك محوّل لا يعمل يذكر ما ينقص. لا يوجد مسار يعطي شركةً مفاتيح شركة أخرى.
 */
export async function adapterFor(companyId: number, p: ProviderKey): Promise<Adapter> {
  if (p !== 'PETROAPP') return getAdapter(p);
  const { isDemo } = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { isDemo: true } });
  if (isDemo) { own.delete(key(companyId, p)); return blocked(petroBlank, DEMO_BLOCK); }
  const saved = await savedCredentials(companyId, p);
  if (saved.state === 'UNREADABLE') { own.delete(key(companyId, p)); return blocked(petroBlank, UNREADABLE, []); }
  if (saved.state === 'OK') {
    const { baseUrl = '', username = '', password = '', statuses = '' } = saved.values;
    return cached(companyId, `db:${saved.version}`, () => petroappAdapter({ baseUrl, username, password, statuses: statuses.split(',').map((x) => x.trim()).filter(Boolean) }));
  }
  if ((await envOwner()) !== companyId) { own.delete(key(companyId, p)); return petroBlank; }
  const cfg = petroappConfig();
  // البصمة تكشف تغيّر قيم البيئة فقط، ولا تُحفظ القيم نفسها في المفتاح
  return cached(companyId, `env:${createHash('sha256').update(JSON.stringify(cfg)).digest('hex')}`, () => petroappAdapter(cfg));
}
export const REAL_PROVIDERS: ProviderKey[] = ['WAIE', 'PETROAPP', 'AWTL'];
export const DEMO_PROVIDERS: ProviderKey[] = ['DEMO', 'DEMO2'];

/** المزوّدون المسموحون للشركة. المحاكاة لا تعمل أبدًا لشركة حقيقية، والمزوّد الحقيقي يُعرض في نسخة العرض ولا يعمل فيها (adapterFor). */
export async function providersFor(companyId: number): Promise<ProviderKey[]> {
  const c = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { isDemo: true } });
  return c.isDemo ? [...DEMO_PROVIDERS, ...REAL_PROVIDERS] : REAL_PROVIDERS;
}
export const windowsOf = (from: string, to: string, size: number) => {
  const out: { from: string; to: string }[] = [];
  for (let d = from; d <= to; d = addDays(d, size)) { const e = addDays(d, size - 1); out.push({ from: d, to: e < to ? e : to }); }
  return out;
};
