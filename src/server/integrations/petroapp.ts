import { createHash } from 'node:crypto';
import { riyadhLocalToDate } from '@/lib/time';
import { providerJson } from './http';
import { providerFetch } from './outbound';
import { LIMITS, ProviderError, type FuelAdapter, type FuelItem, type Readiness } from './types';

/**
 * بتروآب: مكتوب من التوثيق الرسمي المنشور https://service.petroapp.com.sa/ (اطُّلع عليه 2026-12-23، وموسوم «beta»).
 * مختبَر على ردود محاكاة بنفس شكل التوثيق فقط، ولم يُجرّب على حساب حقيقي.
 * - قراءة فقط: get_apiKey ثم GET bills. التوثيق يتضمن عمليات كتابة وحذف، ولا نستدعيها.
 * - العنوان الرسمي للإنتاج غير منشور (التوثيق يعرض staging)، فلا نضع عنوانًا افتراضيًا.
 * - الفواتير الموثقة بلا رقم عملية: نبني بصمة ثابتة من حقولها.
 * - معنى الحقل status غير موثق: لا يعمل الربط حتى تُحدَّد القيم المقبولة بعد تأكيد المزوّد.
 * - متغيرات البيئة PETROAPP_* تخص شركة واحدة فقط، والقاعدة في registry.ts (envOwner). لا تُقرأ من أي مكان آخر.
 */
const env = (k: string) => (process.env[k] ?? '').trim();
export function petroappConfig() {
  return { baseUrl: env('PETROAPP_BASE_URL').replace(/\/+$/, ''), username: env('PETROAPP_USERNAME'), password: env('PETROAPP_PASSWORD'), statuses: env('PETROAPP_ACCEPTED_STATUSES').split(',').map((s) => s.trim()).filter(Boolean) };
}
type Cfg = ReturnType<typeof petroappConfig>;

