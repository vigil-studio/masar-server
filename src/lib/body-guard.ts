import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { unsealData } from 'iron-session';
import { loadCtx } from './auth';
import { MAX_BODY, MAX_JSON } from './limits';

/** أكبر جسم مقبول بلا جلسة: نموذج الدخول وتغيير اللغة أصغر منه بكثير */
const SMALL = 64 * 1024;
const PER_USER = 2, IDLE_MS = 30_000, TOTAL_MS = 5 * 60_000, SESSION_TTL = 60 * 60 * 12;
/** مجموع أجسام النماذج الكبيرة في اللحظة الواحدة */
export const PAGE_BUDGET = 3 * MAX_BODY;
/** مسارا الرفع في الواجهة البرمجية: يتحققان من الرمز قبل القراءة، ولهما سقفهما في src/server/api/http.ts. ما عداهما، وأي كتابة غريبة للمسار، يخضع للحد الصغير */
const API_UPLOAD = /^\/api\/v1\/(accidents|documents)(\?|$)/;

type Req = Pick<IncomingMessage, 'method' | 'url' | 'headers'>;
/** 0: يمر. رقم: يُرفض به. 'session': جسم كبير على صفحة، يحتاج جلسة صحيحة ومكانًا */
export function sizeVerdict(req: Req): number | 'session' {
  if (req.method === 'GET' || req.method === 'HEAD') return 0;
  const url = req.url ?? '';
  if (API_UPLOAD.test(url)) return 0;
  if (req.headers['transfer-encoding']) return 411; // المتصفح يرسل الطول دائمًا
  const len = Number(req.headers['content-length'] ?? 0);
  if (len <= SMALL) return 0;
  if (url.startsWith('/api/')) return len <= MAX_JSON ? 0 : 413;
  return len <= MAX_BODY ? 'session' : 413;
}
/** ختم الجلسة ثم حالتها في القاعدة، كما تفحصها الصفحات: كوكي مزوّرة أو جلسة ملغاة أو حساب موقوف لا يحجز مكانًا */
export async function sessionUid(cookie: string | undefined): Promise<number | null> {
  const raw = (cookie ?? '').split(/;\s*/).find((c) => c.startsWith('masar_session='))?.slice(14), password = process.env.SESSION_SECRET ?? '';
  if (!raw || password.length < 32) return null;
  let s: { uid?: number; sv?: number; k?: string; sid?: string };
  try {
    s = await unsealData(decodeURIComponent(raw), { password, ttl: SESSION_TTL });
  } catch { return null; }
  if (s.k !== 'web' || !s.uid || s.sv === undefined || !s.sid) return null;
  return (await loadCtx(s.uid, s.sv, s.sid)) ? s.uid : null;
}

const holding = new Map<number, number>();
let held = 0;
/** يحجز المكان أو يرجع سبب الرفض. release تُستدعى مرة واحدة */
export function hold(uid: number, len: number): { release: () => void } | null {
  const mine = holding.get(uid) ?? 0;
  if (mine >= PER_USER || held + len > PAGE_BUDGET) return null;
  holding.set(uid, mine + 1); held += len;
  let done = false;
  return { release: () => { if (done) return; done = true; held -= len; const n = (holding.get(uid) ?? 1) - 1; if (n > 0) holding.set(uid, n); else holding.delete(uid); } };
}
/** يقطع إرسالًا صامتًا أو أطول من المعقول فلا يبقى المكان محجوزًا. نراقب عدّاد المقبس، لا أحداث البيانات: المستمع هنا يستهلك الجسم قبل Next */
function watch(req: IncomingMessage, res: ServerResponse) {
  const start = Date.now(); let seen = req.socket.bytesRead, at = start;
  const timer = setInterval(() => {
    if (req.complete) { clearInterval(timer); return; }
    const now = Date.now();
    if (req.socket.bytesRead !== seen) { seen = req.socket.bytesRead; at = now; }
    if (now - at > IDLE_MS || now - start > TOTAL_MS) { clearInterval(timer); req.socket.destroy(); }
  }, 5_000);
  timer.unref(); res.once('close', () => clearInterval(timer));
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
    if (ev !== 'request') return emit.call(this, ev, ...a);
    const [req, res] = a as [IncomingMessage, ServerResponse], v = sizeVerdict(req);
    const refuse = (status: number) => { res.writeHead(status, { connection: 'close', ...(status === 503 ? { 'retry-after': '5' } : {}) }).end(); };
    if (v === 0) return emit.call(this, ev, ...a);
    if (v !== 'session') { refuse(v); return true; }
    void sessionUid(req.headers.cookie).then((uid) => {
      if (res.destroyed || req.destroyed || req.socket.destroyed) return;
      if (!uid) { refuse(413); return; }
      const slot = hold(uid, Number(req.headers['content-length']));
      if (!slot) { refuse(503); return; }
      // المقبس أيضًا: رد في صف الانتظار على الاتصال نفسه (pipelining) قد لا يصله close إذا انقطع المقبس قبل دوره
      const { socket } = req, free = () => { slot.release(); socket.removeListener('close', free); };
      res.once('close', free); socket.once('close', free); watch(req, res);
      emit.call(this, ev, ...a);
    }).catch((e: unknown) => { console.error('[body-guard]', e); if (!res.headersSent && !res.destroyed) refuse(503); });
    return true;
  };
}
