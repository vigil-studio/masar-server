import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, execSync } from 'node:child_process';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PrismaClient } from '@prisma/client';
import { prisma } from '@/lib/db';
import { loadCtx, verifyPassword, type Ctx } from '@/lib/auth';
import { createCompany } from '@/server/bootstrap';
import { readTable } from '@/server/orders';
import { commitSetup, countWaiting, discardSetup, getSetup, issuePasswords, MAX_SETUP_ROWS, previewSetup, setupTemplate } from '@/server/setup-import';
import { addDays, todayRiyadh } from '@/lib/time';
import { driver, expectDomain, freshDriver, freshVehicle, ops, owner } from './helpers';

const file = (rows: string[]) => Buffer.from(rows.join('\n'));
const V = 'code,plate,make,model,year,ownership,notes', D = 'driver_code,name,phone', C = 'vehicle_code,driver_code,start,end,start_odometer,end_odometer,notes';
const up = (ctx: Ctx, kind: string, rows: string[]) => previewSetup(ctx, { kind, fileName: 'x.csv', buf: file(rows) });
const batch = (id: number) => prisma.setupImport.findUniqueOrThrow({ where: { id } });

describe('شركة نظيفة', () => {
  const url = `file:${path.resolve('.tmp/test-runs', `clean-${Date.now()}.db`).replace(/\\/g, '/')}`, env = { ...process.env, DATABASE_URL: url };
  const db = new PrismaClient({ datasources: { db: { url } } });
  beforeAll(() => { execSync('npx prisma migrate deploy', { stdio: 'pipe', env }); });
  afterAll(() => db.$disconnect());
  const NEW = { name: 'شركة اختبار', nameEn: 'Test company', ownerName: 'مالك اختبار', ownerPhone: '0500000900' };
  it('ترفض المدخلات الناقصة، ثم تنشئ شركة ومالكًا فقط، ولا تعمل مرتين', async () => {
    await expectDomain(createCompany(db, { ...NEW, ownerPhone: '123' }));
    await expectDomain(createCompany(db, { ...NEW, name: ' ' }));
    expect(await db.company.count()).toBe(0);
    const r = await createCompany(db, NEW);
    expect(await db.company.findFirstOrThrow()).toMatchObject({ isDemo: false, name: NEW.name });
    const u = await db.user.findFirstOrThrow({ include: { role: true } });
    expect(u).toMatchObject({ phone: NEW.ownerPhone, mustChangePassword: true });
    expect(u.role.kind).toBe('OWNER');
    expect(await verifyPassword(r.password, u.passwordHash)).toBe(true);
    for (const n of [db.user.count(), db.vehicle.count(), db.expense.count(), db.custody.count(), db.orderImport.count()].slice(1)) expect(await n).toBe(0);
    expect(await db.issueStage.count()).toBe(7);
    expect(await db.role.count()).toBe(3);
    expect((await db.role.findFirstOrThrow({ where: { key: 'ops' } })).permissions).not.toContain('expenses.return');
    await expectDomain(createCompany(db, NEW), 'NOT_EMPTY');
    expect(await db.user.count()).toBe(1);
  });
  it('الأمر نفسه يرفض قاعدة غير فارغة', () => {
    let out = '';
    try { execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '--conditions=react-server', 'scripts/company-init.ts', '--name=اختبار', '--name-en=Test', '--owner=مالك', '--phone=0500000901'], { env, stdio: 'pipe' }); } catch (e) { out = String((e as { stderr: Buffer }).stderr); }
    expect(out).toContain('ليست فارغة');
  });
});

