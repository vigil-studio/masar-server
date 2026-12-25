import { describe, expect, it } from 'vitest';
import { boundedBytes, ReadTimeout } from '@/lib/bounded';
import { authedRoute, fields, issueToken } from '@/server/api/http';
import { prisma } from '@/lib/db';
import { freshDriver } from './helpers';

const P = { params: Promise.resolve({}) };
const form = (token: string) => {
  const body = '--b\r\nContent-Disposition: form-data; name="x"\r\n\r\n1\r\n--b--\r\n';
  return new Request('http://api.test/api/v1/x', { method: 'POST', body, headers: { authorization: `Bearer ${token}`, 'content-type': 'multipart/form-data; boundary=b', 'content-length': String(body.length) } });
};

describe('سقف الرفع المتزامن', () => {
  it('لكل مستخدم مكانان، والمكان محجوز حتى نهاية الحفظ لا نهاية القراءة، ثم يُفك', async () => {
    let open!: () => void; const gate = new Promise<void>((r) => (open = r)); let reading = 0;
    const POST = authedRoute(async (_c, { req }) => { await fields(req); reading++; await gate; return { ok: true }; }, { multipart: true });
    const token = async (u: { id: number; sessionVersion: number }) => issueToken(u.id, u.sessionVersion);
    const a = await token(await prisma.user.findUniqueOrThrow({ where: { phone: '0500000001' } })), person = async () => token(await prisma.user.update({ where: { id: (await freshDriver()).user.id }, data: { mustChangePassword: false } })), people = [await person(), await person(), await person()];
    const held = [POST(form(a), P), POST(form(a), P)];
    while (reading < 2) await new Promise((r) => setTimeout(r, 5));
    expect((await POST(form(a), P)).status).toBe(429); // الثالث للمستخدم نفسه، بعد أن اكتملت قراءة الأولين
    held.push(POST(form(people[0]), P), POST(form(people[1]), P)); // غيره ما زال يرفع
    while (reading < 4) await new Promise((r) => setTimeout(r, 5));
    expect((await POST(form(people[2]), P)).status).toBe(429); // السقف العام: انتظر دوره حتى انتهت المهلة
    held.push(POST(form(people[2]), P)); await new Promise((r) => setTimeout(r, 50)); expect(reading).toBe(4); // ينتظر ولم يُقرأ جسمه
    open();
    expect((await Promise.all(held)).map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await POST(form(a), P)).status).toBe(200);
  }, 20000);

  it('اتصال ساكن يُقطع، والبطيء المستمر يكمل', async () => {
    const stream = (gaps: number[]) => new ReadableStream<Uint8Array>({ async start(c) { for (const g of gaps) { await new Promise((r) => setTimeout(r, g)); try { c.enqueue(new Uint8Array(10)); } catch { return; } } try { c.close(); } catch { /* أُلغي */ } } });
    await expect(boundedBytes(stream([1, 400]), 1000, 100)).rejects.toBeInstanceOf(ReadTimeout);
    expect((await boundedBytes(stream([60, 60, 60, 60]), 1000, 200))?.length).toBe(40);
    expect(await boundedBytes(stream([1, 1, 1]), 25, 200)).toBeNull();
    // إرسال متقطع لا يصمت أبدًا لا يحجز المكان أكثر من المدة الكلية
    await expect(boundedBytes(stream(Array.from({ length: 20 }, () => 60)), 1000, 200, 300)).rejects.toBeInstanceOf(ReadTimeout);
  });
});
