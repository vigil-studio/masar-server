/**
 * اختبارات فحص الاستيراد (ديسمبر 2026): كل اختبار يثبت خللًا وُجد وأُصلح في استيراد الطلبات وبيانات البداية، حتى لا يعود.
 */
import { describe, it, expect, vi } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { prisma } from '@/lib/db';
import { assertSafeXlsx, buildTemplate, cleanSource, commitImport, discardImport, orderKey, orderSources, otherSourceRows, otherSourceText, parseCsv, previewImport, readTable, replaceableRows, sourceKey, TEMPLATE_COLUMNS, type CommitOptions } from '@/server/orders';
import { commitSetup, previewSetup } from '@/server/setup-import';
import { loadCtx } from '@/lib/auth';
import { HEAD, at, cid, cost, csv, freshDriver, no, ops, owner, pair, uid } from './kit';

const F = '2025-03-01', E = '2025-03-31', D = '2025-03-10', D2 = '2025-03-11';
const open = () => pair(at(F, 0), at('2025-04-01', 0));
const batch = (id: number) => prisma.orderImport.findUniqueOrThrow({ where: { id } });
const notes = async (id: number) => JSON.parse((await batch(id)).errors) as { errors: { row: number; ar: string; en: string }[]; conflicts: { row: number; ar: string }[]; otherSource?: { row: number }[]; replaced?: unknown[] };
const preview = async (sourceName: string, rows: string[], o: object = {}) => previewImport(await ops(), { sourceName, periodStart: F, periodEnd: E, fileName: 'x.csv', buf: csv(...rows), ...o });
const commit = async (id: number, accept = false, o: CommitOptions = {}) => commitImport(await ops(), id, accept, o);
const add = async (sourceName: string, rows: string[], accept = false, o: CommitOptions = {}) => { const id = await preview(sourceName, rows); await commit(id, accept, o); return id; };
const orders = async (v: { id: number }) => (await cost(v.id, F, E)).orders;
const rowsOf = (importId: number) => prisma.orderRow.count({ where: { importId } });

const SHEET = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
/** قالب حقيقي نستبدل ورقته الأولى بمحتوى نصنعه */
async function withSheet(body: string) {
  const z = await JSZip.loadAsync(await buildTemplate('xlsx', false));
  z.file('xl/worksheets/sheet1.xml', SHEET(body));
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
/** هل وصل الملف إلى مكتبة Excel أصلًا؟ */
async function loadsOf(fn: () => Promise<unknown>) {
  const spy = vi.spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx) as { load: (...a: unknown[]) => Promise<unknown> }, 'load');
  try { await fn(); return spy.mock.calls.length; } finally { spy.mockRestore(); }
}

