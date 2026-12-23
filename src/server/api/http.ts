import 'server-only';
import { sealData, unsealData } from 'iron-session';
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
type TokenData = { uid: number; sv: number };

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (32+ chars).');
  return s;
}
export function issueToken(uid: number, sv: number) {
  return sealData({ uid, sv } satisfies TokenData, { password: secret(), ttl: TOKEN_TTL });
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

async function ctxFrom(req: Request): Promise<Ctx> {
  const auth = req.headers.get('authorization') ?? '';
  const m = /^Bearer (.+)$/.exec(auth);
  if (!m) throw new Unauthorized();
  let data: Partial<TokenData> = {};
  try { data = await unsealData<TokenData>(m[1], { password: secret(), ttl: TOKEN_TTL }); } catch { throw new Unauthorized(); }
  if (!data.uid) throw new Unauthorized();
  const ctx = await loadCtx(data.uid, data.sv);
  if (!ctx) throw new Unauthorized();
  return ctx;
}

type Handler = (ctx: { req: Request; params: Record<string, string> }) => Promise<unknown>;
type AuthedHandler = (ctx: Ctx, a: { req: Request; params: Record<string, string>; url: URL }) => Promise<unknown>;

/** حد حجم الطلب لرفع الملفات: 6 ملفات × 8 ميجابايت + هامش للحقول */
const MAX_UPLOAD = 6 * 8 * 1024 * 1024 + 1024 * 1024;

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
    if (e instanceof DomainError) return json(req, errorBody(e.code ?? 'INVALID', e.ar, e.en), e.code === 'RATE_LIMIT' ? 429 : 400);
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
export async function body<T = Record<string, unknown>>(req: Request): Promise<T> {
  try { return (await req.json()) as T; } catch { throw new DomainError('طلب غير صالح.', 'Invalid request body.', 'BAD_JSON'); }
}
export function intParam(v: string | undefined) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new NotFoundError();
  return n;
}
/** حقول نموذج أو JSON بالشكل نفسه، مع الملفات */
export async function fields(req: Request): Promise<{ get: (k: string) => string; files: File[] }> {
  if ((req.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
    let f: FormData;
    const raw = await boundedBytes(req.body, MAX_UPLOAD);
    if (!raw) throw new DomainError('حجم الطلب أكبر من المسموح.', 'Request is too large.', 'TOO_LARGE');
    try { f = await new Response(raw, { headers: { 'content-type': req.headers.get('content-type')! } }).formData(); } catch { throw new DomainError('طلب غير صالح.', 'Invalid request body.', 'BAD_FORM'); }
    return { get: (k) => { const v = f.get(k); return typeof v === 'string' ? v : ''; }, files: f.getAll('files').filter((x): x is File => typeof x !== 'string' && x.size > 0) };
  }
  const b = await body(req);
  return { get: (k) => { const v = b?.[k]; return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''; }, files: [] };
}
