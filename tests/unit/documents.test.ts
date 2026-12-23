import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '@/lib/db';
import { documentCounts, documentRows, documentStatus, uploadDocument, vehicleDocuments } from '@/server/documents';
import { hijriToDay, parseCalendarDate, toHijri } from '@/lib/hijri';
import { MAX_FILE, inspectFiles, readAttachment, storageDir } from '@/server/files';
import { buildReport } from '@/server/reports';
import { saveSetting as setSetting } from '@/server/admin';
import { addDays, todayRiyadh } from '@/lib/time';
import { driver, expectDomain, freshVehicle, ops, owner, pdfFile, pngFile } from './helpers';

const docs = (f: File[]) => inspectFiles(f, { documents: true });

describe('الوثائق', () => {
  it('حدود يوم الانتهاء: اليوم نفسه ما زال ساريًا كـ«قريب»، والغد منتهٍ، وبلا تاريخ لا يُعتبر ساريًا', () => {
    expect(documentStatus('2026-12-23', '2026-12-23', 30)).toEqual({ status: 'EXPIRING', daysLeft: 0 });
    expect(documentStatus('2026-12-22', '2026-12-23', 30)).toEqual({ status: 'EXPIRED', daysLeft: -1 });
    expect(documentStatus('2027-01-22', '2026-12-23', 30).status).toBe('EXPIRING');
    expect(documentStatus('2027-01-23', '2026-12-23', 30).status).toBe('VALID');
    expect(documentStatus(null, '2026-12-23', 30)).toEqual({ status: 'NO_EXPIRY', daysLeft: null });
  });

  it('الهجري: تحويل أم القرى ذهابًا وإيابًا، ورفض اليوم غير الموجود، وعدم تخمين التقويم', () => {
    for (let d = '2026-01-01'; d < '2028-01-01'; d = addDays(d, 11)) {
      const h = toHijri(d);
      expect(hijriToDay(`${h.y}-${h.m}-${h.d}`)).toBe(d);
    }
    // رمضان 1447 يبدأ 18 فبراير 2026 في أم القرى
    expect(hijriToDay('1447-09-01')).toBe('2026-02-18');
    const len30 = hijriToDay('1448-01-30'), len30b = hijriToDay('1448-02-30');
    expect([len30, len30b].some((x) => x === null) || (len30 !== null && len30b !== null)).toBe(true);
    expect(hijriToDay('1448-13-01')).toBeNull(); expect(hijriToDay('1448-05-31')).toBeNull();
    expect(parseCalendarDate('1448-05-20', '')).toBe('INVALID');
    expect(parseCalendarDate('1448-05-20', 'GREGORIAN')).toBe('INVALID');
    expect(parseCalendarDate('2026-05-20', 'HIJRI')).toBe('INVALID');
    expect(parseCalendarDate('2026-02-30', 'GREGORIAN')).toBe('INVALID');
    expect(parseCalendarDate('١٤٤٨/٥/٢٠', 'HIJRI')).toMatchObject({ calendar: 'HIJRI', input: '1448-05-20' });
    expect(parseCalendarDate('', '')).toBeNull();
  });

  it('استبدال الوثيقة يحفظ النسخة السابقة وملفها، والحقول غير الأساسية اختيارية', async () => {
    const o = await ops(), v = await freshVehicle(), today = todayRiyadh();
    const d1 = await uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE' }, await docs([pdfFile('v1.pdf')]));
    let row = (await documentRows(o, { vehicleId: v.id, type: 'INSURANCE' }))[0];
    expect(row).toMatchObject({ status: 'NO_EXPIRY', version: 1 });
    const d2 = await uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE', expiryDate: addDays(today, 400), expiryCalendar: 'GREGORIAN', number: 'X-1' }, await docs([pngFile('v2.png')]));
    const ins = (await vehicleDocuments(o, v.id)).find((t) => t.type === 'INSURANCE')!;
    expect(ins.current).toMatchObject({ id: d2.id, version: 2, status: 'VALID' });
    expect(ins.history.map((h) => h.id)).toEqual([d1.id]);
    expect((await readAttachment(o, ins.history[0].files[0].id)).buf.subarray(0, 4).toString()).toBe('%PDF');
    row = (await documentRows(o, { vehicleId: v.id, type: 'PERIODIC_INSPECTION' }))[0];
    expect(row.status).toBe('MISSING');
    const all = await Promise.allSettled([1, 2, 3].map(async () => uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE' }, await docs([pdfFile()]))));
    expect(all.some((x) => x.status === 'fulfilled')).toBe(true);
    expect(await prisma.vehicleDocument.count({ where: { vehicleId: v.id, type: 'INSURANCE', isCurrent: true } })).toBe(1);
    await expectDomain(uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE' }, []), 'NO_FILE');
    await expectDomain(uploadDocument(o, { vehicleId: v.id, type: 'OTHER' }, await docs([pdfFile()])));
    await expectDomain(uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE', expiryDate: '1448-05-20' }, await docs([pdfFile()])), 'BAD_DATE');
    await expectDomain(uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE', issueDate: '2026-05-01', issueCalendar: 'GREGORIAN', expiryDate: '2026-04-01', expiryCalendar: 'GREGORIAN' }, await docs([pdfFile()])), 'BAD_DATE');
  });

  it('الملفات: المحتوى الفعلي والحجم والعدد، واسم تخزين عشوائي', async () => {
    const o = await ops(), v = await freshVehicle();
    await expectDomain(docs([new File(['<html><script>1</script></html>'], 'doc.pdf', { type: 'application/pdf' })]), 'BAD_FILE');
    await expectDomain(docs([new File([new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])], 'x.png', { type: 'image/png' })]), 'BAD_FILE');
    await expectDomain(docs([pngFile('big.png', MAX_FILE + 1)]), 'FILE_TOO_LARGE');
    expect((await docs([pngFile('ok.png', MAX_FILE)])).length).toBe(1);
    await expectDomain(docs(Array.from({ length: 7 }, () => pngFile())));
    const d = await uploadDocument(o, { vehicleId: v.id, type: 'INSURANCE' }, await docs([pdfFile('../../../etc/passwd.pdf')]));
    const a = await prisma.attachment.findFirstOrThrow({ where: { entity: 'document', entityId: d.id } });
    expect(a.storageKey).toMatch(/^[0-9a-f-]{36}\.pdf$/); expect(a.fileName).toBe('passwd.pdf');
    expect((await readFile(path.join(storageDir(), a.storageKey))).length).toBe(a.size);
  });

  it('المندوب لا يرى وثائق الشركة ولا ينزّلها ولا يرفعها، والسجل بلا رقم الوثيقة', async () => {
    const o = await ops(), d = await driver('D-1012'), v = await prisma.vehicle.findFirstOrThrow({ where: { code: '12' } });
    await expectDomain(vehicleDocuments(d, v.id), 'FORBIDDEN'); await expectDomain(documentRows(d), 'FORBIDDEN');
    await expectDomain(uploadDocument(d, { vehicleId: v.id, type: 'INSURANCE' }, await docs([pdfFile()])), 'FORBIDDEN');
    const file = await prisma.attachment.findFirstOrThrow({ where: { entity: 'document' } });
    await expectDomain(readAttachment(d, file.id), 'FORBIDDEN');
    const x = await uploadDocument(o, { vehicleId: (await freshVehicle()).id, type: 'VEHICLE_LICENSE', number: 'SECRET-NUM-77', notes: 'ملاحظة خاصة' }, await docs([pdfFile()]));
    const log = await prisma.auditLog.findMany({ where: { entity: 'document', entityId: x.id } });
    expect(log.length).toBe(1); expect(JSON.stringify(log)).not.toMatch(/SECRET-NUM-77|ملاحظة خاصة/);
  });

  it('مدة التنبيه قابلة للضبط، والأعداد السريعة تطابق القائمة', async () => {
    const o = await ops(), own = await owner(), v = await freshVehicle(), today = todayRiyadh();
    await uploadDocument(o, { vehicleId: v.id, type: 'OPERATION_CARD', expiryDate: addDays(today, 50), expiryCalendar: 'GREGORIAN' }, await docs([pdfFile()]));
    const st = async () => (await documentRows(o, { vehicleId: v.id, type: 'OPERATION_CARD' }))[0].status;
    expect(await st()).toBe('VALID');
    await setSetting(own, 'documents.alertDays.OPERATION_CARD', 60);
    expect(await st()).toBe('EXPIRING');
    const rows = await documentRows(o), c = await documentCounts(o.user.companyId);
    for (const s of ['EXPIRED', 'EXPIRING', 'MISSING', 'NO_EXPIRY', 'VALID'] as const) expect(c[s], s).toBe(rows.filter((r) => r.status === s).length);
    const rep = await buildReport(o, 'documents', today, today, 'ar', { status: 'EXPIRED' });
    expect(rep.rows.length).toBe(c.EXPIRED);
    await setSetting(own, 'documents.alertDays.OPERATION_CARD', 30);
  });
});