describe('ملف Excel: ما يُفحص هو ما يُقرأ', () => {
  /** يخفي الدليل المركزي الحقيقي خلف ZIP64: سجل النهاية العادي يعلن دليلًا فارغًا، ورقم القرص 0xFFFF يجعل المكتبة تقرأ الدليل الآخر */
  function hideBehindZip64(zip: Buffer) {
    const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])), body = zip.subarray(0, eocd), entries = zip.readUInt16LE(eocd + 10), size = zip.readUInt32LE(eocd + 12), start = zip.readUInt32LE(eocd + 16);
    const rec = Buffer.alloc(56), loc = Buffer.alloc(20), end = Buffer.alloc(22);
    rec.writeUInt32LE(0x06064b50, 0); rec.writeUInt32LE(44, 4); rec.writeUInt16LE(45, 12); rec.writeUInt16LE(45, 14); rec.writeUInt32LE(entries, 24); rec.writeUInt32LE(entries, 32); rec.writeUInt32LE(size, 40); rec.writeUInt32LE(start, 48);
    loc.writeUInt32LE(0x07064b50, 0); loc.writeUInt32LE(eocd, 8); loc.writeUInt32LE(1, 16);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xffff, 4); end.writeUInt32LE(eocd + 76, 16);
    return Buffer.concat([body, rec, loc, end]);
  }
  it('دليل مخفي خلف ZIP64 يُرفض قبل أن يصل إلى المكتبة', async () => {
    const z = new JSZip(); z.file('xl/worksheets/sheet1.xml', Buffer.alloc(30 * 1024 * 1024, 0x20));
    const evil = hideBehindZip64(await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    // الهجوم حقيقي: مكتبة ZIP نفسها ترى الملف المخفي
    expect(Object.keys((await JSZip.loadAsync(evil)).files)).toContain('xl/worksheets/sheet1.xml');
    await no(() => assertSafeXlsx(evil), 'BAD_FILE');
    expect(await loadsOf(() => no(readTable(evil, 'x.xlsx'), 'BAD_FILE'))).toBe(0);
    await no(preview(uid('م'), [], { fileName: 'x.xlsx', buf: evil }), 'BAD_FILE');
    await no(previewSetup(await ops(), { kind: 'DRIVERS', fileName: 'x.xlsx', buf: evil }), 'BAD_FILE');
  });
  it('رقم قرص غير الصفر، أو بيانات بعد النهاية، أو أرشيف فارغ، أو اسم مكرر: مرفوض', async () => {
    const ok = await buildTemplate('xlsx', true), e = ok.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    const edit = (fn: (b: Buffer) => void) => { const b = Buffer.from(ok); fn(b); return b; };
    expect(() => assertSafeXlsx(ok)).not.toThrow();
    for (const bad of [edit((b) => b.writeUInt16LE(0xffff, e + 4)), edit((b) => b.writeUInt16LE(1, e + 6)), Buffer.concat([ok, Buffer.from('tail')]), Buffer.concat([ok.subarray(e, e + 4), Buffer.alloc(18)])]) await no(() => assertSafeXlsx(bad), 'BAD_FILE');
    const z = new JSZip(); z.file('aa.xml', 'one'); z.file('ab.xml', 'two');
    const twin = await z.generateAsync({ type: 'nodebuffer' }); for (let i = twin.indexOf('ab.xml'); i >= 0; i = twin.indexOf('ab.xml')) twin.write('aa.xml', i);
    await no(() => assertSafeXlsx(twin), 'BAD_FILE');
  });
  it('الملف السليم يُقرأ كما هو، ومعه ملف أسماؤه عربية', async () => {
    const t = await readTable(await buildTemplate('xlsx', true), 'x.xlsx');
    expect([...t]).toEqual([[...TEMPLATE_COLUMNS], ['single', 'ORD-50001', '2026-12-01 13:05', '', 'D-1012', '1'], ['single', 'ORD-50002', '2026-12-01 13:40', '', 'D-1012', '1'], ['daily', '', '', '2026-12-01', 'D-1015', '14']]);
    const z = await JSZip.loadAsync(await buildTemplate('xlsx', true)); z.file('ملاحظات.txt', 'نص');
    expect(await readTable(await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), 'x.xlsx')).toHaveLength(4);
  });
  it('صفوف أو خلايا فوق الحد تُرفض قبل بنائها في الذاكرة', async () => {
    const rows = await withSheet(Array.from({ length: 45_000 }, (_, k) => `<row r="${k + 1}"><c r="A${k + 1}"><v>1</v></c></row>`).join(''));
    expect(await loadsOf(() => no(readTable(rows, 'x.xlsx'), 'TOO_MANY_ROWS'))).toBe(0);
    const cells = await withSheet(`<row r="1">${'<c><v>1</v></c>'.repeat(250_000)}</row>`);
    expect(await loadsOf(() => no(readTable(cells, 'x.xlsx'), 'TOO_MANY_CELLS'))).toBe(0);
    const heavy = await withSheet(' '.repeat(30 * 1024 * 1024));
    expect(await loadsOf(() => no(readTable(heavy, 'x.xlsx'), 'FILE_TOO_LARGE'))).toBe(0);
  });
  it('خلية في آخر عمود من كل صف لا تحجز الخادم', async () => {
    const far = await withSheet(Array.from({ length: 20_000 }, (_, k) => `<row r="${k + 1}"><c r="A${k + 1}"><v>${k}</v></c><c r="XFD${k + 1}"><v>1</v></c></row><row r="${k + 30_001}"><c r="XFD${k + 30_001}"><v>1</v></c></row>`).join(''));
    const spy = vi.spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().addWorksheet('x')) as { eachRow: () => void }, 'eachRow'), t = performance.now();
    try { const r = await readTable(far, 'x.xlsx'); expect(r).toHaveLength(20_000); expect(r.lines!.at(-1)).toBe(20_000); expect(spy).not.toHaveBeenCalled(); } finally { spy.mockRestore(); }
    expect(performance.now() - t).toBeLessThan(10_000); // كانت أكثر من ذلك بكثير، والحد واسع لأن جهاز الاختبار مشترك
  });
  it('سقف الفك لا يرفض ملفًا شرعيًا بأقصى عدد صفوف', async () => {
    const line = (k: number) => `<row r="${k}" spans="1:6" ht="15.75" customHeight="1">${['A', 'B', 'C', 'D', 'E', 'F'].map((c) => `<c r="${c}${k}" s="12" t="inlineStr"><is><t>2026-12-01 13:05</t></is></c>`).join('')}</row>`;
    const full = await withSheet(Array.from({ length: 20_001 }, (_, k) => line(k + 1)).join(''));
    expect(() => assertSafeXlsx(full)).not.toThrow();
  });
  it('ملفات متزامنة تُقرأ واحدًا بعد الآخر، وفشل أحدها لا يوقف التالي', async () => {
    const ok = await buildTemplate('xlsx', true);
    const r = await Promise.allSettled([readTable(ok, 'a.xlsx'), readTable(Buffer.from('تالف'), 'b.xlsx'), readTable(ok, 'c.xlsx')]);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});

