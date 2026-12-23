import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { assignVehicle, confirmPickup, requestReturn, approveReturn } from '@/server/custody';
import { ops, freshVehicle, freshDriver, expectDomain } from './helpers';

const H = { odometer: 50000, fuel: 50, notes: '' };

describe('العهدة', () => {
  it('تعيين متزامن لنفس السيارة: ينجح واحد فقط', async () => {
    const o = await ops();
    const v = await freshVehicle();
    const [a, b] = [await freshDriver(), await freshDriver()];
    const r = await Promise.allSettled([assignVehicle(o, { vehicleId: v.id, driverId: a.user.id }), assignVehicle(o, { vehicleId: v.id, driverId: b.user.id })]);
    expect(r.filter((x) => x.status === 'fulfilled').length).toBe(1);
    expect(await prisma.custody.count({ where: { vehicleId: v.id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } } })).toBe(1);
  });
  it('تعيين متزامن لنفس المندوب على سيارتين: ينجح واحد فقط', async () => {
    const o = await ops();
    const [v1, v2] = [await freshVehicle(), await freshVehicle()];
    const d = await freshDriver();
    const r = await Promise.allSettled([assignVehicle(o, { vehicleId: v1.id, driverId: d.user.id }), assignVehicle(o, { vehicleId: v2.id, driverId: d.user.id })]);
    expect(r.filter((x) => x.status === 'fulfilled').length).toBe(1);
  });
  it('لا تُعيّن سيارة متوقفة أو قيد الإصلاح أو خارج الخدمة', async () => {
    const o = await ops();
    for (const s of ['STOPPED', 'IN_REPAIR', 'OUT_OF_SERVICE']) {
      const v = await freshVehicle(s);
      const d = await freshDriver();
      await expectDomain(assignVehicle(o, { vehicleId: v.id, driverId: d.user.id }));
    }
  });
  it('التعيين المعلّق يحجز السيارة، والعهدة تبقى حتى اعتماد التسليم', async () => {
    const o = await ops();
    const v = await freshVehicle();
    const [a, b] = [await freshDriver(), await freshDriver()];
    const c = await assignVehicle(o, { vehicleId: v.id, driverId: a.user.id });
    await expectDomain(assignVehicle(o, { vehicleId: v.id, driverId: b.user.id }));
    await confirmPickup(a.ctx, c.id, H);
    await requestReturn(a.ctx, c.id, { ...H, odometer: 50100 });
    expect((await prisma.custody.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('RETURN_REQUESTED');
    await expectDomain(assignVehicle(o, { vehicleId: v.id, driverId: b.user.id }));
    await approveReturn(o, c.id);
    expect((await prisma.custody.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('CLOSED');
    await assignVehicle(o, { vehicleId: v.id, driverId: b.user.id });
  });
  it('المندوب لا يطلب التسليم ولا يعتمده بدل المسؤول، ولا يؤكد عهدة غيره', async () => {
    const o = await ops();
    const v = await freshVehicle();
    const [a, b] = [await freshDriver(), await freshDriver()];
    const c = await assignVehicle(o, { vehicleId: v.id, driverId: a.user.id });
    await expectDomain(confirmPickup(b.ctx, c.id, H));
    await confirmPickup(a.ctx, c.id, H);
    await requestReturn(a.ctx, c.id, { ...H, odometer: 50010 });
    await expectDomain(approveReturn(a.ctx, c.id));
  });
  it('الاستلام بالنيابة يُسجّل كذلك في العهدة والسجل', async () => {
    const o = await ops();
    const v = await freshVehicle();
    const d = await freshDriver();
    const c = await assignVehicle(o, { vehicleId: v.id, driverId: d.user.id });
    const r = await confirmPickup(o, c.id, H);
    expect(r.pickupOnBehalf).toBe(true);
    expect(r.pickupById).toBe(o.user.id);
    const log = await prisma.auditLog.findFirst({ where: { entity: { in: ['Custody', 'custody'] }, entityId: c.id }, orderBy: { id: 'desc' } });
    expect(log).toBeTruthy();
  });
  it('لا تُغلق العهدة إلا بطلب، ولا يُعاد تعيين المندوب قبل الإغلاق', async () => {
    const o = await ops();
    const [v1, v2] = [await freshVehicle(), await freshVehicle()];
    const d = await freshDriver();
    const c = await assignVehicle(o, { vehicleId: v1.id, driverId: d.user.id });
    await confirmPickup(d.ctx, c.id, H);
    await expectDomain(approveReturn(o, c.id));
    await expectDomain(assignVehicle(o, { vehicleId: v2.id, driverId: d.user.id }));
  });
  it('ترفض قراءة عداد أقل من السابقة عند التسليم', async () => {
    const o = await ops();
    const v = await freshVehicle();
    const d = await freshDriver();
    const c = await assignVehicle(o, { vehicleId: v.id, driverId: d.user.id });
    await confirmPickup(d.ctx, c.id, H);
    await expectDomain(requestReturn(d.ctx, c.id, { ...H, odometer: 49000 }));
  });
});

describe('تزامن العهدة بحجم أكبر', () => {
  it('25 دورة استلام وطلب تسليم واعتماد معًا، مع ضغط مزدوج على كل خطوة', async () => {
    const o = await ops();
    const set: { v: Awaited<ReturnType<typeof freshVehicle>>; d: Awaited<ReturnType<typeof freshDriver>> }[] = [];
    for (let i = 0; i < 25; i++) set.push({ v: await freshVehicle(), d: await freshDriver() });
    const twice = async (fn: () => Promise<unknown>) => (await Promise.allSettled([fn(), fn()])).filter((r) => r.status === 'fulfilled').length;
    const cs = await Promise.all(set.map((s) => assignVehicle(o, { vehicleId: s.v.id, driverId: s.d.user.id })));
    expect(await Promise.all(cs.map((c, i) => twice(() => confirmPickup(set[i].d.ctx, c.id, H))))).toEqual(cs.map(() => 1));
    expect(await Promise.all(cs.map((c, i) => twice(() => requestReturn(set[i].d.ctx, c.id, { ...H, odometer: 50100 }))))).toEqual(cs.map(() => 1));
    expect(await Promise.all(cs.map((c) => twice(() => approveReturn(o, c.id))))).toEqual(cs.map(() => 1));
    expect(await prisma.custody.count({ where: { id: { in: cs.map((c) => c.id) }, status: 'CLOSED' } })).toBe(25);
  });
});
