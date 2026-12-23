import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { computeCosts } from '@/server/costs';
import { validateRows, previewImport, commitImport, parseCsv } from '@/server/orders';
import { matchDaily, loadSpans } from '@/server/matching';
import { safeText } from '@/server/exporters';
import { ops, vehicle, expectDomain } from './helpers';

const cid = async () => (await prisma.company.findFirstOrThrow()).id;
const cost = async (code: string, from: string, to: string) => { const v = await vehicle(code); return (await computeCosts(await cid(), from, to, [v.id])).get(v.id)!; };
const csv = (rows: string[][]) => Buffer.from(['row_type,order_id,order_datetime,date,driver_code,orders_count', ...rows.map((r) => r.join(','))].join('\n'));

describe('التحقق من ملف الطلبات', () => {
  it('يرفض الأخطاء مع رقم الصف والسبب', () => {
    const t = parseCsv('row_type,order_id,order_datetime,date,driver_code,orders_count\nsingle,A1,2026-09-01 10:00,,D-1012,1\nsingle,A1,2026-09-01 11:00,,D-1012,1\ndaily,,,2026-13-01,D-1012,5\ndaily,,,2026-09-02,X-9,5\nsingle,B1,2026-10-01 10:00,,D-1012,1\nweird,,,,D-1012,1\ndaily,,,2026-09-03,D-1012,-2');
    const { rows, errors } = validateRows(t, '2026-09-01', '2026-09-30', new Set(['D-1012']));
    expect(rows.length).toBe(1);
    expect(errors.map((e) => e.row).sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8]);
    for (const e of errors) { expect(e.ar.length).toBeGreaterThan(3); expect(e.en.length).toBeGreaterThan(3); }
  });
});

describe('الاستيراد ومنع التكرار', () => {
  it('نفس الملف لا يُستورد مرتين، ونفس الطلب من نفس المصدر يُرفض', async () => {
    const o = await ops();
    const f = csv([['single', 'DUP-1', '2026-09-05 10:00', '', 'D-1012', '1']]);
    const id = await previewImport(o, { sourceName: 'اختبار', periodStart: '2026-09-01', periodEnd: '2026-09-30', fileName: 'a.csv', buf: f });
    await commitImport(o, id, false);
    await expectDomain(previewImport(o, { sourceName: 'اختبار', periodStart: '2026-09-01', periodEnd: '2026-09-30', fileName: 'a.csv', buf: f }), 'DUPLICATE');
    const id2 = await previewImport(o, { sourceName: 'اختبار', periodStart: '2026-09-01', periodEnd: '2026-09-30', fileName: 'b.csv', buf: csv([['single', 'DUP-1', '2026-09-05 10:00', '', 'D-1012', '1'], ['single', 'NEW-1', '2026-09-06 10:00', '', 'D-1012', '1']]) });
    const b = await prisma.orderImport.findUniqueOrThrow({ where: { id: id2 } });
    expect(b.conflictRows).toBe(1);
    expect(b.validRows).toBe(1);
    await expectDomain(commitImport(o, id2, false));
    await commitImport(o, id2, true);
    expect(await prisma.orderRow.count({ where: { orderRef: 'DUP-1', committed: true } })).toBe(1);
  });
  it('السائق بلا صلاحية استيراد لا يستورد', async () => {
    const d = await prisma.user.findFirstOrThrow({ where: { driverCode: 'D-1012' } });
    const { loadCtx } = await import('@/lib/auth');
    const ctx = (await loadCtx(d.id))!;
    await expectDomain(previewImport(ctx, { sourceName: 'x', periodStart: '2026-09-01', periodEnd: '2026-09-30', fileName: 'x.csv', buf: csv([]) }), 'FORBIDDEN');
  });
});

describe('المطابقة واكتمال البيانات', () => {
  it('الإجمالي اليومي لا يُنسب إذا استخدم المندوب سيارتين في اليوم', async () => {
    const d = await prisma.user.findFirstOrThrow({ where: { driverCode: 'D-1023' } });
    const spans = await loadSpans(await cid());
    const r = matchDaily(spans.get(d.id), '2026-11-20');
    expect(r.vehicleId).toBeNull();
    expect(r.reason).toBe('MULTI_VEHICLE');
  });
  it('السيارة التي استُخدمت في يوم ملتبس تصبح «بيانات غير كافية»', async () => {
    const c = await cost('25', '2026-11-01', '2026-11-30');
    expect(c.orders.status).toBe('INCOMPLETE');
    expect(c.perOrder).toBeNull();
    expect(c.orders.reasons.length).toBeGreaterThan(0);
  });
  it('صفر طلبات مع تقرير مكتمل = «لا توجد طلبات»، وبلا قسمة على صفر', async () => {
    const c = await cost('19', '2026-11-01', '2026-11-30');
    expect(c.orders.status).toBe('NO_ORDERS');
    expect(c.orders.matched).toBe(0);
    expect(c.perOrder).toBeNull();
  });
  it('غياب التقرير ليس صفرًا', async () => {
    const c = await cost('12', '2026-06-01', '2026-06-30');
    expect(c.orders.status).toBe('NO_REPORT');
    expect(c.perOrder).toBeNull();
  });
  it('شهر انتهى ويغطيه التقرير جزئيًا = بيانات غير كافية', async () => {
    const v = await vehicle('12');
    const c = (await computeCosts(await cid(), '2026-12-01', '2026-12-31', [v.id], new Date('2027-01-05T09:00:00Z'))).get(v.id)!;
    expect(c.orders.status).toBe('INCOMPLETE');
    expect(c.perOrder).toBeNull();
  });
});

describe('حماية Excel', () => {
  it('يمنع حقن الصيغ', () => {
    for (const s of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=x']) expect(safeText(s).startsWith("'")).toBe(true);
    expect(safeText('سيارة 12')).toBe('سيارة 12');
  });
});

describe('xlsx safety', () => {
  it('rejects a zip whose entries expand beyond the cap, accepts the real template', async () => {
    const { assertSafeXlsx, buildTemplate } = await import('@/server/orders');
    const tpl = await buildTemplate('xlsx', true);
    expect(() => assertSafeXlsx(Buffer.from(tpl))).not.toThrow();
    const JSZip = (await import('jszip')).default;
    const z = new JSZip();
    z.file('a.xml', Buffer.alloc(50 * 1024 * 1024, 0x41));
    const bomb = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => assertSafeXlsx(bomb)).toThrow();
    expect(() => assertSafeXlsx(Buffer.from('not a zip at all'))).toThrow();
    // أحجام معلنة مزوّرة (صفر) لا تكفي لتجاوز الفحص: نعدّ ما يُفك فعليًا
    const lied = Buffer.from(bomb);
    for (let i = 0; i + 4 <= lied.length; i++) if (lied.readUInt32LE(i) === 0x02014b50) lied.writeUInt32LE(0, i + 24);
    expect(() => assertSafeXlsx(lied)).toThrow();
    // عدد سجلات معلن أقل من الفعلي (لإخفاء سجل عن الفحص) يُرفض
    const tplBuf = Buffer.from(tpl);
    const hidden = Buffer.from(tplBuf);
    const e = hidden.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    hidden.writeUInt16LE(hidden.readUInt16LE(e + 10) - 1, e + 10);
    hidden.writeUInt16LE(hidden.readUInt16LE(e + 8) - 1, e + 8);
    expect(() => assertSafeXlsx(hidden)).toThrow();
  });
});