describe('رقم الصف كما هو في الملف', () => {
  it('CSV: أسطر فارغة وخلية متعددة الأسطر', async () => {
    const { code } = await open();
    const buf = Buffer.from([HEAD, '', `daily,,,${D},${code},5`, `single,"A\nB",${D2} 10:00,,${code},1`, '', ',,,,,', `daily,,,${D2},ZZ-1,5`].join('\r\n'));
    expect((await notes(await preview(uid('م'), [], { buf }))).errors.map((e) => e.row)).toEqual([8]);
  });
  it('Excel: صف فارغ بعد العناوين', async () => {
    const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('orders');
    ws.getRow(1).values = [...TEMPLATE_COLUMNS]; ws.getRow(4).values = ['daily', '', '', D, 'ZZ-2', '5'];
    const id = await preview(uid('م'), [], { fileName: 'x.xlsx', buf: Buffer.from(await wb.xlsx.writeBuffer()) });
    expect((await notes(id)).errors.map((e) => e.row)).toEqual([4]);
  });
  it('بيانات البداية كذلك', async () => {
    const id = await previewSetup(await ops(), { kind: 'DRIVERS', fileName: 'd.csv', buf: Buffer.from('driver_code,name,phone\n\n\nN-1,مندوب,123') });
    expect((JSON.parse((await prisma.setupImport.findUniqueOrThrow({ where: { id } })).issues) as { row: number }[]).map((i) => i.row)).toEqual([4]);
  });
});

describe('ترميز CSV وفاصله', () => {
  const NAME = 'محمد القحطاني';
  // ترميز Windows-1256 للحروف المستعملة هنا، من مفكك الترميز نفسه
  const cp1256 = (s: string) => { const map = new Map(Array.from({ length: 256 }, (_, b) => [new TextDecoder('windows-1256').decode(Uint8Array.of(b)), b])); return Buffer.from([...s].map((c) => map.get(c)!)); };
  const drivers = (sep = ',') => ['driver_code,name,phone', `N-77,${NAME},0561234567`].join('\r\n').replaceAll(',', sep);
  const read = (buf: Buffer) => readTable(buf, 'd.csv', { sheet: 'drivers', cols: 3, timeCols: [] });
  it.each<[string, () => Buffer]>([
    ['UTF-8', () => Buffer.from(drivers())], ['UTF-8 بعلامة', () => Buffer.from('\ufeff' + drivers())], ['Windows-1256', () => cp1256(drivers())], ['UTF-16', () => Buffer.from('\ufeff' + drivers('\t'), 'utf16le')],
    ['فاصلة منقوطة', () => Buffer.from(drivers(';'))], ['فاصلة منقوطة بترميز Windows-1256', () => cp1256(drivers(';'))], ['Tab', () => Buffer.from(drivers('\t'))], ['سطر sep=', () => Buffer.from('sep=;\r\n' + drivers(';'))],
  ])('%s: الاسم يصل سليمًا', async (_n, make) => { expect([...(await read(make()))]).toEqual([['driver_code', 'name', 'phone'], ['N-77', NAME, '0561234567']]); });
  it('نص تالف يُرفض برسالة تذكر الحل، ولا يُحفظ اسم مشوّه', async () => {
    const e = await no(read(Buffer.from(drivers().replace('القحطاني', 'القح\ufffdني'))), 'BAD_ENCODING'); expect(e.ar).toContain('UTF-8'); expect(e.ar).toContain('الصف 2');
    const buf = Buffer.from(drivers()); buf[buf.indexOf(Buffer.from('م')) + 1] = 0x20; // بايت واحد تالف في ملف UTF-8
    await no(read(buf), 'BAD_ENCODING');
    await no(read(Buffer.from(drivers(), 'utf16le')), 'BAD_ENCODING');
  });
  it('الفاصلة المنقوطة داخل خلية لا تغيّر الفاصل', () => { expect([...parseCsv('a,"b;c;d"\n1,2;3')]).toEqual([['a', 'b;c;d'], ['1', '2;3']]); });
});

