import { MAX_BODY } from '@/lib/limits';
import 'server-only';
import { randomUUID } from 'node:crypto';
import { sealData, unsealData } from 'iron-session';
import { prisma } from '@/lib/db';
import { NextResponse } from 'next/server';
import { loadCtx, type Ctx } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { boundedBytes } from '@/lib/bounded';

/**
 * طبقة API للواجهة المنفصلة (مثلًا على GitHub Pages).
 * - المصادقة برمز Bearer مختوم (iron-session sealData) يُرسل في ترويسة Authorization، لا بكوكي:
 *   الواجهة والخادم على نطاقين مختلفين، وكوكيز الطرف الثالث محجوبة في أغلب المتصفحات.
 * - لأن الرمز لا يُرسل تلقائيًا من المتصفح، لا ينطبق هجوم CSRF؛ ومع ذلك نشترط Content-Type: application/json للطلبات المعدِّلة.
 * - CORS بقائمة أصول محددة بدقة من CORS_ORIGINS، بلا credentials.
 * - كل فحص صلاحية يبقى هنا في الخادم عبر نفس دوال src/server.
 */
const TOKEN_TTL = 60 * 60 * 8;
/** k يميّز رمز API عن جلسة الواجهة (الختم والسر واحد)، وsid يلغي الرمز عند الخروج */
type TokenData = { uid: number; sv: number; k: 'api'; sid: string };

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (32+ chars).');
  return s;
}
export function issueToken(uid: number, sv: number) {
  return sealData({ uid, sv, k: 'api', sid: randomUUID() } satisfies TokenData, { password: secret(), ttl: TOKEN_TTL });
}

function allowedOrigins(): string[] {
  return (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
}
function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin');
  const h: Record<string, string> = { Vary: 'Origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin && allowedOrigins().includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type, X-Masar-Device';
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Max-Age'] = '600';
  }
  return h;
}
export function preflight(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin || !allowedOrigins().includes(origin)) return new NextResponse(null, { status: 403, headers: { Vary: 'Origin' } });
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}
export function json(req: Request, body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: corsHeaders(req) });
}
function errorBody(code: string, ar: string, en: string) {
  return { error: { code, ar, en } };
}

export class Unauthorized extends Error {}

async function tokenFrom(req: Request): Promise<TokenData> {
  const auth = req.headers.get('authorization') ?? '';
  const m = /^Bearer ([A-Za-z0-9._~*-]{20,2000})$/.exec(auth);
  if (!m) throw new Unauthorized();
  let data: Partial<TokenData> = {};
  try { data = await unsealData<TokenData>(m[1], { password: secret(), ttl: TOKEN_TTL }); } catch { throw new Unauthorized(); }
  // جلسة الواجهة المرسلة كرمز لا تُقبل: الحقل k يجب أن يكون api
  if (!data.uid || data.k !== 'api' || data.sv === undefined || !data.sid) throw new Unauthorized();
  return data as TokenData;
}
async function ctxFrom(req: Request): Promise<Ctx> {
  const data = await tokenFrom(req);
  const ctx = await loadCtx(data.uid, data.sv, data.sid);
  if (!ctx) throw new Unauthorized();
  return ctx;
}
/** خروج API: يلغي هذا الرمز في الخادم حتى لو بقيت نسخة منه في المتصفح */
export async function revokeToken(req: Request) {
  const { sid } = await tokenFrom(req);
  const now = Date.now();
  await prisma.revokedSession.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  await prisma.revokedSession.upsert({ where: { sid }, create: { sid, expiresAt: new Date(now + TOKEN_TTL * 1000) }, update: {} });
}

/** حالة HTTP لكل رمز؛ وما عداها طلب غير صالح (400). 409: تغيّر السجل بعد أن عرضه العميل، فيحدّث ثم يعيد القرار */
const STATUS: Record<string, number> = { RATE_LIMIT: 429, TOO_LARGE: 413, CONFLICT: 409 };

type Handler = (ctx: { req: Request; params: Record<string, string> }) => Promise<unknown>;
type AuthedHandler = (ctx: Ctx, a: { req: Request; params: Record<string, string>; url: URL }) => Promise<unknown>;

/** حد حجم الطلب لرفع الملفات: الحد نفسه في الواجهة (src/lib/limits.ts) */
const MAX_UPLOAD = MAX_BODY;

