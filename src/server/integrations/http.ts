import { boundedBytes } from '@/lib/bounded';
import { providerFetch } from './outbound';
import { ProviderError, boundedRetryAfter } from './types';

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;

/** طلب قراءة لمزوّد خارجي عبر HTTPS ولعناوين عامة فقط (outbound.ts)، بمهلة وحد حجم وأخطاء مصنّفة. لا يُسجّل العنوان ولا الترويسات ولا الرد. */
export async function providerJson(url: string, init: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string } = {}, f: typeof fetch = providerFetch): Promise<unknown> {
  if (!/^https:\/\//i.test(url)) throw new ProviderError('NOT_CONNECTED');
  let res: Response;
  try {
    res = await f(url, { method: init.method ?? 'GET', headers: { Accept: 'application/json', ...init.headers }, body: init.body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'TIMEOUT' : 'UNAVAILABLE');
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError('AUTH');
  if (res.status === 429) throw new ProviderError('RATE_LIMIT', retryAfter(res.headers.get('retry-after')));
  if (res.status >= 500) throw new ProviderError('UNAVAILABLE', retryAfter(res.headers.get('retry-after')));
  if (!res.ok) throw new ProviderError('BAD_RESPONSE');
  let text: string;
  try {
    const raw = await boundedBytes(res.body, MAX_BYTES);
    if (!raw) throw new ProviderError('BAD_RESPONSE');
    text = new TextDecoder().decode(raw);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(e instanceof Error && e.name === 'TimeoutError' ? 'TIMEOUT' : 'UNAVAILABLE'); }
  try { return JSON.parse(text); } catch { throw new ProviderError('BAD_RESPONSE'); }
}
/**
 * ترويسة Retry-After: ثوانٍ أو تاريخ HTTP. الناتج محدود دائمًا بيوم واحد (MAX_RETRY_AFTER_MS):
 * قيمة هائلة كانت تنتج تاريخًا غير صالح يُسقط إغلاق المزامنة، وقيمة كبيرة صحيحة كانت تقفل المزوّد بقدرها.
 */
export function retryAfter(v: string | null): number | undefined {
  const t = (v ?? '').trim();
  if (!t) return undefined;
  // أرقام فقط = ثوانٍ (ولو تجاوزت مدى الأرقام فتصير Infinity ثم تُحدّ). غير ذلك يُقرأ تاريخًا.
  return boundedRetryAfter(/^[+-]?\d+(\.\d+)?$/.test(t) ? Number(t) * 1000 : Date.parse(t) - Date.now());
}
