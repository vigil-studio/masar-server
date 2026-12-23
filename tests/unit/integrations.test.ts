import { describe, it, expect, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { activeFuelProviders, fleetPositions, integrationOverview, linkOf, mapVehicle, resolveConflict, runSync, setIntegrationEnabled } from '@/server/integrations/runner';
import { getAdapter } from '@/server/integrations/registry';
import { parseBill, petroappAdapter } from '@/server/integrations/petroapp';
import { providerJson } from '@/server/integrations/http';
import { ProviderError, type FuelAdapter, type FuelItem, type ProviderKey, type TrackingAdapter } from '@/server/integrations/types';
import { computeCosts } from '@/server/costs';
import { decideExpense } from '@/server/expenses';
import { dayOf } from '@/lib/time';
import { expectDomain, freshVehicle, inCustody, ops, owner } from './helpers';

const NOW = new Date();
const item = (o: Partial<FuelItem> & { externalId: string; externalVehicleId: string }): FuelItem => ({ at: new Date(NOW.getTime() - 5 * 3600_000), amount: 10000, quantityMl: 40000, station: 'محطة اختبار', documentRef: null, ...o });
const fuel = (provider: ProviderKey, items: () => FuelItem[] | Promise<FuelItem[]>): FuelAdapter => ({ provider, kind: 'FUEL', simulated: false, overlapDays: 3, firstImportDays: 1, windowDays: 40, syntheticIds: false, readiness: () => ({ ready: true, missing: [] }), fetchRange: async () => items() });
const sleep = async () => {};
async function ready(p: ProviderKey, a?: FuelAdapter | TrackingAdapter) { await setIntegrationEnabled(await owner(), p, true, a); const l = await linkOf((await owner()).user.companyId, p); await prisma.providerLink.update({ where: { id: l.id }, data: { nextRetryAt: null, failures: 0, lockedUntil: null } }); }
let n = 0;
const ext = () => `EXT-${Date.now()}-${++n}`;

describe('ربط الوقود', () => {
  it('بلا بيانات مزوّد: لا يظهر كأنه يعمل ولا يمكن تشغيله، والمحاكاة ممنوعة لشركة حقيقية', async () => {
    const own = await owner(), ov = await integrationOverview(own);
    for (const p of ['WAIE', 'PETROAPP', 'AWTL']) { const x = ov.providers.find((y) => y.provider === p)!; expect(x.state).toBe('NOT_READY'); expect(x.missing.length).toBeGreaterThan(0); }
    await expectDomain(setIntegrationEnabled(own, 'WAIE', true), 'NOT_CONNECTED');
    await expectDomain(runSync(own, 'AWTL', { sleep }), 'PAUSED');
    const c = await prisma.company.create({ data: { name: 'حقيقية', nameEn: 'real', isDemo: false } });
    expect(await activeFuelProviders(c.id)).toEqual([]);
    expect((await fleetPositions(c.id, [1], () => ({ lat: 1, lng: 1, at: NOW }))).source).toBeNull();
    await expectDomain(integrationOverview((await inCustody()).d.ctx), 'FORBIDDEN');
  });

  it('منع التكرار داخل المصدر، ولا يُحتسب الوقود قبل اعتماد المالك', async () => {
    const own = await owner(), o = await ops(), v = await freshVehicle(), e = ext();
    const items = [item({ externalId: `${e}-1`, externalVehicleId: e }), item({ externalId: `${e}-1`, externalVehicleId: e }), item({ externalId: `${e}-2`, externalVehicleId: e, at: new Date(NOW.getTime() - 9 * 3600_000), amount: 7700 })];
    const a = fuel('WAIE', () => items);
    await ready('WAIE', a);
    // غير مربوطة: تُحفظ العملية بلا مصروف حتى تُربط السيارة
    const r0 = await runSync(own, 'WAIE', { adapter: a, sleep });
    expect(r0).toMatchObject({ result: 'PARTIAL', added: 0, unmatched: 2, duplicates: 1 });
    expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(0);
    expect((await mapVehicle(own, 'WAIE', v.id, e)).attached).toBe(2);
    expect(await runSync(own, 'WAIE', { adapter: a, sleep })).toMatchObject({ added: 0, duplicates: 3 });
    const ex = await prisma.expense.findMany({ where: { vehicleId: v.id } });
    expect(ex.map((x) => x.status)).toEqual(['PENDING', 'PENDING']);
    const day = dayOf(items[0].at), cost = async () => (await computeCosts(own.user.companyId, dayOf(items[2].at), day, [v.id])).get(v.id)!;
    expect((await cost()).fuel).toBe(0);
    await expectDomain(decideExpense(o, ex[0].id, true), 'FORBIDDEN');
    await decideExpense(own, ex[0].id, true);
    expect((await cost()).fuel).toBe(ex[0].total);
    await expectDomain(mapVehicle(own, 'WAIE', (await freshVehicle()).id, e), 'CONFLICT');
    // المزوّد غيّر مبلغ عملية مسجلة: يُحفظ الفرق ولا يتغير المصروف
    items[0].amount = 99900;
    await runSync(own, 'WAIE', { adapter: a, sleep });
    const t = await prisma.fuelTransaction.findFirstOrThrow({ where: { externalId: `${e}-1` } });
    expect(t.amount).toBe(10000); expect(t.providerChange).toContain('99900');
  });

  it('تعارض بين مصدرين: يظهر للمراجعة، لا حذف تلقائي، ولا اعتماد قبل الحسم، والحسم للمالك', async () => {
    const own = await owner(), o = await ops(), v = await freshVehicle(), e = ext(), at = new Date(NOW.getTime() - 4 * 3600_000);
    const w = fuel('WAIE', () => [item({ externalId: `${e}-w`, externalVehicleId: e, at })]), p = fuel('PETROAPP', () => [item({ externalId: `${e}-p`, externalVehicleId: e, at: new Date(at.getTime() + 7 * 60_000), amount: 10050 }), item({ externalId: `${e}-p2`, externalVehicleId: e, at: new Date(at.getTime() + 7 * 60_000 - 3 * 3600_000), amount: 5000, quantityMl: 20000 })]);
    await ready('WAIE', w); await ready('PETROAPP', p);
    await mapVehicle(own, 'WAIE', v.id, e); await mapVehicle(own, 'PETROAPP', v.id, e);
    await runSync(own, 'WAIE', { adapter: w, sleep });
    expect((await runSync(own, 'PETROAPP', { adapter: p, sleep })).conflicts).toBe(1);
    const [a, b] = [await prisma.fuelTransaction.findFirstOrThrow({ where: { externalId: `${e}-w` } }), await prisma.fuelTransaction.findFirstOrThrow({ where: { externalId: `${e}-p` } })];
    expect([a.conflictState, b.conflictState]).toEqual(['OPEN', 'OPEN']);
    expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(3);
    await expectDomain(decideExpense(own, a.expenseId!, true));
    await expectDomain(resolveConflict(o, a.id, 'SAME', a.id), 'FORBIDDEN');
    await resolveConflict(own, a.id, 'SAME', a.id, 'نفس التعبئة');
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: b.expenseId! } })).status).toBe('REJECTED');
    await decideExpense(own, a.expenseId!, true);
    expect(await prisma.fuelTransaction.count({ where: { vehicleId: v.id } })).toBe(3);
    await expectDomain(resolveConflict(own, a.id, 'DIFFERENT'), 'CONFLICT');
  });

  it('تعطل المزوّد: إعادة محاولة بتباعد، احترام Retry-After، موعد المحاولة القادمة، ولا أسرار في السجل', async () => {
    const own = await owner(), waits: number[] = [], rec = async (ms: number) => { waits.push(ms); };
    let calls = 0;
    const down = fuel('WAIE', () => { calls++; throw new ProviderError('UNAVAILABLE'); });
    await ready('WAIE', down);
    const r = await runSync(own, 'WAIE', { adapter: down, sleep: rec });
    expect(r).toMatchObject({ result: 'FAILED', errorCode: 'UNAVAILABLE', attempts: 3 }); expect(calls).toBe(3);
    expect(waits.length).toBe(2); expect(waits[1]).toBeGreaterThan(waits[0]);
    await expectDomain(runSync(own, 'WAIE', { adapter: down, sleep: rec }), 'BACKOFF');
    let ok = 0;
    const flaky = fuel('WAIE', () => { if (!ok++) throw new ProviderError('RATE_LIMIT', 3000); return []; });
    await ready('WAIE', flaky); waits.length = 0;
    expect(await runSync(own, 'WAIE', { adapter: flaky, sleep: rec })).toMatchObject({ result: 'OK', attempts: 2 });
    expect(waits).toEqual([3000]);
    const limited = fuel('WAIE', () => { throw new ProviderError('RATE_LIMIT', 30 * 60_000); });
    expect((await runSync(own, 'WAIE', { adapter: limited, sleep: rec })).attempts).toBe(1);
    const l = await linkOf(own.user.companyId, 'WAIE');
    expect(l.nextRetryAt!.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const leak = fuel('WAIE', () => { throw new Error('token=TOP-SECRET'); });
    await ready('WAIE', leak); await runSync(own, 'WAIE', { adapter: leak, sleep });
    expect(JSON.stringify(log.mock.calls)).not.toContain('TOP-SECRET'); log.mockRestore();
    expect(JSON.stringify([await prisma.syncRun.findMany(), await prisma.providerLink.findMany(), await prisma.auditLog.findMany({ where: { entity: 'integration' } })])).not.toContain('TOP-SECRET');
    await ready('WAIE', leak); await setIntegrationEnabled(own, 'WAIE', false);
    await expectDomain(runSync(own, 'WAIE', { adapter: leak, sleep }), 'PAUSED');
  });

  it('مزامنتان معًا: واحدة تعمل والثانية تُرفض', async () => {
    const own = await owner(), e = ext(), v = await freshVehicle();
    const slow = fuel('PETROAPP', async () => { await new Promise((r) => setTimeout(r, 150)); return [item({ externalId: e, externalVehicleId: e })]; });
    await ready('PETROAPP', slow); await mapVehicle(own, 'PETROAPP', v.id, e);
    const r = await Promise.allSettled([runSync(own, 'PETROAPP', { adapter: slow, sleep }), runSync(own, 'PETROAPP', { adapter: slow, sleep })]);
    expect(r.filter((x) => x.status === 'fulfilled').length).toBe(1);
    expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(1);
  });

  it('المحاكاة: تكرار التشغيل لا يضيف شيئًا، والمصدر (ب) يُظهر تعارضًا واحدًا', async () => {
    const own = await owner(), until = new Date('2026-12-21T09:00:00Z');
    await runSync(own, 'DEMO', { now: until }); expect((await runSync(own, 'DEMO', { now: until })).added).toBe(0);
    const b = await runSync(own, 'DEMO2', { now: until }); expect(b.conflicts).toBeGreaterThanOrEqual(1);
    expect((await runSync(own, 'DEMO2', { now: until })).added).toBe(0);
  });
});

