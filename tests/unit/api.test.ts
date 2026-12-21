import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import * as login from '@/app/api/v1/auth/login/route';
import * as me from '@/app/api/v1/me/route';
import * as dash from '@/app/api/v1/dashboard/route';
import * as veh from '@/app/api/v1/vehicles/[id]/route';
import * as appr from '@/app/api/v1/approvals/route';
import * as decide from '@/app/api/v1/approvals/expenses/[id]/route';
import * as drv from '@/app/api/v1/driver/home/route';

const ORIGIN = 'https://web.example.test';
const B = 'http://api.test/api/v1';
const noParams = { params: Promise.resolve({}) };
const p = (o: Record<string, string>) => ({ params: Promise.resolve(o) });
function req(path: string, init: RequestInit & { token?: string } = {}) {
  const h = new Headers(init.headers);
  h.set('origin', ORIGIN);
  if (init.token) h.set('authorization', `Bearer ${init.token}`);
  if (init.body) h.set('content-type', 'application/json');
  return new Request(B + path, { ...init, headers: h });
}
async function tokenFor(phone: string, password: string) {
  const r = await login.POST(req('/auth/login', { method: 'POST', body: JSON.stringify({ phone, password }) }), noParams);
  expect(r.status).toBe(200);
  return ((await r.json()) as { token: string }).token;
}

describe('API v1 (separate frontend)', () => {
  it('CORS: allowed origin is reflected; unknown origin gets no CORS headers and preflight 403', async () => {
    const ok = await login.OPTIONS(req('/auth/login', { method: 'OPTIONS' }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('access-control-allow-credentials')).toBeNull();
    const bad = await login.OPTIONS(new Request(B + '/auth/login', { method: 'OPTIONS', headers: { origin: 'https://evil.test' } }));
    expect(bad.status).toBe(403);
    const r = await me.GET(new Request(B + '/me', { headers: { origin: 'https://evil.test' } }), noParams);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects missing/forged tokens and non-JSON posts', async () => {
    expect((await me.GET(req('/me'), noParams)).status).toBe(401);
    expect((await me.GET(req('/me', { token: 'Fe26.2**forged' }), noParams)).status).toBe(401);
    const form = new Request(B + '/auth/login', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: 'phone=1' });
    expect((await login.POST(form, noParams)).status).toBe(415);
    const bad = await login.POST(req('/auth/login', { method: 'POST', body: JSON.stringify({ phone: '0500000003', password: 'nope-nope-1' }) }), noParams);
    expect(bad.status).toBe(400);
  });

  it('owner: dashboard, car 12 November = 3.00 SAR per order, approve via API', async () => {
    const t = await tokenFor('0500000001', 'Test-owner-1234');
    const m = await (await me.GET(req('/me', { token: t }), noParams)).json();
    expect(m.kind).toBe('OWNER');
    const d = await (await dash.GET(req('/dashboard?from=2026-11-01&to=2026-11-30', { token: t }), noParams)).json();
    const v12 = d.vehicles.find((v: { code: string }) => v.code === '12');
    expect(v12.cost.net).toBe(120000);
    expect(v12.cost.orders.matched).toBe(400);
    expect(v12.cost.perOrder).toBe(300);
    const vd = await (await veh.GET(req(`/vehicles/${v12.id}?from=2026-11-01&to=2026-11-30`, { token: t }), p({ id: String(v12.id) }))).json();
    expect(vd.cost.perOrder).toBe(300);
    expect(vd.contract?.number).toBeTruthy();
    expect(Array.isArray(vd.issues)).toBe(true);
    expect(vd.custodyHistory.length).toBeGreaterThan(0);
    const a = await (await appr.GET(req('/approvals', { token: t }), noParams)).json();
    const e = a.expenses.find((x: { overrun: boolean }) => !x.overrun);
    const r = await decide.POST(req(`/approvals/expenses/${e.id}`, { method: 'POST', token: t, body: JSON.stringify({ decision: 'approve' }) }), p({ id: String(e.id) }));
    expect(r.status).toBe(200);
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).status).toBe('APPROVED');
  });

  it('ops: no approvals, cannot approve even with a valid token', async () => {
    const t = await tokenFor('0500000002', 'Test-ops-1234');
    expect((await appr.GET(req('/approvals', { token: t }), noParams)).status).toBe(403);
    const pend = await prisma.expense.findFirstOrThrow({ where: { status: 'PENDING' } });
    const r = await decide.POST(req(`/approvals/expenses/${pend.id}`, { method: 'POST', token: t, body: JSON.stringify({ decision: 'approve' }) }), p({ id: String(pend.id) }));
    expect(r.status).toBe(403);
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: pend.id } })).status).toBe('PENDING');
  });

  it('driver: own home only, no dashboard/vehicles; must-change-password is enforced', async () => {
    const t = await tokenFor('0500000011', 'Test-D-1012-1234');
    const h = await (await drv.GET(req('/driver/home', { token: t }), noParams)).json();
    expect(h.custody.vehicle.code).toBe('12');
    expect((await dash.GET(req('/dashboard', { token: t }), noParams)).status).toBe(403);
    expect((await veh.GET(req('/vehicles/1', { token: t }), p({ id: '1' }))).status).toBe(403);
    const tm = await tokenFor('0500000016', 'Test-D-1023-1234');
    expect((await me.GET(req('/me', { token: tm }), noParams)).status).toBe(200);
    expect((await drv.GET(req('/driver/home', { token: tm }), noParams)).status).toBe(400);
  });
});