describe('معرّف الطلب بشكل واحد', () => {
  it.each([['ord-50001', 'ORD-50001'], ['ORD-٥٠٠٠١', 'ORD-50001'], ['ORD-۵۰۰۰۱', 'ORD-50001'], [' ORD- 50001 ', 'ORD-50001'], ['ＯＲＤ-50001', 'ORD-50001'], ['50001.0', '50001'], ['00123', '123'], ['0', '0'], ['A-00123', 'A-00123'], ['1.50', '1.50']])('%s ← %s', (raw, key) => { expect(orderKey(raw)).toBe(key); });
  it('كتابة مختلفة للطلب نفسه لا تُحسب مرتين، داخل الملف ولا بين تقريرين', async () => {
    const { v, code } = await open(), s = uid('م'), T = `${D} 10:00`;
    const id = await add(s, [`single,ORD-50001,${T},,${code},`, `single,ord-٥٠٠٠١,${T},,${code},`, `single,00123,${T},,${code},`], true);
    expect(await batch(id)).toMatchObject({ validRows: 2, errorRows: 1 });
    expect(await batch(await preview(s, [`single,ord-50001,${T},,${code},`, `single,123,${T},,${code},`, `single,123.0,${T},,${code},`]))).toMatchObject({ validRows: 0, conflictRows: 2, errorRows: 1 });
    expect((await orders(v)).matched).toBe(2);
  });
  it('معرّف قديم مخزن قبل التوحيد يُكتشف، ولو كان خارج فترة التقرير', async () => {
    const { code } = await open(), s = uid('م'), id = await add(s, [`single,OLD-${code},${D} 10:00,,${code},`]);
    await prisma.orderRow.updateMany({ where: { importId: id }, data: { orderRef: `old-${code.toLowerCase()}` } });
    const again = await previewImport(await ops(), { sourceName: s, periodStart: D2, periodEnd: E, fileName: 'x.csv', buf: csv(`single,OLD-${code},${D2} 10:00,,${code},`) });
    expect(await batch(again)).toMatchObject({ validRows: 0, errorRows: 1 });
  });
  it('أرقام عربية في المندوب والتاريخ والعدد تُقبل، والصيغة العلمية تُرفض', async () => {
    const { v, code } = await open(), ar = (x: string) => x.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]);
    await add(uid('م'), [`daily,,,${ar(D)},${ar(code)},${ar('14')}`, `single,X1,${ar(`${D2} 10:00`)},,${ar(code)},`]);
    expect((await orders(v)).matched).toBe(15);
    expect((await notes(await preview(uid('م'), [`single,1.23457E+11,${D2} 10:00,,${code},`]))).errors[0].ar).toContain('صيغة علمية');
  });
});

describe('مصدر التقرير', () => {
  it('اختلاف الكتابة لا يصنع مصدرًا آخر، والاسم يبقى كما سُجّل أول مرة', async () => {
    expect(sourceKey(' JAHEZ  App ')).toBe(sourceKey('jahez app')); expect(sourceKey('تطبيق الإدارة')).toBe(sourceKey('تطبيق الاداره')); expect(cleanSource('  My   App ')).toBe('My App');
    const { v, code } = await open(), s = `App ${uid('X')}`, rows = [`daily,,,${D},${code},14`];
    await add(s, rows);
    const again = await preview(`  ${s.toUpperCase().replace(' ', '   ')} `, [...rows, `daily,,,${D2},${code},3`]);
    expect(await batch(again)).toMatchObject({ sourceName: s, validRows: 1, conflictRows: 1 });
    await commit(again, true);
    expect((await orders(v)).matched).toBe(17);
    expect((await orderSources(await cid())).filter((x) => sourceKey(x.name) === sourceKey(s))).toHaveLength(1);
  });
  it('معاينتان بكتابتين مختلفتين لمصدر جديد تنتهيان باسم واحد', async () => {
    const a = await open(), b = await open(), s = `Duo ${uid('X')}`, w = await owner();
    const first = await preview(s, [`daily,,,${D},${a.code},4`]);
    const second = await previewImport(w, { sourceName: s.toUpperCase(), periodStart: F, periodEnd: E, fileName: 'y.csv', buf: csv(`daily,,,${D},${b.code},5`) });
    await commitImport(w, second, false); await commit(first);
    expect((await batch(first)).sourceName).toBe(s.toUpperCase());
    expect(await prisma.orderRow.count({ where: { importId: { in: [first, second] }, sourceName: s.toUpperCase() } })).toBe(2);
  });
  it('الطلبات نفسها باسم مصدر آخر لا تُضاف بصمت: تأكيد صريح أو لا شيء', async () => {
    const { v, code } = await open(), rows = [`daily,,,${D},${code},14`, `single,Z-${code},${D2} 10:00,,${code},`];
    await add(uid('عربي'), rows);
    const id = await preview(uid('English'), rows.map((r) => r + ' ')); // بصمة ملف أخرى
    expect((await notes(id)).otherSource!.map((x) => x.row)).toEqual([2, 3]);
    await no(commit(id, true), 'CONFIRM_SOURCE');
    expect((await orders(v)).matched).toBe(15);
    await commit(id, false, { confirmOtherSource: true });
    expect((await orders(v)).matched).toBe(30);
  });
  it('مناديب أو أيام مختلفة من مصدر آخر لا تحتاج تأكيدًا', async () => { const a = await open(), b = await open(); await add(uid('م'), [`daily,,,${D},${a.code},4`]); await add(uid('م'), [`daily,,,${D2},${a.code},4`, `daily,,,${D},${b.code},4`]); expect((await orders(a.v)).matched).toBe(8); });
});

