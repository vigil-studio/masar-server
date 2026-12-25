import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { MAX_BODY } from './limits';

/** أكبر جسم مقبول بلا جلسة: نموذج الدخول وتغيير اللغة أصغر منه بكثير */
const SMALL = 64 * 1024;
/** مجموع أجسام النماذج الكبيرة في اللحظة الواحدة */
export const PAGE_BUDGET = 3 * MAX_BODY;
let held = 0;

/** null: يمر. رقم: يُرفض قبل أن يصل إلى Next */
export function pageBodyVerdict(req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>, busy = held): { refuse: number } | { hold: number } {
  if (req.method === 'GET' || req.method === 'HEAD' || (req.url ?? '').startsWith('/api/')) return { hold: 0 }; // /api يتحقق من الرمز قبل القراءة، وله سقفه
  if (req.headers['transfer-encoding']) return { refuse: 411 }; // المتصفح يرسل الطول دائمًا
  const len = Number(req.headers['content-length'] ?? 0);
  if (len <= SMALL) return { hold: 0 };
  if (len > MAX_BODY || !/(^|;\s*)masar_session=/.test(req.headers.cookie ?? '')) return { refuse: 413 };
  return busy + len > PAGE_BUDGET ? { refuse: 503 } : { hold: len };
}

/**
 * Next يجمع جسم كل نموذج في الذاكرة قبل أن يعمل الوسيط أو يتحقق أحد من الجلسة، والحد هناك لكل طلب وحده.
 * فبلا هذا الحارس تكفي طلبات كبيرة متزامنة على صفحة الدخول، بلا حساب، لإسقاط الخادم. يعمل قبل Next على كل خادم HTTP في العملية.
 */
export function installBodyGuard() {
  const proto = http.Server.prototype as unknown as { emit: (ev: string, ...a: unknown[]) => boolean; masarGuard?: true };
  if (proto.masarGuard) return;
  proto.masarGuard = true;
  const emit = proto.emit;
  proto.emit = function (this: unknown, ev: string, ...a: unknown[]) {
    if (ev === 'request') {
      const [req, res] = a as [IncomingMessage, ServerResponse], v = pageBodyVerdict(req);
      if ('refuse' in v) { res.writeHead(v.refuse, { connection: 'close', ...(v.refuse === 503 ? { 'retry-after': '5' } : {}) }).end(); return true; }
      if (v.hold) { held += v.hold; res.once('close', () => { held -= v.hold; }); }
    }
    return emit.call(this, ev, ...a);
  };
}
