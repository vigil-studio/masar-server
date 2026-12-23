import { createServer } from 'node:net';
import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { loadCtx, type Ctx } from '@/lib/auth';
import * as login from '@/app/api/v1/auth/login/route';
import * as me from '@/app/api/v1/me/route';
import * as vlist from '@/app/api/v1/vehicles/route';
import * as vone from '@/app/api/v1/vehicles/[id]/route';
import * as dash from '@/app/api/v1/dashboard/route';
import * as docs from '@/app/api/v1/documents/route';
import * as integ from '@/app/api/v1/integrations/route';
import * as approvals from '@/app/api/v1/approvals/route';
import * as decide from '@/app/api/v1/approvals/expenses/[id]/route';
import { clearCredentials, credentialViews, loadCredentials, publicHttps, saveCredentials } from '@/server/integrations/credentials';
import { adapterFor } from '@/server/integrations/registry';
import { integrationOverview, setIntegrationEnabled } from '@/server/integrations/runner';
import { parseBill, petroappAdapter } from '@/server/integrations/petroapp';
import { isPublicAddress, outboundFetch } from '@/server/integrations/outbound';
import { providerJson } from '@/server/integrations/http';
import { createExpense } from '@/server/expenses';
import { freshVehicle, no, ops, owner, spend, uid } from './kit';

const B = 'http://api.test/api/v1', ORIGIN = 'https://web.example.test';
const P = (id: string | number = '') => ({ params: Promise.resolve({ id: String(id) }) });
const req = (path: string, token?: string, body?: unknown, origin = ORIGIN) => new Request(B + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { origin, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
const cache: Record<string, string> = {};
const token = async (who: 'owner' | 'ops' | 'D-1012') => (cache[who] ??= (await (await login.POST(req('/auth/login', undefined, { phone: { owner: '0500000001', ops: '0500000002', 'D-1012': '0500000011' }[who], password: `Test-${who}-1234` }), P())).json()).token);

describe('الخادم مباشرة، بلا واجهة', () => {
  it.each<[string, string | undefined]>([['بلا رمز', undefined], ['رمز مزوّر', 'Fe26.2*1*fake'], ['رمز فارغ', '']])('%s: 401', async (_n, t) => { expect((await vlist.GET(req('/vehicles', t), P())).status).toBe(401); });
  it('رمز صحيح تغيّر حرف منه: 401', async () => { const t = await token('owner'), i = Math.floor(t.length / 2); expect((await me.GET(req('/me', t.slice(0, i) + (t[i] === 'a' ? 'b' : 'a') + t.slice(i + 1)), P())).status).toBe(401); });
  it('كلمة مرور خاطئة لا تعطي رمزًا', async () => { const r = await login.POST(req('/auth/login', undefined, { phone: '0500000002', password: 'Wrong-1234' }), P()); expect(r.status).toBeGreaterThanOrEqual(400); expect(await r.text()).not.toContain('Fe26'); });
  it('موقع غير مسموح لا يحصل على إذن القراءة', async () => { expect((await me.GET(req('/me', await token('owner'), undefined, 'https://evil.example'), P())).headers.get('access-control-allow-origin')).toBeNull(); });
  it.each<[string, (t: string) => Promise<Response>]>([['السيارات', (t) => vlist.GET(req('/vehicles', t), P())], ['الرئيسية', (t) => dash.GET(req('/dashboard', t), P())], ['الوثائق', (t) => docs.GET(req('/documents', t), P())], ['الربط', (t) => integ.GET(req('/integrations', t), P())], ['الاعتمادات', (t) => approvals.GET(req('/approvals', t), P())]])('المندوب لا يصل إلى: %s', async (_n, call) => { expect((await call(await token('D-1012'))).status).toBe(403); });
  it('التشغيل لا يعتمد مصروفًا عبر API، والمصروف يبقى معلقًا', async () => { const e = await createExpense(await ops(), await spend({ vehicleId: (await freshVehicle()).id, total: 100 })); expect((await decide.POST(req(`/approvals/expenses/${e.id}`, await token('ops'), { decision: 'approve' }), P(e.id))).status).toBe(403); expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).status).toBe('PENDING'); });
  it.each(['999999', '-1', 'abc', '1 OR 1=1'])('رقم سيارة غير صحيح «%s» لا يكسر الخادم', async (id) => { expect((await vone.GET(req('/vehicles/x', await token('owner')), P(id))).status).toBe(404); });
  it('لا رد يحمل كلمة مرور أو مفتاحًا', async () => { const t = await token('owner'); for (const r of [await me.GET(req('/me', t), P()), await vlist.GET(req('/vehicles', t), P()), await integ.GET(req('/integrations', t), P())]) expect(await r.text()).not.toMatch(/passwordHash|\$2b\$|sealed|apiKey/); });
});