describe('الاعتماد يعيد فحص التعارض', () => {
  const both = async (s2: (s: string) => string) => {
    const { v, code } = await open(), s = uid('م'), w = await owner();
    const a = await preview(s, [`daily,,,${D},${code},14`]);
    const b = await previewImport(w, { sourceName: s2(s), periodStart: F, periodEnd: E, fileName: 'y.csv', buf: csv(...Array.from({ length: 3 }, (_, k) => `single,${code}-${k},${D} 1${k}:00,,${code},`)) });
    return { v, a, b, w };
  };
  it('إجمالي يومي ثم طلبات مفردة عُوينت قبله: لا يجتمعان', async () => {
    const { v, a, b, w } = await both((s) => s);
    await commit(a); await no(commitImport(w, b, true), 'CONFLICT');
    expect(await batch(b)).toMatchObject({ status: 'PREVIEW', committedAt: null });
    expect((await orders(v)).matched).toBe(14);
  });
  it('والعكس: طلبات مفردة ثم إجمالي', async () => { const { v, a, b, w } = await both((s) => s); await commitImport(w, b, false); await no(commit(a, true), 'CONFLICT'); expect((await orders(v)).matched).toBe(3); });
  it('تقاطع مع مصدر آخر ظهر بعد المعاينة: يُرفض ولو أُكّد، لأن المستخدم لم يره', async () => { const { v, a, b, w } = await both(() => uid('آخر')); await commit(a); await no(commitImport(w, b, true, { confirmOtherSource: true }), 'CONFLICT'); expect((await orders(v)).matched).toBe(14); });
  it('اعتمادان في اللحظة نفسها: ينجح واحد', async () => {
    const { v, a, b, w } = await both((s) => s), r = await Promise.allSettled([commit(a), commitImport(w, b, false)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1); expect([3, 14]).toContain((await orders(v)).matched);
  });
});

describe('قيمة مصححة تخالف المعتمد', () => {
  it('لا تُسقط بصمت: خطأ يذكر العددين، والتكلفة ناقصة حتى يُحسم', async () => {
    const { v, code } = await open(), s = uid('م'); await add(s, [`daily,,,${D},${code},14`]);
    const id = await preview(s, [`daily,,,${D},${code},17`, `daily,,,${D2},${code},5`]), e = (await notes(id)).errors[0];
    expect(await batch(id)).toMatchObject({ validRows: 1, errorRows: 1, conflictRows: 0 });
    for (const x of ['14', '17']) { expect(e.ar).toContain(x); expect(e.en).toContain(x); }
    await no(commit(id), /مرفوضة/); await commit(id, true);
    expect(await orders(v)).toMatchObject({ matched: 19, status: 'INCOMPLETE', rejectedRows: 1 });
  });
  it('الاستبدال قرار صريح: يحل العدد الجديد محل القديم، ويُحفظ الاثنان في سجل النشاط', async () => {
    const { v, code } = await open(), s = uid('م'), old = await add(s, [`daily,,,${D},${code},14`]);
    const id = await preview(s, [`daily,,,${D},${code},17`]);
    await no(commit(id, true), /استبدال/);
    await commit(id, false, { replaceStored: true });
    expect(await batch(id)).toMatchObject({ status: 'COMMITTED', validRows: 1, errorRows: 0 }); expect((await notes(id)).replaced).toHaveLength(1);
    expect((await orders(v)).matched).toBe(17); expect((await orders(v)).rejectedRows).toBe(0);
    expect([await rowsOf(old), await rowsOf(id)]).toEqual([0, 1]);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'orders.replace', entityId: id } });
    expect([JSON.parse(log.before!), JSON.parse(log.after!)]).toEqual([[{ driver: code, day: D, count: 14 }], [{ driver: code, day: D, count: 17 }]]);
  });
  it('الاستبدال يرفع النقص الذي سببته دفعة سابقة', async () => {
    const { v, code } = await open(), s = uid('م'); await add(s, [`daily,,,${D},${code},14`]);
    await add(s, [`daily,,,${D},${code},17`, `daily,,,${D2},${code},5`], true); expect((await orders(v)).rejectedRows).toBe(1);
    await add(s, [`daily,,,${D},${code},17`], false, { replaceStored: true });
    expect(await orders(v)).toMatchObject({ matched: 22, rejectedRows: 0 });
  });
  it('طلب مفرد أُعيد بوقت أو مندوب آخر: يُرفض، ثم يُنقل بالاستبدال بلا تكرار', async () => {
    const a = await open(), b = await open(), s = uid('م'), ref = `M-${a.code}`; await add(s, [`single,${ref},${D} 10:00,,${a.code},`]);
    expect(await batch(await preview(s, [`single,${ref},${D} 11:00,,${a.code},`]))).toMatchObject({ validRows: 0, errorRows: 1, conflictRows: 0 });
    await add(s, [`single,${ref},${D} 10:00,,${b.code},`], false, { replaceStored: true });
    expect([(await orders(a.v)).matched, (await orders(b.v)).matched]).toEqual([0, 1]);
    expect(await prisma.orderRow.count({ where: { orderRef: ref } })).toBe(1);
  });
  it('لا يُعرض الاستبدال إن كان ينقل الطلب إلى يوم له إجمالي', async () => {
    const a = await open(), b = await open(), s = uid('م'), ref = `N-${a.code}`; await add(s, [`single,${ref},${D} 10:00,,${a.code},`, `daily,,,${D},${b.code},9`]);
    const id = await preview(s, [`single,${ref},${D} 10:00,,${b.code},`]);
    expect(replaceableRows((await batch(id)).errors)).toEqual([]); await no(commit(id, true, { replaceStored: true }));
  });
  it('لا يستبدل قيمة تغيّرت بعد المعاينة', async () => {
    const { v, code } = await open(), s = uid('م'), w = await owner(); await add(s, [`daily,,,${D},${code},14`]);
    const mine = await preview(s, [`daily,,,${D},${code},17`]);
    const his = await previewImport(w, { sourceName: s, periodStart: F, periodEnd: E, fileName: 'y.csv', buf: csv(`daily,,,${D},${code},20`) });
    await commitImport(w, his, false, { replaceStored: true });
    await no(commit(mine, false, { replaceStored: true }), 'CONFLICT');
    expect((await orders(v)).matched).toBe(20); expect((await batch(mine)).status).toBe('PREVIEW');
  });
});