describe('محوّل بتروآب على ردود محاكاة بشكل التوثيق المنشور', () => {
  const cfg = { baseUrl: 'https://petro.example.test/webservice', username: 'u', password: 'p-secret', statuses: ['done'] };
  const bill = (o: object = {}) => ({ vehicle_id: 77, bill_date: '2026-12-20 10:15:00', cost: '115.50', num_of_liters: '49.57', station_name: 'S1', plate_letter: 'ABC', plate_snum: '1234', status: 'done', ...o });
  const res = (b: unknown, status = 200, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: h });
  it('دخول ثم صفحات، وفلترة الحالة، والقراءة فقط', async () => {
    const urls: string[] = [];
    const f = (async (u: string, i: RequestInit) => { urls.push(`${i.method} ${u}`); if (u.endsWith('/get_apiKey')) return res({ success: true, data: { api_key: 'k', expires_in: 1000 } }); const p = new URL(u).searchParams.get('page'); return res({ success: true, data: { data: p === '1' ? [bill(), bill({ status: 'canceled' })] : [bill({ bill_date: '2026-12-20 18:00:00' })], last_page: 2 } }); }) as unknown as typeof fetch;
    const out = await petroappAdapter(cfg, f, 0).fetchRange({ from: '2026-12-20', to: '2026-12-20', until: NOW, vehicles: [] });
    expect(out.length).toBe(2); expect(out[0]).toMatchObject({ externalVehicleId: '77', amount: 11550, quantityMl: 49570 });
    expect(out[0].at.toISOString()).toBe('2026-12-20T07:15:00.000Z');
    expect(urls.length).toBe(3); expect(urls.slice(1).every((u) => u.startsWith('GET ') && u.includes('/bills?'))).toBe(true);
    expect(parseBill(bill())!.externalId).toBe(parseBill(bill())!.externalId);
    expect(parseBill(bill())!.externalId).not.toBe(parseBill(bill({ cost: '116' }))!.externalId);
  });
  it('أخطاء مصنّفة بلا تفاصيل، وHTTPS إلزامي، ولا يعمل بلا إعداد كامل', async () => {
    const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return (e as ProviderError).code; } };
    const via = (r: Response | Error) => providerJson('https://x.test/a?key=1', {}, (async () => { if (r instanceof Error) throw r; return r; }) as unknown as typeof fetch);
    expect(await code(via(res({}, 401)))).toBe('AUTH'); expect(await code(via(res({}, 429, { 'retry-after': '7' })))).toBe('RATE_LIMIT');
    expect(await code(via(res({}, 503)))).toBe('UNAVAILABLE'); expect(await code(via(new Response('<html>')))).toBe('BAD_RESPONSE');
    expect(await code(via(Object.assign(new Error('x'), { name: 'TimeoutError' })))).toBe('TIMEOUT');
    expect(await code(via(new Response('"' + 'x'.repeat(5 * 1024 * 1024 + 1) + '"')))).toBe('BAD_RESPONSE');
    expect(await code(providerJson('http://x.test'))).toBe('NOT_CONNECTED');
    expect(petroappAdapter({ ...cfg, statuses: [] }).readiness().ready).toBe(false);
    expect(await code(petroappAdapter({ ...cfg, baseUrl: '' }).fetchRange({ from: '2026-12-20', to: '2026-12-20', until: NOW, vehicles: [] }))).toBe('NOT_CONNECTED');
    for (const p of ['WAIE', 'AWTL'] as const) expect(getAdapter(p).readiness().ready).toBe(false);
  });
});