function readiness(c: Cfg): Readiness {
  const missing: Readiness['missing'] = [];
  if (!/^https:\/\//.test(c.baseUrl)) missing.push({ ar: 'عنوان الخدمة الرسمي للإنتاج', en: 'Official production base URL' });
  if (!c.username || !c.password) missing.push({ ar: 'حساب خدمة الويب من دعم بتروآب', en: 'Web-service credentials from PetroApp support' });
  if (!c.statuses.length) missing.push({ ar: 'تأكيد معنى حالة الفاتورة (status) وهل المبلغ شامل الضريبة', en: 'Confirmation of the bill status values and whether cost includes VAT' });
  return { ready: !missing.length, missing };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (v == null ? '' : String(v).trim());

/**
 * نصوص الفاتورة تُضبط هنا مرة واحدة فتصل كل الجداول محدودة:
 * رقم السيارة أو اللوحة الأطول من الحد يجعل الفاتورة غير صالحة (قصّه قد يطابق سيارة أخرى)، واسم المحطة ورقم الرحلة يُقصّان.
 */
export function parseBill(raw: unknown): (FuelItem & { status: string }) | null {
  const b = obj(raw);
  const at = riyadhLocalToDate(str(b.bill_date));
  const cost = Number(b.cost), liters = Number(b.num_of_liters);
  if (!at || !Number.isFinite(cost)) return null;
  const vehicle = str(b.vehicle_id), plate = `${str(b.plate_letter)} ${str(b.plate_snum)}`.trim();
  if (vehicle.length > LIMITS.vehicleId || plate.length > LIMITS.plate) return null;
  const station = str(b.station_name).slice(0, LIMITS.station) || null;
  const amount = Math.round(cost * 100), quantityMl = b.num_of_liters != null && Number.isFinite(liters) ? Math.round(liters * 1000) : null;
  const externalVehicleId = vehicle || (plate ? `plate:${plate}` : 'unknown');
  const externalId = 'h:' + createHash('sha256').update([externalVehicleId, str(b.bill_date), quantityMl ?? '', amount, station ?? ''].join('|')).digest('hex').slice(0, 32);
  return { externalId, externalVehicleId, externalPlate: plate || null, at, amount, quantityMl, station, documentRef: str(b.trip_number).slice(0, LIMITS.documentRef) || null, status: str(b.status) };
}

/**
 * حدود النافذة الواحدة (يوم): العنوان يكتبه المالك، فخادم معطوب أو معادٍ لا يصح أن يملأ الذاكرة أو يُبقي الطلب ساعات.
 * التوثيق يذكر صفحات من 10 فواتير: نقبل حتى عشرة أضعافها في الصفحة، و5000 سجل وأربع دقائق للنافذة.
 */
const PAGE_ITEMS = 100, WINDOW_ITEMS = 5000, WINDOW_MS = 4 * 60_000, MAX_PAGES = 500;
export type PetroLimits = { windowMs?: number; now?: () => number };

/** الإعداد يُمرَّر صراحة دائمًا: لا قراءة ضمنية لمتغيرات البيئة، فلا يصل حسابها إلا للشركة التي يقررها registry.ts */
export function petroappAdapter(cfg: Cfg, f: typeof fetch = providerFetch, pauseMs = 250, limits: PetroLimits = {}): FuelAdapter {
  const windowMs = limits.windowMs ?? WINDOW_MS, clock = limits.now ?? Date.now;
  let token: { value: string; until: number } | null = null;
  const login = async () => {
    token = null; // لا يبقى رمز قديم إذا فشل الدخول
    const r = obj(await providerJson(`${cfg.baseUrl}/get_apiKey`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: cfg.username, password: cfg.password }).toString() }, f));
    const d = obj(r.data);
    if (r.success !== true || !d.api_key) throw new ProviderError('AUTH');
    token = { value: String(d.api_key), until: Date.now() + Math.min(Number(d.expires_in) || 3600, 86400) * 1000 };
    return token.value;
  };
  return {
    provider: 'PETROAPP', kind: 'FUEL', simulated: false, overlapDays: 3, firstImportDays: 31, windowDays: 1, syntheticIds: true,
    readiness: () => readiness(cfg),
    async fetchRange({ from, to, invalid, beat }) {
      if (!readiness(cfg).ready) throw new ProviderError('NOT_CONNECTED');
      const started = clock();
      // رمز محفوظ من مزامنة سابقة قد يكون أُلغي لدى المزوّد قبل موعده: عند رفضه ندخل من جديد مرة واحدة فقط
      let cached = !!token && token.until > Date.now();
      let auth = cached ? token!.value : await login();
      const get = async (page: number) => {
        try { return await providerJson(`${cfg.baseUrl}/bills?${new URLSearchParams({ page: String(page), from, to, lang: 'en' })}`, { headers: { Authorization: `Bearer ${auth}` } }, f); } catch (e) {
          if (e instanceof ProviderError && e.code === 'AUTH') token = null; // الرمز المرفوض لا يُعاد استخدامه في أي مزامنة تالية
          throw e;
        }
      };
      const out: FuelItem[] = [];
      let seen = 0, bad = 0;
      for (let page = 1, last = 1; page <= last; page++) {
        if (clock() - started > windowMs) throw new ProviderError('TIMEOUT', undefined, true);
        let body: unknown;
        try { body = await get(page); } catch (e) {
          // رمز صدر في هذه المزامنة ورُفض: لا نكرر الدخول. ورمز محفوظ رُفض: دخول واحد ثم الصفحة نفسها مرة واحدة.
          if (!cached || !(e instanceof ProviderError) || e.code !== 'AUTH') throw e;
          cached = false; auth = await login(); body = await get(page);
        }
        const r = obj(body), d = obj(r.data);
        if (r.success !== true || !Array.isArray(d.data)) throw new ProviderError('BAD_RESPONSE');
        last = Number(d.last_page) || 0;
        seen += d.data.length;
        if (last > MAX_PAGES || d.data.length > PAGE_ITEMS || seen > WINDOW_ITEMS) throw new ProviderError('BAD_RESPONSE');
        for (const raw of d.data) {
          // الحالة أولًا: فاتورة ملغاة أو مسودة لا تدخل ولا توقف شيئًا. والمقبولة التي لا تُقرأ تُحسب «غير صالحة» وتُكمل النافذة.
          if (!cfg.statuses.includes(str(obj(raw).status))) continue;
          const b = parseBill(raw);
          if (!b) { bad++; continue; }
          const { status: _s, ...item } = b; out.push(item);
        }
        await beat?.();
        if (page < last && pauseMs) await new Promise((x) => setTimeout(x, pauseMs)); // حد الطلبات غير منشور، فنتمهّل
      }
      if (bad) invalid?.(bad);
      return out;
    },
  };
}