describe('المعاينة الملغاة لا تترك صفوفًا', () => {
  it('إلغاء يدوي، ومعاينة جديدة تلغي السابقة، وصفوف قديمة عالقة', async () => {
    const { code } = await open(), row = [`daily,,,${D},${code},5`];
    const a = await preview(uid('م'), row); expect(await rowsOf(a)).toBe(1);
    const b = await preview(uid('م'), row); expect(await rowsOf(a)).toBe(0); expect((await batch(a)).status).toBe('DISCARDED');
    await prisma.orderImport.update({ where: { id: b }, data: { status: 'DISCARDED' } }); // كما كان الإلغاء قبل الإصلاح
    const c = await preview(uid('م'), row); expect(await rowsOf(b)).toBe(0);
    await discardImport(await ops(), c); expect(await rowsOf(c)).toBe(0); expect(JSON.parse((await batch(c)).errors)).toEqual({ errors: [], conflicts: [] });
  });
  it('معاينة مستخدم آخر تبقى، إلا إذا تُركت أكثر من أسبوع. والمعتمد لا يُمس', async () => {
    const { code } = await open(), w = await owner(), row = [`daily,,,${D},${code},5`];
    const done = await add(uid('م'), [`daily,,,${D2},${code},5`]);
    const his = await previewImport(w, { sourceName: uid('م'), periodStart: F, periodEnd: E, fileName: 'y.csv', buf: csv(...row) });
    await preview(uid('م'), row); expect(await rowsOf(his)).toBe(1);
    await prisma.orderImport.update({ where: { id: his }, data: { createdAt: new Date(Date.now() - 8 * 86400_000) } });
    await preview(uid('م'), row); expect(await rowsOf(his)).toBe(0);
    await discardImport(await ops(), done); expect(await rowsOf(done)).toBe(1); expect((await batch(done)).status).toBe('COMMITTED');
  });
});

describe('المطابقة بعهد فترة التقرير فقط', () => {
  it('عهدة انتهت قبل الفترة أو بدأت بعدها لا تُنسب إليها طلبات، والعهدة المتقاطعة معها تُنسب', async () => {
    const { v, code } = await pair(at('2025-02-01', 0), at(D2, 0)), late = await pair(at('2025-04-01', 0), at('2025-04-20', 0));
    const id = await add(uid('م'), [`daily,,,${D},${code},5`, `daily,,,${D2},${code},6`, `single,L-${code},2025-03-09 23:59,,${code},`, `daily,,,${D},${late.code},7`]);
    const rows = await prisma.orderRow.findMany({ where: { importId: id }, orderBy: { id: 'asc' } });
    expect(rows.map((r) => r.vehicleId)).toEqual([v.id, null, v.id, null]);
  });
});