describe('استيراد بيانات البداية', () => {
  it('السيارات: معاينة لا تحفظ، ثم اعتماد، ثم إعادة الملف لا تكرر ولا تعدّل', async () => {
    const o = await ops(), before = await prisma.vehicle.count();
    const rows = [V, 'IM-1,IMP 1001,Toyota,Yaris,2024,rented,', 'IM-2,IMP 1002,Kia,Rio,٢٠٢٣,مملوكة,ملاحظة'];
    const id = await up(o, 'VEHICLES', rows);
    expect(await batch(id)).toMatchObject({ validRows: 2, errorRows: 0 });
    expect(await prisma.vehicle.count()).toBe(before);
    expect(await commitSetup(o, id, false)).toBe(2);
    expect(await prisma.vehicle.findFirstOrThrow({ where: { code: 'IM-2' } })).toMatchObject({ ownership: 'OWNED', year: 2023, opStatus: 'ACTIVE' });
    expect((await batch(id)).rows).toBe('[]');
    await expectDomain(commitSetup(o, id, false), 'CONFLICT');
    const again = await up(o, 'VEHICLES', [V, 'IM-1,IMP-1001,Other,Name,2020,rented,', rows[2]]);
    expect(await batch(again)).toMatchObject({ validRows: 0, existingRows: 2, errorRows: 0 });
    await expectDomain(commitSetup(o, again, false));
    expect((await prisma.vehicle.findFirstOrThrow({ where: { code: 'IM-1' } })).make).toBe('Toyota');
    expect(await prisma.vehicle.count()).toBe(before + 2);
  });
  it('السيارات: صفوف خاطئة ومتعارضة تُرفض بسببها، والصالح يحتاج تأكيدًا', async () => {
    const o = await ops();
    const id = await up(o, 'VEHICLES', [V, 'IX-1,IXP 1,A,B,2024,rented,', 'IX-2,IXP 2,A,B,1800,rented,', 'IX-3,IXP 3,A,B,2024,borrowed,', 'IX-4,IXP 4,A,B,2024,rented,', 'IX-4,IXP 5,A,B,2024,rented,', 'IX-1,IXP 1,A,B,2024,rented,', '12,IXP 9,A,B,2024,rented,']);
    const g = await getSetup(o, id);
    expect(g.b).toMatchObject({ totalRows: 7, validRows: 1, errorRows: 5, existingRows: 1 });
    expect(g.issues.filter((i) => i.type === 'error').map((i) => i.row)).toEqual([3, 4, 5, 6, 8]);
    await expectDomain(commitSetup(o, id, false));
    expect(await commitSetup(o, id, true)).toBe(1);
  });
  it('المناديب: حساب بلا دخول حتى تصدر كلمة مرور تظهر مرة واحدة', async () => {
    const ow = await owner();
    const id = await up(ow, 'DRIVERS', [D, 'IMD-1,مندوب أول,0561000001', 'IMD-2,مندوب ثان,966561000002', 'IMD-3,مندوب ثالث,0500000011', 'IMD-4,x,0561000004']);
    expect(await batch(id)).toMatchObject({ validRows: 2, errorRows: 2 });
    await commitSetup(ow, id, true);
    const u = await prisma.user.findFirstOrThrow({ where: { driverCode: 'IMD-1' } });
    expect(await verifyPassword('!', u.passwordHash)).toBe(false);
    expect(await countWaiting(ow)).toBe(2);
    const first = await issuePasswords(ow, 1);
    expect(first).toHaveLength(1);
    const second = await issuePasswords(ow);
    expect(second).toHaveLength(1);
    const a = await prisma.user.findUniqueOrThrow({ where: { phone: first[0].phone } });
    expect(a.mustChangePassword).toBe(true);
    expect(await verifyPassword(first[0].password, a.passwordHash)).toBe(true);
    await expectDomain(issuePasswords(ow));
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { action: 'user.issue_passwords' } }))).not.toContain(first[0].password);
    expect(await batch(await up(ow, 'DRIVERS', [D, 'IMD-1,مندوب أول,0561000001']))).toMatchObject({ validRows: 0, existingRows: 1 });
  });
  it('العهد: سابقة وقائمة، مع منع التداخل في الملف والقاعدة والعداد المتناقص', async () => {
    const o = await ops(), v = await freshVehicle(), w = await freshVehicle(), a = await freshDriver(), b = await freshDriver();
    const A = a.user.driverCode, B = b.user.driverCode, today = todayRiyadh();
    const rows = [C, `${v.code},${A},2026-09-01 08:00,2026-09-30 17:00,1000,3000,`, `${v.code},${B},2026-09-30 18:00,,3000,,قائمة`];
    const id = await up(o, 'CUSTODY', rows);
    expect(await batch(id)).toMatchObject({ validRows: 2, errorRows: 0 });
    await commitSetup(o, id, false);
    const cs = await prisma.custody.findMany({ where: { vehicleId: v.id }, orderBy: { startAt: 'asc' } });
    expect(cs.map((c) => c.status)).toEqual(['CLOSED', 'ACTIVE']);
    expect(cs[0].startAt!.toISOString()).toBe('2026-09-01T05:00:00.000Z');
    expect((await prisma.odometerReading.findMany({ where: { vehicleId: v.id }, orderBy: { at: 'asc' } })).map((r) => r.value)).toEqual([1000, 3000, 3000]);
    expect(await batch(await up(o, 'CUSTODY', rows))).toMatchObject({ validRows: 0, existingRows: 2, errorRows: 0 });
    const bad = await getSetup(o, await up(o, 'CUSTODY', [C,
      `${v.code},${A},2026-09-10,2026-09-12,,,`, // متداخلة مع مسجلة
      `${w.code},${B},2026-11-01,2026-11-05,,,`, // المندوب بعهدة قائمة
      `${w.code},${A},2026-10-01,2026-10-10,,,`, `${w.code},${A},2026-10-10 12:00,2026-10-12,,,`, // متداخلتان في الملف
      `${w.code},${A},${addDays(today, 1)},,,,`, `${w.code},${A},2026-08-10,2026-08-01,,,`, `NOPE,${A},2026-08-10,,,,`, `${w.code},NOPE,2026-08-10,,,,`,
      `${w.code},${A},2026-07-01,2026-07-05,500,400,`,
      `${v.code},${A},2026-08-01,2026-08-05,900,2000,`, // أعلى من قراءة لاحقة مسجلة
    ]));
    expect(g(bad)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const ok = await up(o, 'CUSTODY', [C, `${w.code},${A},2026-10-01,2026-10-10,,,`, `${w.code},${A},2026-10-11,2026-10-12,,,`]);
    expect(await batch(ok)).toMatchObject({ validRows: 2, errorRows: 0 });
    await discardSetup(o, ok);
    expect(await prisma.custody.count({ where: { vehicleId: w.id } })).toBe(0);
  });
  const g = (x: Awaited<ReturnType<typeof getSetup>>) => x.issues.filter((i) => i.type === 'error').map((i) => i.row);
  it('خلية تاريخ في Excel للنهاية تشمل يومها كاملًا، ورفض صف يعيد فحص جاره', async () => {
    const o = await ops(), v = await freshVehicle(), d = await freshDriver(), wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('custody');
    ws.addRow(C.split(',')); ws.addRow([v.code, d.user.driverCode, new Date('2026-05-10T00:00:00Z'), new Date('2026-05-10T00:00:00Z'), 100, 100, '']); ws.addRow([v.code, d.user.driverCode, new Date('2026-05-12T09:30:00Z'), new Date('2026-05-12T17:00:00Z'), '', '', '']);
    const id = await previewSetup(o, { kind: 'CUSTODY', fileName: 'c.xlsx', buf: Buffer.from(await wb.xlsx.writeBuffer()) });
    expect(await batch(id)).toMatchObject({ validRows: 2, errorRows: 0 });
    await commitSetup(o, id, false);
    const c = await prisma.custody.findMany({ where: { vehicleId: v.id }, orderBy: { startAt: 'asc' } });
    expect(c[0].endAt!.toISOString()).toBe('2026-05-10T21:00:00.000Z');
    expect(c[1].startAt!.toISOString()).toBe('2026-05-12T06:30:00.000Z');
    // 50 ثم 80 بعد قراءة مسجلة 100: كلاهما مرفوض، فلا تبقى دفعة لا تُعتمد
    const g2 = await getSetup(o, await up(o, 'CUSTODY', [C, `${v.code},${d.user.driverCode},2026-06-01,2026-06-02,50,,`, `${v.code},${d.user.driverCode},2026-06-05,2026-06-06,80,,`, `${v.code},${d.user.driverCode},2026-06-08,2026-06-09,120,,`]));
    expect(g(g2)).toEqual([2, 3]);
    expect(await commitSetup(o, g2.b.id, true)).toBe(1);
    // سلسلة متناقصة طويلة بين قراءات: تُحسم في مرور واحد، والمعاينة تُعتمد كما هي
    const w = await freshVehicle(), day = (k: number) => new Date(Date.UTC(2024, 0, 1 + k)).toISOString().slice(0, 10);
    const many = Array.from({ length: 600 }, (_, k) => `${w.code},${d.user.driverCode},${day(k)} 08:00,${day(k)} 09:00,${k < 300 ? 1000 + k : 1299 - (k - 300)},,`);
    const g3 = await getSetup(o, await up(o, 'CUSTODY', [C, ...many])), left = g3.rows.map((x) => Number(x.v[4]));
    expect(left.every((x, k) => !k || x >= left[k - 1])).toBe(true);
    expect(await commitSetup(o, g3.b.id, true)).toBe(g3.b.validRows);
  });
  it('سيارة خارج الخدمة أو مندوب معطّل: تُقبل العهدة السابقة لا القائمة', async () => {
    const o = await ops(), v = await freshVehicle('OUT_OF_SERVICE'), d = await freshDriver();
    expect(await batch(await up(o, 'CUSTODY', [C, `${v.code},${d.user.driverCode},2026-06-01,2026-06-05,,,`]))).toMatchObject({ validRows: 1 });
    expect(await batch(await up(o, 'CUSTODY', [C, `${v.code},${d.user.driverCode},2026-06-01,,,,`]))).toMatchObject({ validRows: 0, errorRows: 1 });
  });
  it('تغيّر البيانات بعد المعاينة يوقف الاعتماد كاملًا، والطلبان المتزامنان يضيفان مرة واحدة', async () => {
    const o = await ops();
    const id = await up(o, 'VEHICLES', [V, 'IR-1,IRP 1,A,B,2024,rented,', 'IR-2,IRP 2,A,B,2024,rented,']);
    await prisma.vehicle.create({ data: { companyId: o.user.companyId, code: 'IR-2', plate: 'IRP X', make: 'A', model: 'B', year: 2024, ownership: 'RENTED' } });
    await expectDomain(commitSetup(o, id, false), 'CONFLICT');
    expect(await prisma.vehicle.count({ where: { code: 'IR-1' } })).toBe(0);
    expect((await batch(id)).status).toBe('PREVIEW');
    const id2 = await up(o, 'VEHICLES', [V, 'IR-3,IRP 3,A,B,2024,rented,']);
    const r = await Promise.allSettled([commitSetup(o, id2, false), commitSetup(o, id2, false)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.vehicle.count({ where: { code: 'IR-3' } })).toBe(1);
  });
  it('الصلاحيات من الخادم: المندوب ومن لا يملك صلاحية النوع يُرفض، والشركة الأخرى لا ترى الدفعة', async () => {
    const o = await ops(), dr = await driver('D-1012');
    await expectDomain(up(dr, 'VEHICLES', [V, 'P-1,P 1,A,B,2024,rented,']), 'FORBIDDEN');
    const id = await up(o, 'VEHICLES', [V, 'P-1,P 1,A,B,2024,rented,']);
    const none: Ctx = { ...o, perms: new Set([...o.perms].filter((p) => p !== 'vehicles.manage' && p !== 'users.manage')) };
    await expectDomain(commitSetup(none, id, false), 'FORBIDDEN');
    await expectDomain(up(none, 'DRIVERS', [D, 'Q-1,اسم,0561000077']), 'FORBIDDEN');
    await expectDomain(issuePasswords(none), 'FORBIDDEN');
    await expectDomain(getSetup({ ...o, user: { ...o.user, companyId: 9999 } }, id));
    await expectDomain(up(o, 'OTHER', [V]));
    expect((await loadCtx(o.user.id))!.perms.has('vehicles.manage')).toBe(true);
  });
  it('الملفات: عناوين خاطئة تُرفض، والصيغة لا تُنفّذ، والقالب يُقرأ كما هو', async () => {
    const o = await ops();
    await expectDomain(up(o, 'VEHICLES', ['a,b,c', '1,2,3']));
    const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('vehicles');
    ws.addRow(V.split(',')); ws.addRow(['F-1', { formula: '"FX "&7', result: 'FX 7' }, 'A', 'B', 2024, 'rented', '']); ws.addRow(['F-2', { formula: 'NOW()' }, 'A', 'B', 2024, 'rented', '']);
    const f = await getSetup(o, await previewSetup(o, { kind: 'VEHICLES', fileName: 'x.xlsx', buf: Buffer.from(await wb.xlsx.writeBuffer()) }));
    expect(f.rows.map((r) => r.v[1])).toEqual(['FX 7']); // القيمة المحفوظة فقط
    expect(g(f)).toEqual([3]); // صيغة بلا قيمة = لوحة ناقصة
    // الحد يوقف القراءة نفسها، والملف المضغوط بشدة يُرفض قبل فتحه
    await expectDomain(up(o, 'VEHICLES', [V, ...Array.from({ length: MAX_SETUP_ROWS + 1 }, (_, k) => `L-${k},LP ${k},A,B,2024,rented,`)]), 'TOO_MANY_ROWS');
    const zip = new (await import('jszip')).default(); zip.file('a.xml', Buffer.alloc(20 * 1024 * 1024, 0x41));
    await expectDomain(previewSetup(o, { kind: 'VEHICLES', fileName: 'z.xlsx', buf: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) }));
    // ملفات صغيرة تطلب مدى ضخمًا: عمود أو دمج يُتجاهل، ورقم صف خيالي أو اسم معرّف ضخم يُرفض
    const JSZip = (await import('jszip')).default, base = await setupTemplate('VEHICLES', 'xlsx', true);
    const craft = async (file: string, edit: (x: string) => string) => { const z = await JSZip.loadAsync(base), x = await z.file(file)!.async('string'), y = edit(x); expect(y).not.toBe(x); z.file(file, y); return z.generateAsync({ type: 'nodebuffer' }); };
    const S1 = 'xl/worksheets/sheet1.xml', WB = 'xl/workbook.xml', load = (buf: Buffer) => readTable(buf, 'x.xlsx', { sheet: 'vehicles', cols: 7, timeCols: [] });
    expect(await load(await craft(S1, (x) => x.replace(/<cols>.*?<\/cols>/s, '<cols><col min="1" max="999999999" width="9"/></cols>').replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A9:XFD1048576"/></mergeCells>')))).toHaveLength(3);
    await expectDomain(load(await craft(S1, (x) => x.replace('<row r="2"', '<row r="3999999999"'))));
    await expectDomain(load(await craft(S1, (x) => x.replace('<row r="2"', '<row x=">" r="&#51;999999999"'))));
    expect(await load(await craft(WB, (x) => x.replace('</sheets>', '</sheets><definedNames><definedName name="a">vehicles!$A$1:$XFD$1048576</definedName></definedNames>')))).toHaveLength(3);
    for (const f of ['csv', 'xlsx'] as const) {
      const id = await previewSetup(await owner(), { kind: 'DRIVERS', fileName: `t.${f}`, buf: await setupTemplate('DRIVERS', f, true) });
      expect(await batch(id)).toMatchObject({ validRows: 2, errorRows: 0 });
    }
  });
});