/** شركة فعلية (ليست عرضًا) بمالك ومسؤول تشغيل */
async function real() {
  const c = await prisma.company.create({ data: { name: uid('شركة'), nameEn: 'real', isDemo: false } });
  const mk = async (kind: string, permissions: string[]): Promise<Ctx> => { const r = await prisma.role.create({ data: { companyId: c.id, nameAr: kind, nameEn: kind, kind, permissions: JSON.stringify(permissions) } }); const u = await prisma.user.create({ data: { companyId: c.id, roleId: r.id, name: kind, phone: uid('t'), passwordHash: 'x' } }); return (await loadCtx(u.id))!; };
  return { c, w: await mk('OWNER', []), o: await mk('STAFF', ['integrations.view', 'integrations.manage']) };
}
const petro = { baseUrl: 'https://api.provider.example', username: 'svc', password: 'S3cret-Value-1', statuses: '1, 2' };
const missing = async (w: Ctx) => (await integrationOverview(w)).providers.find((p) => p.provider === 'PETROAPP')!;

describe('مفاتيح API', () => {
  it('الحفظ يفعّل الجاهزية، ثم يمكن تشغيل المزامنة', async () => { const { w } = await real(); expect((await missing(w)).state).toBe('NOT_READY'); await no(setIntegrationEnabled(w, 'PETROAPP', true), 'NOT_CONNECTED'); await saveCredentials(w, 'PETROAPP', petro); expect((await missing(w)).state).toBe('STOPPED'); await setIntegrationEnabled(w, 'PETROAPP', true); expect((await missing(w)).state).toBe('NEVER'); });
  it('المفتاح مشفّر في القاعدة ولا يظهر في الصفحة ولا في سجل التدقيق', async () => { const { c, w } = await real(); await saveCredentials(w, 'PETROAPP', petro); const all = JSON.stringify([await prisma.providerCredential.findMany({ where: { companyId: c.id } }), await credentialViews(w), await prisma.auditLog.findMany({ where: { companyId: c.id } }), await integrationOverview(w)]); expect(all).not.toContain(petro.password); expect((await loadCredentials(c.id, 'PETROAPP'))!.values.password).toBe(petro.password); });
  it('غير المالك لا يرى المفاتيح ولا يغيّرها، ولو كان يدير الربط', async () => { const { w, o } = await real(); await saveCredentials(w, 'PETROAPP', petro); await no(credentialViews(o), 'FORBIDDEN'); await no(saveCredentials(o, 'PETROAPP', petro), 'FORBIDDEN'); await no(clearCredentials(o, 'PETROAPP'), 'FORBIDDEN'); });
  it('مغلق في نسخة العرض', async () => { const w = await owner(); await no(saveCredentials(w, 'PETROAPP', petro), 'DEMO'); expect((await credentialViews(w)).locked).toBe(true); });
  it('شركة لا تستخدم مفاتيح شركة أخرى، حتى لو نُقل السجل المشفّر', async () => { const a = await real(), b = await real(); await saveCredentials(a.w, 'PETROAPP', petro); expect((await missing(b.w)).state).toBe('NOT_READY'); const row = await prisma.providerCredential.findFirstOrThrow({ where: { companyId: a.c.id } }); await prisma.providerCredential.create({ data: { companyId: b.c.id, provider: 'PETROAPP', sealed: row.sealed, updatedById: 1 } }); expect(await loadCredentials(b.c.id, 'PETROAPP')).toBeNull(); expect((await credentialViews(b.w)).items.find((x) => x.provider === 'PETROAPP')!.unreadable).toBe(true); });
  it('ترك خانة السر فارغة يُبقي المحفوظ، وتغيير العنوان يطلبه من جديد', async () => { const { c, w } = await real(); await saveCredentials(w, 'PETROAPP', petro); await saveCredentials(w, 'PETROAPP', { ...petro, password: '', username: 'svc2' }); expect((await loadCredentials(c.id, 'PETROAPP'))!.values).toMatchObject({ username: 'svc2', password: petro.password }); await no(saveCredentials(w, 'PETROAPP', { ...petro, password: '', baseUrl: 'https://other.example' }), 'SECRET_AGAIN'); });
  it('المفتاح الجديد يُستخدم فورًا بلا إعادة تشغيل', async () => { const { c, w } = await real(); await saveCredentials(w, 'PETROAPP', petro); const a = await adapterFor(c.id, 'PETROAPP'); expect(await adapterFor(c.id, 'PETROAPP')).toBe(a); await new Promise((r) => setTimeout(r, 5)); await saveCredentials(w, 'PETROAPP', { ...petro, password: 'New-Value-2' }); expect(await adapterFor(c.id, 'PETROAPP')).not.toBe(a); });
  it('الإزالة توقف المزامنة وتعيد «غير مربوط»', async () => { const { w } = await real(); await saveCredentials(w, 'PETROAPP', petro); await setIntegrationEnabled(w, 'PETROAPP', true); await clearCredentials(w, 'PETROAPP'); expect(await missing(w)).toMatchObject({ state: 'NOT_READY', enabled: false }); });
  it('مفتاح إدريس أو AWTL يُحفظ، لكن الربط لا يدّعي أنه يعمل', async () => { const { w } = await real(); for (const p of ['WAIE', 'AWTL'] as const) { await saveCredentials(w, p, { apiKey: 'KEY-123' }); expect((await integrationOverview(w)).providers.find((x) => x.provider === p)!.state).toBe('NOT_READY'); await no(setIntegrationEnabled(w, p, true), 'NOT_CONNECTED'); } });
  it('حقول ناقصة أو مزوّد غير معروف', async () => { const { w } = await real(); await no(saveCredentials(w, 'WAIE', {}), 'REQUIRED'); await no(saveCredentials(w, 'PETROAPP', { ...petro, username: '' }), 'REQUIRED'); await no(saveCredentials(w, 'constructor', petro), 'NOT_FOUND'); });
  it.each(['http://api.provider.example', 'https://api.provider.example:6379', 'https://localhost', 'https://127.0.0.1', 'https://169.254.169.254/latest', 'https://[::1]', 'https://2130706433', 'https://db.internal', 'https://u:p@api.example', 'javascript:alert(1)'])('عنوان غير مسموح: %s', (u) => { expect(publicHttps(u)).toBeNull(); });
});