describe('ملاحظات المراجعة المستقلة على الاستيراد', () => {
  it('الطلب نفسه من CSV بثوانيه ثم من Excel بلا ثوانٍ: مكرر لا تعارض', async () => {
    const { v, code } = await open(), s = uid('م'); await add(s, [`single,${code}-A,${D} 13:05:22,,${code},`]);
    const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('orders'); ws.addRow([...TEMPLATE_COLUMNS]); ws.addRow(['single', `${code}-A`, new Date(`${D}T13:05:22Z`), '', code, '']); ws.addRow(['single', `${code}-B`, new Date(`${D}T14:00:00Z`), '', code, '']);
    const id = await preview(s, [], { fileName: 'x.xlsx', buf: Buffer.from(await wb.xlsx.writeBuffer()) });
    expect(await batch(id)).toMatchObject({ validRows: 1, errorRows: 0, conflictRows: 1 });
    await commit(id, true); expect(await orders(v)).toMatchObject({ matched: 2, rejectedRows: 0 });
  });
  it('وقت يختلف بالثواني فقط: الرسالة تُظهر الفرق', async () => {
    const { code } = await open(), s = uid('م'); await add(s, [`single,${code}-A,${D} 13:05:22,,${code},`]);
    const e = (await notes(await preview(s, [`single,${code}-A,${D} 13:05:40,,${code},`]))).errors[0]; expect(e.en).toContain('13:05:22'); expect(e.en).toContain('13:05:40');
  });
  it('ملف حلّت محله قيم دفعة أخرى يُرفع ثانية ليسترجع قيمه، والملف القائم يبقى مرفوضًا', async () => {
    const { v, code } = await open(), s = uid('م'), A = [`daily,,,${D},${code},14`], B = [`daily,,,${D},${code},17`];
    await add(s, A); await no(preview(s, A), 'DUPLICATE'); await add(s, B, false, { replaceStored: true });
    await add(s, A, false, { replaceStored: true }); expect((await orders(v)).matched).toBe(14); await no(preview(s, A), 'DUPLICATE');
  });
  it('تقاطع مع مصدر ثانٍ ظهر بعد المعاينة: يُرفض ولو كان للصف تقاطع معروض من قبل', async () => {
    const { v, code } = await open(), b = uid('ب'), c = uid('ج'), w = await owner(); await add(b, [`daily,,,${D},${code},14`]);
    const a = await preview(uid('أ'), [`daily,,,${D},${code},16`]);
    const late = await previewImport(w, { sourceName: c, periodStart: F, periodEnd: E, fileName: 'c.csv', buf: csv(`daily,,,${D},${code},15`) }); await commitImport(w, late, true, { confirmOtherSource: true });
    await no(commit(a, true, { confirmOtherSource: true }), 'CONFLICT'); expect((await orders(v)).matched).toBe(29);
    const t = otherSourceText(otherSourceRows((await batch(await preview(uid('أ'), [`daily,,,${D},${code},13`]))).errors)[0]);
    for (const x of [b, c, '14', '15']) { expect(t.ar).toContain(x); expect(t.en).toContain(x); }
  });
  it('استبدال طلب قديم خُزّن بأحرف مختلطة خارج فترة التقرير', async () => {
    const { v, code } = await open(), s = uid('م'), ref = `${code}-aBx`, old = await add(s, [`single,${code}-T,2025-03-02 10:00,,${code},`]);
    await prisma.orderRow.updateMany({ where: { importId: old }, data: { orderRef: ref } });
    const id = await preview(s, [`single,${ref},${D} 11:00,,${code},`], { periodStart: D }); expect(await batch(id)).toMatchObject({ errorRows: 1, validRows: 0 });
    await commit(id, false, { replaceStored: true }); expect((await orders(v)).matched).toBe(1);
  });
  it('200 ألف طلب مخزن وملف بعشرين ألف صف: معاينة واعتماد في ثوانٍ، والمكرر يُكشف', async () => {
    const c = await prisma.company.create({ data: { name: uid('شركة'), nameEn: 'big', isDemo: false } });
    const [role, drv] = await Promise.all([['OWNER', 'مالك'], ['DRIVER', 'مندوب']].map(([kind, nameAr]) => prisma.role.create({ data: { companyId: c.id, nameAr, nameEn: kind, kind, permissions: '[]' } })));
    const u = await prisma.user.create({ data: { companyId: c.id, roleId: role.id, name: 'مالك', phone: uid('t'), passwordHash: 'x' } }), w = (await loadCtx(u.id))!;
    await prisma.user.create({ data: { companyId: c.id, roleId: drv.id, name: 'م', phone: uid('t'), passwordHash: 'x', driverCode: uid('BIG-').toUpperCase() } });
    const code = (await prisma.user.findFirstOrThrow({ where: { companyId: c.id, driverCode: { not: null } } })).driverCode!;
    const im = await prisma.orderImport.create({ data: { companyId: c.id, sourceName: 'كبير', fileName: 'x', fileHash: uid('h'), periodStart: '2024-01-01', periodEnd: '2024-12-31', status: 'COMMITTED', totalRows: 200_000, validRows: 200_000, errorRows: 0, conflictRows: 0, errors: '{"errors":[],"conflicts":[]}', createdById: u.id } });
    await prisma.$executeRawUnsafe(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000) INSERT INTO "OrderRow" ("companyId","importId","kind","sourceName","orderRef","orderAt","day","driverCode","count","committed") SELECT ${c.id}, ${im.id}, 'SINGLE', 'كبير', 'ORD-' || i, 1720000000000, '2024-07-03', '${code}', 1, 1 FROM n`);
    const rows = Array.from({ length: 20_000 }, (_, i) => `single,ORD-${199_991 + i},${D} 10:00,,${code},`);
    const t0 = Date.now(), id = await previewImport(w, { sourceName: 'كبير', periodStart: F, periodEnd: E, fileName: 'big.csv', buf: csv(...rows) }), t1 = Date.now();
    expect(await batch(id)).toMatchObject({ validRows: 19_990, errorRows: 10 });
    await commitImport(w, id, true); const t2 = Date.now(); console.log(`استيراد 20 ألف فوق 200 ألف: معاينة ${t1 - t0}ms، اعتماد ${t2 - t1}ms`);
    expect(t1 - t0).toBeLessThan(20_000); expect(t2 - t1).toBeLessThan(20_000);
  }, 120_000);
});

describe('استيراد المناديب بين الشركات', () => {
  async function stranger() {
    const co = await prisma.company.create({ data: { name: uid('شركة أخرى '), nameEn: 'Other' } }), role = await prisma.role.create({ data: { companyId: co.id, key: 'driver', nameAr: 'مندوب', nameEn: 'Driver', kind: 'DRIVER', permissions: '[]' } });
    const phone = `057${String(Date.now()).slice(-7)}`;
    return { phone, user: await prisma.user.create({ data: { companyId: co.id, roleId: role.id, name: 'غريب', phone, driverCode: 'X-1', passwordHash: 'x' } }) };
  }
  const up = async (rows: string[]) => { const id = await previewSetup(await ops(), { kind: 'DRIVERS', fileName: 'd.csv', buf: Buffer.from(['driver_code,name,phone', ...rows].join('\n')) }); return { id, b: await prisma.setupImport.findUniqueOrThrow({ where: { id } }) }; };
  it('رقم المندوب بأرقام عربية يُحفظ لاتينيًا كما تكتبه تقارير الطلبات', async () => {
    const { b } = await up(['Q-٩٠٧١,مندوب,٠٥٦١١٢٢٣٣٤']);
    expect(b).toMatchObject({ validRows: 1, errorRows: 0 });
    await commitSetup(await ops(), b.id, false); expect(await prisma.user.count({ where: { driverCode: 'Q-9071', phone: '0561122334' } })).toBe(1);
  });
  it('رقم مسجل في شركة أخرى يُرفض برسالة محايدة، ورقم حساب في الشركة نفسها يُذكر', async () => {
    const other = await stranger(), mine = await freshDriver(), { b } = await up([`${uid('Q-').slice(0, 20)},مندوب,${other.phone}`, `${uid('Q-').slice(0, 20)},مندوب,${mine.user.phone}`]);
    const [x, y] = JSON.parse(b.issues) as { ar: string; en: string; type: string }[];
    expect(b).toMatchObject({ validRows: 0, errorRows: 2 });
    expect(x.ar).not.toMatch(/مسجل|شركة/); expect(x.en).not.toMatch(/registered|belongs|company/i); expect(y.ar).toContain('مسجل');
  });
  it('لا يقرأ مستخدمي المنصة كلهم: الاستعلام بأرقام الملف فقط', async () => {
    const p = `5${String(Date.now()).slice(-8)}`, seen: unknown[] = [], real = prisma.user.findMany.bind(prisma.user);
    const spy = vi.spyOn(prisma.user, 'findMany').mockImplementation(((a: { where?: unknown }) => { seen.push(a?.where); return real(a as never); }) as never);
    let r; try { r = await up([`${uid('Q-').slice(0, 20)},مندوب جديد,0${p}`]); } finally { spy.mockRestore(); }
    expect(r.b.validRows).toBe(1); expect(seen.length).toBeGreaterThan(0); for (const w of seen) expect(w).toBeTruthy();
    await commitSetup(await ops(), r.id, false);
    const u = await prisma.user.findFirstOrThrow({ where: { name: 'مندوب جديد' } }); expect(u.companyId).toBe(await cid()); expect((await loadCtx(u.id))?.kind).toBe('DRIVER');
  });
});
