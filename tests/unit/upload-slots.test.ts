import { describe, expect, it } from 'vitest';
import { boundedBytes, ReadTimeout } from '@/lib/bounded';
import { authedRoute, fields, issueToken } from '@/server/api/http';
import { MAX_BODY } from '@/lib/limits';
import { execFileSync } from 'node:child_process';
import { sealData } from 'iron-session';
import { hold, PAGE_BUDGET, sessionUid, sizeVerdict } from '@/lib/body-guard';
import { prisma } from '@/lib/db';
import { freshDriver } from './helpers';

const P = { params: Promise.resolve({}) };
const form = (token: string, declared?: number, signal?: AbortSignal) => {
  const body = '--b\r\nContent-Disposition: form-data; name="x"\r\n\r\n1\r\n--b--\r\n';
  return new Request('http://api.test/api/v1/x', { method: 'POST', body, signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=b', 'content-length': String(declared ?? body.length) } });
};

describe('سقف الرفع المتزامن', () => {
  it('لكل مستخدم مكانان، والمكان محجوز حتى نهاية الحفظ لا نهاية القراءة، ثم يُفك', async () => {
    let open!: () => void; const gate = new Promise<void>((r) => (open = r)); let reading = 0;
    const POST = authedRoute(async (_c, { req }) => { await fields(req); reading++; await gate; return { ok: true }; }, { multipart: true });
    const token = async (u: { id: number; sessionVersion: number }) => issueToken(u.id, u.sessionVersion);
    const a = await token(await prisma.user.findUniqueOrThrow({ where: { phone: '0500000001' } })), person = async () => token(await prisma.user.update({ where: { id: (await freshDriver()).user.id }, data: { mustChangePassword: false } })), people = [await person(), await person(), await person()];
    const held = [POST(form(a, MAX_BODY), P), POST(form(a, MAX_BODY), P)];
    while (reading < 2) await new Promise((r) => setTimeout(r, 5));
    expect((await POST(form(a), P)).status).toBe(429); // الثالث للمستخدم نفسه، بعد أن اكتملت قراءة الأولين
    held.push(POST(form(people[0], MAX_BODY), P), POST(form(people[1], MAX_BODY), P)); // غيره ما زال يرفع
    while (reading < 4) await new Promise((r) => setTimeout(r, 5));
    expect((await POST(form(people[2]), P)).status).toBe(429); // السقف العام: انتظر دوره حتى انتهت المهلة
    // من قطع الاتصال وهو ينتظر يخرج فورًا، ولا يُحسب عليه
    const gone = [new AbortController(), new AbortController()], lost = gone.map((c) => POST(form(people[2], undefined, c.signal), P)); await new Promise((r) => setTimeout(r, 50)); const t0 = Date.now(); gone.forEach((c) => c.abort());
    expect((await Promise.all(lost)).map((r) => r.status)).toEqual([429, 429]); expect(Date.now() - t0).toBeLessThan(2000);
    held.push(POST(form(people[2]), P)); await new Promise((r) => setTimeout(r, 50)); expect(reading).toBe(4); // ينتظر ولم يُقرأ جسمه
    open();
    expect((await Promise.all(held)).map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await POST(form(a), P)).status).toBe(200);
  }, 20000);

  it('صور صغيرة كثيرة على شبكة بطيئة لا تحجب غيرها', async () => {
    let open!: () => void; const gate = new Promise<void>((r) => (open = r)); let reading = 0;
    const POST = authedRoute(async () => { reading++; await gate; return { ok: true }; }, { multipart: true }), tokens: string[] = [];
    for (let i = 0; i < 8; i++) { const u = await prisma.user.update({ where: { id: (await freshDriver()).user.id }, data: { mustChangePassword: false } }); tokens.push(await issueToken(u.id, u.sessionVersion)); }
    const held = tokens.map((t) => POST(form(t, 8 * 1024 * 1024), P));
    for (let i = 0; i < 200 && reading < 8; i++) await new Promise((r) => setTimeout(r, 5));
    expect(reading).toBe(8); open(); expect((await Promise.all(held)).every((r) => r.status === 200)).toBe(true);
  }, 20000);

  it('أجسام الصفحات الكبيرة: الحجم والمسار أولًا، ثم ختم الجلسة، ثم سقف لكل مستخدم وللجميع', async () => {
    const MB = 1024 * 1024, v = (url: string, len: number, o: { method?: string; te?: string; raw?: number } = {}) => sizeVerdict({ method: o.method ?? 'POST', url, rawHeaders: Array(o.raw ?? 20).fill('a'), headers: { 'content-length': String(len), 'transfer-encoding': o.te } });
    expect([v('/login', 500), v('/login', 24 * MB), v('/login', MAX_BODY + 1), v('/login', 0, { te: 'chunked' }), v('/x', 0, { method: 'GET' })]).toEqual([0, 'session', 413, 411, 0]);
    expect([v('/api/v1/accidents', 24 * MB), v('/api/v1/documents?x=1', 24 * MB), v('/api/v1/nope', 24 * MB), v('/api/../login', 24 * MB), v('/api/v1/accidents/../../../login', 24 * MB), v('/API/v1/accidents', MAX_BODY + 1), v('/api/v1/auth/login', 900 * 1024)]).toEqual([0, 0, 413, 413, 413, 413, 0]);
    expect([v('/login', 0, { raw: 2002 }), v('/api/v1/accidents', 0, { raw: 400 })]).toEqual([431, 431]);
    const password = process.env.SESSION_SECRET!, seal = (d: object, p = password) => sealData(d, { password: p });
    const { user } = await freshDriver(), u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } }), good = { uid: u.id, sv: u.sessionVersion, k: 'web', sid: `guard-${u.id}` }, cookie = async (d: object, p?: string) => `masar_lang=ar; masar_session=${await seal(d, p)}`;
    expect(await sessionUid(await cookie(good))).toBe(u.id);
    for (const bad of [{ ...good, k: 'api' }, { ...good, sv: u.sessionVersion + 1 }, { ...good, sv: undefined }, { ...good, sid: undefined }, { ...good, uid: 99999999 }]) expect(await sessionUid(await cookie(bad))).toBeNull();
    expect(await sessionUid(await cookie(good, 'another-secret-another-secret-another-1'))).toBeNull();
    for (const c of [undefined, 'masar_session=x', 'masar_session=%E0%A4%A', `not_${(await cookie(good)).split('; ')[1]}`]) expect(await sessionUid(c)).toBeNull();
    await prisma.revokedSession.create({ data: { sid: good.sid, expiresAt: new Date(Date.now() + 3600_000) } }); expect(await sessionUid(await cookie(good))).toBeNull(); // خرج
    await prisma.user.update({ where: { id: u.id }, data: { active: false } }); expect(await sessionUid(await cookie({ ...good, sid: 'other' }))).toBeNull(); // أُوقف حسابه
    const one = hold(1, 24 * MB), two = hold(1, MB); expect([!!one, !!two, hold(1, MB)]).toEqual([true, true, null]);
    const three = hold(2, MAX_BODY), four = hold(3, MAX_BODY); expect([!!three, !!four]).toEqual([true, true]); expect(hold(4, MAX_BODY)).toBeNull();
    one!.release(); one!.release(); const five = hold(4, 24 * MB); expect(!!five).toBe(true); expect(hold(5, 2 * MB)).toBeNull(); // الفك مرتين لا يحسب مرتين
    for (const x of [two, three, four, five]) x!.release(); const all = hold(6, PAGE_BUDGET); expect(!!all).toBe(true); all!.release();
  });

  it('قبل اكتمال الإقلاع: الإرسال الكبير يُرفض والقراءة والنموذج الصغير يمران، ثم يستلم الحارس الكامل', () => {
    const code = `const http=await import('node:http');const s=http.createServer((q,r)=>{q.resume();r.end('ok')});await new Promise(r=>s.listen(0,'127.0.0.1',r));const u='http://127.0.0.1:'+s.address().port;const p=(n)=>fetch(u,{method:'POST',body:'a'.repeat(n)}).then(r=>r.status,()=>503);const out=[(await fetch(u)).status,await p(100),await p(9e5)];globalThis.__masarGuard=(q,r,next)=>q.method==='POST'?(r.writeHead(418).end(),true):next();out.push(await p(100),(await fetch(u)).status);console.log(JSON.stringify(out));process.exit(0)`;
    expect(JSON.parse(execFileSync(process.execPath, ['--import', './scripts/boot-guard.mjs', '--input-type=module', '-e', code], { encoding: 'utf8' }))).toEqual([200, 200, 503, 418, 200]);
  });

  it('اتصال ساكن يُقطع، والبطيء المستمر يكمل', async () => {
    const stream = (gaps: number[]) => new ReadableStream<Uint8Array>({ async start(c) { for (const g of gaps) { await new Promise((r) => setTimeout(r, g)); try { c.enqueue(new Uint8Array(10)); } catch { return; } } try { c.close(); } catch { /* أُلغي */ } } });
    await expect(boundedBytes(stream([1, 400]), 1000, 100)).rejects.toBeInstanceOf(ReadTimeout);
    expect((await boundedBytes(stream([60, 60, 60, 60]), 1000, 200))?.length).toBe(40);
    expect(await boundedBytes(stream([1, 1, 1]), 25, 200)).toBeNull();
    // إرسال متقطع لا يصمت أبدًا لا يحجز المكان أكثر من المدة الكلية
    await expect(boundedBytes(stream(Array.from({ length: 20 }, () => 60)), 1000, 200, 300)).rejects.toBeInstanceOf(ReadTimeout);
  });
});
