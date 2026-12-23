import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import * as login from '@/app/api/v1/auth/login/route';
import * as accs from '@/app/api/v1/accidents/route';
import * as acc from '@/app/api/v1/accidents/[id]/route';
import * as accStatus from '@/app/api/v1/accidents/[id]/status/route';
import * as docs from '@/app/api/v1/documents/route';
import * as vdocs from '@/app/api/v1/vehicles/[id]/documents/route';
import * as files from '@/app/api/v1/files/[id]/route';
import * as vlist from '@/app/api/v1/vehicles/route';
import * as vone from '@/app/api/v1/vehicles/[id]/route';
import * as dash from '@/app/api/v1/dashboard/route';
import * as integ from '@/app/api/v1/integrations/route';
import { toRiyadhLocalInput } from '@/lib/time';
import { pdfFile, pngFile, vehicle } from './helpers';

const ORIGIN = 'https://web.example.test', B = 'http://api.test/api/v1';
const P = (id: string | number = '') => ({ params: Promise.resolve({ id: String(id) }) });
const get = (path: string, token?: string) => new Request(B + path, { headers: { origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
async function form(path: string, token: string, o: Record<string, string | File[]>, length?: number) {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) if (typeof v === 'string') f.set(k, v); else v.forEach((x) => f.append(k, x));
  const enc = new Response(f), body = await enc.arrayBuffer();
  return new Request(B + path, { method: 'POST', body, headers: { origin: ORIGIN, authorization: `Bearer ${token}`, 'content-type': enc.headers.get('content-type')!, 'content-length': String(length ?? body.byteLength) } });
}
const js = (path: string, token: string, b: unknown) => new Request(B + path, { method: 'POST', body: JSON.stringify(b), headers: { origin: ORIGIN, authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
const tokens: Record<string, string> = {};
async function token(who: 'owner' | 'ops' | 'D-1012' | 'D-1015') {
  const phone = { owner: '0500000001', ops: '0500000002', 'D-1012': '0500000011', 'D-1015': '0500000012' }[who];
  return (tokens[who] ??= ((await (await login.POST(new Request(B + '/auth/login', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ phone, password: `Test-${who}-1234` }) }), P())).json()) as { token: string }).token);
}
const when = () => toRiyadhLocalInput(new Date(Date.now() - 60 * 60_000));

describe('API: الحوادث والوثائق مباشرة على الخادم', () => {
  it('المندوب: يرسل حادث سيارته بملف، ولا يصل لحادث أو ملف غيره', async () => {
    const a = await token('D-1012'), b = await token('D-1015'), v15 = await vehicle('15');
    const r = await accs.POST(await form('/accidents', a, { occurredAt: when(), place: 'حي تجريبي', description: 'وصف من واجهة API', files: [pngFile()] }), P());
    expect(r.status).toBe(200);
    const { id } = await r.json(), mine = await (await acc.GET(get(`/accidents/${id}`, a), P(id))).json();
    expect(mine.vehicle.code).toBe('12'); expect(mine.files.length).toBe(1); expect(mine.cost).toBeNull(); expect(mine.expenses).toBeNull(); expect(mine.assignee).toBeNull();
    const f = await files.GET(get(`/files/${mine.files[0].id}`, a), P(mine.files[0].id));
    expect(f.status).toBe(200); expect(f.headers.get('content-type')).toBe('image/png'); expect(f.headers.get('cache-control')).toContain('no-store'); expect(f.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect((await acc.GET(get(`/accidents/${id}`, b), P(id))).status).toBe(404);
    expect((await files.GET(get(`/files/${mine.files[0].id}`, b), P(mine.files[0].id))).status).toBe(403);
    expect((await files.GET(get(`/files/${mine.files[0].id}`), P(mine.files[0].id))).status).toBe(401);
    expect((await accs.POST(await form('/accidents', a, { vehicleId: String(v15.id), occurredAt: when(), place: 'مكان', description: 'سيارة ليست له' }), P())).status).toBe(403);
    expect((await accStatus.POST(js(`/accidents/${id}/status`, a, { status: 'CLOSED', note: 'محاولة' }), P(id))).status).toBe(403);
    expect((await (await accs.GET(get('/accidents', b), P())).json()).total).toBe(0);
  });

  it('المندوب ممنوع من الوثائق والربط، والمسؤول ممنوع من إعدادات لا يملكها', async () => {
    const d = await token('D-1012'), v = await vehicle('12');
    for (const [h, path, id] of [[docs.GET, '/documents', ''], [vdocs.GET, `/vehicles/${v.id}/documents`, v.id], [integ.GET, '/integrations', '']] as const) expect((await h(get(path, d), P(id))).status, path).toBe(403);
    expect((await docs.POST(await form('/documents', d, { vehicleId: String(v.id), type: 'INSURANCE', files: [pdfFile()] }), P())).status).toBe(403);
    const file = await prisma.attachment.findFirstOrThrow({ where: { entity: 'document' } });
    expect((await files.GET(get(`/files/${file.id}`, d), P(file.id))).status).toBe(403);
    expect((await docs.GET(get('/documents'), P())).status).toBe(401);
  });

  it('المسؤول: قائمة وحالة وإغلاق بسبب، ورفع وثيقة ونسخة سابقة، ورفض الملفات غير الصالحة والكبيرة', async () => {
    const o = await token('ops'), v = await vehicle('23');
    const l = await (await accs.GET(get('/accidents?size=1', o), P())).json();
    expect(l.items.length).toBe(1); expect(l.pages).toBe(l.total); expect(l.items[0].cost).toBeTruthy();
    const n = await (await accs.POST(js('/accidents', o, { vehicleId: v.id, occurredAt: when(), place: 'مكان', description: 'بلا ملفات' }), P())).json();
    expect((await accStatus.POST(js(`/accidents/${n.id}/status`, o, { status: 'CLOSED' }), P(n.id))).status).toBe(400);
    expect((await (await accStatus.POST(js(`/accidents/${n.id}/status`, o, { status: 'CLOSED', note: 'تم الإغلاق' }), P(n.id))).json()).status).toBe('CLOSED');
    const up = async (x: Record<string, string | File[]>, len?: number) => docs.POST(await form('/documents', o, { vehicleId: String(v.id), type: 'PERIODIC_INSPECTION', ...x }, len), P());
    expect((await up({ files: [pdfFile()], expiryDate: '1449-01-10', expiryCalendar: 'HIJRI' })).status).toBe(200);
    expect((await (await up({ files: [pdfFile()] })).json()).version).toBe(2);
    expect((await up({ files: [new File(['MZ fake'], 'a.pdf')] })).status).toBe(400);
    expect((await up({})).status).toBe(400);
    expect((await up({ files: [pdfFile()] }, 60 * 1024 * 1024)).status).toBe(413);
    const noLen = await form('/documents', o, { vehicleId: String(v.id), type: 'INSURANCE', files: [pdfFile()] }); noLen.headers.delete('content-length');
    expect((await docs.POST(noLen, P())).status).toBe(413);
    const t = (await (await vdocs.GET(get(`/vehicles/${v.id}/documents`, o), P(v.id))).json()).types.find((x: { type: string }) => x.type === 'PERIODIC_INSPECTION');
    expect(t.current.status).toBe('NO_EXPIRY'); expect(t.history[0].expiryInput).toBe('1449-01-10'); expect(t.history[0].expiryDate).toMatch(/^2027-/);
    expect((await docs.GET(get('/documents?from=bad', o), P())).status).toBe(400);
    expect((await (await integ.GET(get('/integrations', o), P())).json()).providers.length).toBe(5);
  });

  it('مستخدم من شركة أخرى لا يصل لأي سجل', async () => {
    const c = await prisma.company.create({ data: { name: 'أخرى', nameEn: 'other', isDemo: false } });
    const role = await prisma.role.create({ data: { companyId: c.id, key: 'owner', nameAr: 'مالك', nameEn: 'Owner', kind: 'OWNER', permissions: '[]', system: true } });
    const src = await prisma.user.findUniqueOrThrow({ where: { phone: '0500000001' } });
    await prisma.user.create({ data: { companyId: c.id, roleId: role.id, name: 'x', phone: '0590000099', passwordHash: src.passwordHash, mustChangePassword: false } });
    const t = ((await (await login.POST(new Request(B + '/auth/login', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ phone: '0590000099', password: 'Test-owner-1234' }) }), P())).json()) as { token: string }).token;
    const v = await vehicle('12'), a = await prisma.accident.findFirstOrThrow({ where: { number: 1 } }), f = await prisma.attachment.findFirstOrThrow({ where: { entity: 'document' } });
    expect((await acc.GET(get(`/accidents/${a.id}`, t), P(a.id))).status).toBe(404);
    expect((await vdocs.GET(get(`/vehicles/${v.id}/documents`, t), P(v.id))).status).toBe(404);
    expect((await files.GET(get(`/files/${f.id}`, t), P(f.id))).status).toBe(404);
    expect((await (await docs.GET(get('/documents', t), P())).json()).total).toBe(0);
  });
});