describe('التتبّع', () => {
  it('فصل وقت الموقع عن وقت الاستلام، القديم «آخر موقع معروف»، والموقع لا يغيّر العهدة', async () => {
    const own = await owner(), cid = own.user.companyId, { v, custodyId } = await inCustody(), e = ext(), v2 = await freshVehicle(), e2 = ext();
    const fresh = new Date(NOW.getTime() - 60_000), old = new Date(NOW.getTime() - 3 * 3600_000);
    let items = [{ externalVehicleId: e, lat: 24.7, lng: 46.7, positionAt: fresh }, { externalVehicleId: e2, lat: 24.6, lng: 46.6, positionAt: old }, { externalVehicleId: e, lat: 999, lng: 0, positionAt: fresh }];
    let fail = false;
    const a: TrackingAdapter = { provider: 'AWTL', kind: 'TRACKING', simulated: false, readiness: () => ({ ready: true, missing: [] }), fetchPositions: async () => { if (fail) throw new ProviderError('UNAVAILABLE'); return items; } };
    await ready('AWTL', a); await mapVehicle(own, 'AWTL', v.id, e); await mapVehicle(own, 'AWTL', v2.id, e2);
    const before = await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } });
    expect(await runSync(own, 'AWTL', { adapter: a, sleep, now: NOW })).toMatchObject({ added: 2, invalid: 1 });
    const demo = () => { throw new Error('لا محاكاة مع بيانات حقيقية'); };
    const p = await fleetPositions(cid, [v.id, v2.id], demo, new Date());
    expect(p.source).toBe('AWTL'); expect(p.disconnected).toBe(false);
    const x = p.points.find((q) => q.vehicleId === v.id)!, y = p.points.find((q) => q.vehicleId === v2.id)!;
    expect(x.stale).toBe(false); expect(y.stale).toBe(true); expect(x.positionAt).toEqual(fresh); expect(x.receivedAt.getTime()).toBeGreaterThan(x.positionAt.getTime());
    // موقع أقدم لا يحل محل الأحدث
    items = [{ externalVehicleId: e, lat: 20, lng: 40, positionAt: old }]; await runSync(own, 'AWTL', { adapter: a, sleep, now: NOW });
    expect((await prisma.vehiclePosition.findFirstOrThrow({ where: { vehicleId: v.id } })).lat).toBe(24.7);
    fail = true; await runSync(own, 'AWTL', { adapter: a, sleep, now: NOW });
    expect((await fleetPositions(cid, [v.id], demo, new Date())).disconnected).toBe(true);
    expect(await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } })).toEqual(before);
    await prisma.vehiclePosition.deleteMany({ where: { vehicleId: { in: [v.id, v2.id] } } });
  });
});