async function guard(req: Request, fn: () => Promise<unknown>, multipart = false) {
  try {
    const type = req.headers.get('content-type') ?? '';
    const isForm = multipart && type.startsWith('multipart/form-data');
    // الترويسة مطلوبة هنا، والحد الفعلي يُطبق أيضًا أثناء القراءة في fields()
    const len = req.headers.get('content-length') ?? '';
    if (isForm && !(/^\d+$/.test(len) && Number(len) <= MAX_UPLOAD)) return json(req, errorBody('TOO_LARGE', 'حجم الطلب أكبر من المسموح.', 'Request is too large.'), 413);
    if (req.method === 'POST' && !isForm && !type.startsWith('application/json')) {
      return json(req, errorBody('BAD_CONTENT_TYPE', 'نوع المحتوى يجب أن يكون JSON.', 'Content-Type must be application/json.'), 415);
    }
    const out = await fn();
    if (out instanceof Response) {
      for (const [k, v] of Object.entries(corsHeaders(req))) if (!out.headers.has(k)) out.headers.set(k, v);
      return out;
    }
    return json(req, out);
  } catch (e) {
    if (e instanceof Unauthorized) return json(req, errorBody('UNAUTHENTICATED', 'سجّل الدخول.', 'Sign in.'), 401);
    if (e instanceof ForbiddenError) return json(req, errorBody('FORBIDDEN', 'غير مسموح.', 'Not allowed.'), 403);
    if (e instanceof NotFoundError) return json(req, errorBody('NOT_FOUND', 'غير موجود.', 'Not found.'), 404);
    if (e instanceof DomainError) return json(req, errorBody(e.code ?? 'INVALID', e.ar, e.en), STATUS[e.code ?? ''] ?? 400);
    console.error('[api]', e instanceof Error ? e.message : e);
    return json(req, errorBody('SERVER_ERROR', 'خطأ في الخادم.', 'Server error.'), 500);
  }
}

export function publicRoute(fn: Handler) {
  return async (req: Request, { params }: { params: Promise<Record<string, string>> }) => guard(req, async () => fn({ req, params: await params }));
}
export function authedRoute(fn: AuthedHandler, opts: { allowMustChange?: boolean; multipart?: boolean } = {}) {
  return async (req: Request, { params }: { params: Promise<Record<string, string>> }) =>
    guard(req, async () => {
      const ctx = await ctxFrom(req);
      if (ctx.user.mustChangePassword && !opts.allowMustChange) throw new DomainError('غيّر كلمة المرور المؤقتة أولًا.', 'Change your temporary password first.', 'MUST_CHANGE_PASSWORD');
      return fn(ctx, { req, params: await params, url: new URL(req.url) });
    }, opts.multipart);
}
/** حد جسم JSON: يكفي أكبر طلب مشروع (إضافة سيارات بالجملة) ولا يسمح بطلب يملأ الذاكرة */
const MAX_JSON = 1024 * 1024;
/** يقرأ جسم JSON بحد أقصى، ويشترط أن يكون كائنًا: أي شكل آخر طلب غير صالح (400) لا خطأ خادم */
export async function body<T = Record<string, unknown>>(req: Request, max = MAX_JSON): Promise<T> {
  const raw = await boundedBytes(req.body, max);
  if (!raw) throw new DomainError('حجم الطلب أكبر من المسموح.', 'Request is too large.', 'TOO_LARGE');
  let v: unknown;
  try { v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { throw new DomainError('طلب غير صالح.', 'Invalid request body.', 'BAD_JSON'); }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new DomainError('طلب غير صالح.', 'Invalid request body.', 'BAD_JSON');
  return v as T;
}
export function intParam(v: string | undefined) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new NotFoundError(); // أكبر من عمود Int: غير موجود، لا خطأ خادم
  return n;
}
/**
 * ما يُرفع الآن عبر API من كل المستخدمين معًا (بحسب Content-Length الذي تحقق منه guard).
 * الملفات تمر في الذاكرة، فبلا هذا السقف تكفي رفعات كبيرة متزامنة لإسقاط الخادم على الجميع.
 */
const MAX_IN_FLIGHT = MAX_UPLOAD * 4;
let inFlight = 0;
/** حقول نموذج أو JSON بالشكل نفسه، مع الملفات */
export async function fields(req: Request): Promise<{ get: (k: string) => string; files: File[] }> {
  if ((req.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
    let f: FormData;
    const size = Number(req.headers.get('content-length')) || MAX_UPLOAD;
    if (inFlight + size > MAX_IN_FLIGHT) throw new DomainError('ملفات كثيرة تُرفع الآن. أعد المحاولة بعد لحظات.', 'Many files are being uploaded right now. Try again in a moment.', 'RATE_LIMIT');
    inFlight += size;
    try {
      const raw = await boundedBytes(req.body, Math.min(size, MAX_UPLOAD));
      if (!raw) throw new DomainError('حجم الطلب أكبر من المسموح.', 'Request is too large.', 'TOO_LARGE');
      try { f = await new Response(raw, { headers: { 'content-type': req.headers.get('content-type')! } }).formData(); } catch { throw new DomainError('طلب غير صالح.', 'Invalid request body.', 'BAD_FORM'); }
      return { get: (k) => { const v = f.get(k); return typeof v === 'string' ? v : ''; }, files: f.getAll('files').filter((x): x is File => typeof x !== 'string' && x.size > 0) };
    } finally { inFlight -= size; }
  }
  const b = await body(req);
  return { get: (k) => { const v = b?.[k]; return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''; }, files: [] };
}