describe('ملفات كل السيارات في طلب واحد', () => {
  it('تطابق ملف كل سيارة وحدها، وتُمنع عن المندوب، والأعداد صحيحة', async () => {
    const o = await token('owner'), q = '?from=2026-11-01&to=2026-11-30';
    const all = await (await vlist.GET(get('/vehicles' + q, o), P())).json();
    expect(all.items.length).toBe(await prisma.vehicle.count({ where: { archived: false, companyId: 1 } }));
    for (const v of all.items) {
      const { custodyHistory, issues, ...one } = await (await vone.GET(get(`/vehicles/${v.vehicle.id}${q}`, o), P(v.vehicle.id))).json();
      const { issues: mine, ...rest } = v;
      expect(rest).toEqual(one); expect(Array.isArray(custodyHistory)).toBe(true);
      expect(mine.slice(0, 6)).toEqual(issues);
    }
    expect((await vlist.GET(get('/vehicles', await token('D-1012')), P())).status).toBe(403);
    const d = await (await dash.GET(get('/dashboard', o), P())).json();
    expect(d.attention.accidents).toBe(await prisma.accident.count({ where: { companyId: 1, status: { not: 'CLOSED' } } }));
    const list = await (await docs.GET(get('/documents?status=EXPIRED', o), P())).json();
    expect(list.total).toBe(list.counts.EXPIRED); expect(d.attention.documents.expired).toBe(list.counts.EXPIRED);
  });
  it('سجل الحادث: المندوب لا يرى ملاحظات الإدارة ولا أسماءها', async () => {
    const a = await prisma.accident.findFirstOrThrow({ where: { driver: { driverCode: 'D-1012' } }, orderBy: { id: 'desc' } });
    const s = await (await acc.GET(get(`/accidents/${a.id}`, await token('ops')), P(a.id))).json();
    const d = await (await acc.GET(get(`/accidents/${a.id}`, await token('D-1012')), P(a.id))).json();
    expect(s.events.some((e: { by: string | null }) => e.by)).toBe(true);
    expect(d.events.length).toBeGreaterThan(0);
    expect(d.events.every((e: { by: string | null; note: string | null; kind: string }) => e.by === null && (e.note === null || e.kind === 'NOTE'))).toBe(true);
  });
});
