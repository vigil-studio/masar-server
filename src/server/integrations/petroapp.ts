import { createHash } from 'node:crypto';
import { riyadhLocalToDate } from '@/lib/time';
import { providerJson } from './http';
import { providerFetch } from './outbound';
import { ProviderError, type FuelAdapter, type FuelItem, type Readiness } from './types';

/**
 * بتروآب: مكتوب من التوثيق الرسمي المنشور https://service.petroapp.com.sa/ (اطُّلع عليه 2026-12-23، وموسوم «beta»).
 * مختبَر على ردود محاكاة بنفس شكل التوثيق فقط، ولم يُجرّب على حساب حقيقي.
 * - قراءة فقط: get_apiKey ثم GET bills. التوثيق يتضمن عمليات كتابة وحذف، ولا نستدعيها.
 * - العنوان الرسمي للإنتاج غير منشور (التوثيق يعرض staging)، فلا نضع عنوانًا افتراضيًا.
 * - الفواتير الموثقة بلا رقم عملية: نبني بصمة ثابتة من حقولها.
 * - معنى الحقل status غير موثق: لا يعمل الربط حتى تُحدَّد القيم المقبولة بعد تأكيد المزوّد.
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

export function parseBill(raw: unknown): (FuelItem & { status: string }) | null {
  const b = obj(raw);
  const at = riyadhLocalToDate(str(b.bill_date));
  const cost = Number(b.cost), liters = Number(b.num_of_liters);
  if (!at || !Number.isFinite(cost)) return null;
  const vehicle = str(b.vehicle_id), plate = `${str(b.plate_letter)} ${str(b.plate_snum)}`.trim();
  const station = str(b.station_name) || null;
  const amount = Math.round(cost * 100), quantityMl = b.num_of_liters != null && Number.isFinite(liters) ? Math.round(liters * 1000) : null;
  const externalVehicleId = vehicle || (plate ? `plate:${plate}` : 'unknown');
  const externalId = 'h:' + createHash('sha256').update([externalVehicleId, str(b.bill_date), quantityMl ?? '', amount, station ?? ''].join('|')).digest('hex').slice(0, 32);
  return { externalId, externalVehicleId, externalPlate: plate || null, at, amount, quantityMl, station, documentRef: str(b.trip_number) || null, status: str(b.status) };
}

export function petroappAdapter(cfg = petroappConfig(), f: typeof fetch = providerFetch, pauseMs = 250): FuelAdapter {
  let token: { value: string; until: number } | null = null;
  const login = async () => {
    const r = obj(await providerJson(`${cfg.baseUrl}/get_apiKey`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: cfg.username, password: cfg.password }).toString() }, f));
    const d = obj(r.data);
    if (r.success !== true || !d.api_key) throw new ProviderError('AUTH');
    token = { value: String(d.api_key), until: Date.now() + Math.min(Number(d.expires_in) || 3600, 86400) * 1000 };
    return token.value;
  };
  return {
    provider: 'PETROAPP', kind: 'FUEL', simulated: false, overlapDays: 3, firstImportDays: 31, windowDays: 1, syntheticIds: true,
    readiness: () => readiness(cfg),
    async fetchRange({ from, to }) {
      if (!readiness(cfg).ready) throw new ProviderError('NOT_CONNECTED');
      const auth = token && token.until > Date.now() ? token.value : await login();
      const out: FuelItem[] = [];
      for (let page = 1, last = 1; page <= last; page++) {
        const q = new URLSearchParams({ page: String(page), from, to, lang: 'en' });
        const r = obj(await providerJson(`${cfg.baseUrl}/bills?${q}`, { headers: { Authorization: `Bearer ${auth}` } }, f));
        const d = obj(r.data);
        if (r.success !== true || !Array.isArray(d.data)) throw new ProviderError('BAD_RESPONSE');
        last = Number(d.last_page) || 0;
        if (last > 500) throw new ProviderError('BAD_RESPONSE');
        for (const raw of d.data) {
          const b = parseBill(raw);
          if (!b) throw new ProviderError('BAD_RESPONSE');
          if (cfg.statuses.includes(b.status)) { const { status: _s, ...item } = b; out.push(item); }
        }
        if (page < last && pauseMs) await new Promise((x) => setTimeout(x, pauseMs)); // حد الطلبات غير منشور، فنتمهّل
      }
      return out;
    },
  };
}
