import { describe, expect, it } from 'vitest';
import { boundedBytes, ReadTimeout } from '@/lib/bounded';
import { authedRoute, fields, issueToken } from '@/server/api/http';
import { MAX_BODY } from '@/lib/limits';
import { PAGE_BUDGET, pageBodyVerdict } from '@/lib/body-guard';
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

  it('أجسام الصفحات الكبيرة: بلا جلسة تُرفض قبل القراءة، ومعها سقف كلي', () => {
    const v = (o: { len?: number; cookie?: string; url?: string; method?: string; te?: string }, busy = 0) => pageBodyVerdict({ method: o.method ?? 'POST', url: o.url ?? '/login', headers: { 'content-length': String(o.len ?? 0), cookie: o.cookie, 'transfer-encoding': o.te } }, busy);
    const session = 'masar_lang=ar; masar_session=x', MB = 1024 * 1024;
    expect(v({ len: 500 })).toEqual({ hold: 0 }); expect(v({ len: 24 * MB })).toEqual({ refuse: 413 }); expect(v({ len: 24 * MB, cookie: 'not_masar_session=x' })).toEqual({ refuse: 413 });
    expect(v({ len: 24 * MB, cookie: session })).toEqual({ hold: 24 * MB }); expect(v({ len: MAX_BODY + 1, cookie: session })).toEqual({ refuse: 413 });
    expect(v({ len: 24 * MB, cookie: session }, PAGE_BUDGET - MB)).toEqual({ refuse: 503 }); expect(v({ te: 'chunked', cookie: session })).toEqual({ refuse: 411 });
    expect(v({ method: 'GET' })).toEqual({ hold: 0 }); expect(v({ url: '/api/v1/accidents', len: 24 * MB })).toEqual({ hold: 0 });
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