describe('رد مزوّد الوقود', () => {
  const bill = { bill_date: '2026-12-20 10:00:00', cost: '57.50', num_of_liters: '25', vehicle_id: '7', station_name: 'محطة', status: '1' };
  it('57.50 ريال و25 لترًا تُقرأ بلا تقريب خاطئ', () => { expect(parseBill(bill)).toMatchObject({ amount: 5750, quantityMl: 25000, externalVehicleId: '7' }); });
  it('الفاتورة نفسها تعطي البصمة نفسها، وتغيّر المبلغ يغيّرها', () => { expect(parseBill(bill)!.externalId).toBe(parseBill({ ...bill })!.externalId); expect(parseBill({ ...bill, cost: '58' })!.externalId).not.toBe(parseBill(bill)!.externalId); });
  it('فاتورة بلا تاريخ أو بمبلغ نصي لا تدخل', () => { expect(parseBill({ ...bill, bill_date: '' })).toBeNull(); expect(parseBill({ ...bill, cost: 'مجانًا' })).toBeNull(); });
  it('مفتاح مرفوض من المزوّد: خطأ واضح بلا كشف السر', async () => { const a = petroappAdapter({ ...petro, statuses: ['1'] }, (async () => new Response('{}', { status: 401 })) as typeof fetch, 0); const e = await a.fetchRange({ from: '2026-12-20', to: '2026-12-20', until: new Date(), vehicles: [] }).catch((x) => x); expect(e.code).toBe('AUTH'); expect(String(e)).not.toContain(petro.password); });
});

describe('الخادم لا يصل لشبكته الداخلية عبر عنوان المزوّد', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '2002:7f00:1::', '2001:db8::1', 'ليس عنوانًا'])('مرفوض: %s', (ip) => { expect(isPublicAddress(ip)).toBe(false); });
  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111'])('عام: %s', (ip) => { expect(isPublicAddress(ip)).toBe(true); });
  it.each<[string, { address: string; family: number }[][]]>([['اسم عام يشير لعنوان داخلي', [[{ address: '127.0.0.1', family: 4 }]]], ['عنوان عام معه داخلي', [[{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]]], ['IPv6 يخفي عنوانًا داخليًا', [[{ address: '::ffff:127.0.0.1', family: 6 }]]], ['بلا نتيجة', [[]]]])('%s: لا يُفتح أي اتصال', async (_n, [answer]) => {
    let hits = 0; const s = createServer((c) => { hits++; c.destroy(); }); await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); const port = (s.address() as { port: number }).port;
    const e = await providerJson(`https://api.provider.example:${port}/bills`, {}, outboundFetch((_h, cb) => cb(null, answer), true)).catch((x) => x) as { code: string }; s.close();
    expect(e.code).toBe('NOT_CONNECTED'); expect(hits).toBe(0);
  });
  it.each(['https://example.com:8443/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://169.254.169.254/latest', 'https://2130706433/x'])('رقم IP أو منفذ آخر من متغيرات البيئة: %s', async (u) => { expect((await providerJson(u).catch((x) => x) as { code: string }).code).toBe('NOT_CONNECTED'); });
  it('تحويل المزوّد إلى عنوان آخر لا يُتبع', async () => { let n = 0; const f = (async () => { n++; return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/' } }); }) as unknown as typeof fetch; expect((await providerJson('https://api.provider.example', {}, f).catch((x) => x) as { code: string }).code).toBe('BAD_RESPONSE'); expect(n).toBe(1); });
});
