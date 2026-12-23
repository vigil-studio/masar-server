import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { isDay, riyadhLocalToDate, dayOf, todayRiyadh } from '@/lib/time';
import { loadSpans, matchDaily, matchSingle } from './matching';
import type { ClosedInfo, RejectedRow } from './rejected';
import { isOnlineDemo } from '@/lib/online';

export const TEMPLATE_COLUMNS = ['row_type', 'order_id', 'order_datetime', 'date', 'driver_code', 'orders_count'] as const;
export type RowError = { row: number; ar: string; en: string };
type Parsed = { row: number; kind: 'SINGLE' | 'DAILY'; orderRef: string | null; orderAt: Date | null; day: string; driverCode: string; count: number };

function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && v && 'text' in v) return String((v as { text: unknown }).text ?? '');
  // الصيغة لا تُنفّذ: تُقرأ قيمتها المحفوظة في الملف فقط، والخطأ أو الصيغة بلا قيمة تُعامل كخلية فارغة
  if (typeof v === 'object' && 'result' in v) return cellText((v as { result: unknown }).result);
  if (typeof v === 'object' && !('richText' in v)) return '';
  if (typeof v === 'object') return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join('').trim();
  return String(v).trim();
}

// نسخة العرض المستضافة ذاكرتها محدودة، فسقف فك الضغط فيها أصغر
const XLSX_MAX_UNCOMPRESSED = (isOnlineDemo() ? 8 : 40) * 1024 * 1024;
const XLSX_MAX_ENTRIES = 500;
const MAX_ORDER_ROWS = 20_000, MAX_ORDER_BYTES = (isOnlineDemo() ? 1 : 5) * 1024 * 1024;
/** لا نحتاج إلا قيم الخلايا. هذه العناصر تُوسَّع داخل المكتبة حسب مدى يكتبه الملف، فملف صغير قد يستهلك كل الذاكرة. */
const IGNORED_NODES = ['cols', 'mergeCells', 'dataValidations', 'conditionalFormatting', 'autoFilter', 'extLst'];

/** يرفض أرقام صفوف خيالية ونطاقات مسماة ضخمة قبل أن تصل للمكتبة */
function assertPlainXml(data: Buffer, bad: () => DomainError) {
  const xml = data.toString('latin1');
  for (const m of xml.matchAll(/<row(?=[\s\/>])([^>]*)/g)) {
    const at = m[1], r = [...at.matchAll(/(?:^|\s)r\s*=\s*["']\s*(\d+)\s*["']/g)];
    const named = (at.match(/(?:^|\s)r\s*=/g) ?? []).length;
    if (at.includes('&') || (at.match(/["']/g) ?? []).length % 2 || r.length !== named || named > 1 || (r[0] && Number(r[0][1]) > 1_048_576)) throw bad();
  }
  let cells = 0;
  for (const m of xml.matchAll(/<definedName(?=[\s\/>])[^>]*>([^<]*)/g)) {
    if (m[1].includes('&#')) throw bad();
    for (const x of m[1].matchAll(/([A-Za-z]{1,3})\$?(\d+):\$?([A-Za-z]{1,3})\$?(\d+)/g)) {
      const col = (s: string) => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
      cells += (Math.abs(col(x[3]) - col(x[1])) + 1) * (Math.abs(Number(x[4]) - Number(x[2])) + 1);
      if (cells > 500_000) throw bad();
    }
  }
}

/**
 * يمنع «قنبلة الضغط» بفك كل ملف داخلي فعليًا مع سقف للناتج، بدل الثقة بالأحجام المعلنة في الملف.
 * يمر على كل مدخلات الدليل المركزي (وهي ما تقرؤه مكتبة Excel)، ويرفض ZIP64 والطرق غير المعروفة والملفات المشوهة.
 */
export function assertSafeXlsx(buf: Buffer, cap = XLSX_MAX_UNCOMPRESSED) {
  const bad = () => new DomainError('ملف Excel غير صالح أو كبير جدًا بعد فك الضغط.', 'Invalid Excel file or too large when uncompressed.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw bad();
  const entries = buf.readUInt16LE(eocd + 10);
  const entriesDisk = buf.readUInt16LE(eocd + 8);
  const cdSize = buf.readUInt32LE(eocd + 12);
  let off = buf.readUInt32LE(eocd + 16);
  // ملف واحد، بلا ZIP64، والدليل المركزي ينتهي عند سجل النهاية تمامًا (لا بيانات مخفية بينهما)
  if (entries === 0xffff || entries !== entriesDisk || off === 0xffffffff || cdSize === 0xffffffff) throw bad();
  if (off + cdSize !== eocd || entries > XLSX_MAX_ENTRIES) throw bad();
  let total = 0;
  let walked = 0;
  try {
    // نمشي السجلات حسب توقيعها حتى نهاية الدليل (كما تفعل JSZip التي تقرأ بها ExcelJS)، لا حسب العدد المعلن فقط
    while (off < eocd) {
      if (off + 46 > eocd || buf.readUInt32LE(off) !== 0x02014b50) throw bad();
      if (++walked > XLSX_MAX_ENTRIES) throw bad();
      const method = buf.readUInt16LE(off + 10);
      const csize = buf.readUInt32LE(off + 20);
      const local = buf.readUInt32LE(off + 42);
      if (csize === 0xffffffff || local === 0xffffffff || local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw bad();
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      if (start + csize > buf.length) throw bad();
      const data = buf.subarray(start, start + csize);
      const remaining = cap - total;
      if (method !== 0 && method !== 8) throw bad();
      const plain = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, remaining) });
      total += plain.length;
      if (total > cap) throw bad();
      assertPlainXml(plain, bad);
      off += 46 + buf.readUInt16LE(off + 28) + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32);
    }
    if (off !== eocd || walked !== entries) throw bad();
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw bad(); // تجاوز السقف أثناء الفك أو بيانات تالفة
  }
}

/** يقرأ ملف CSV أو Excel ويرجع صفوفًا نصية. timeCols: أعمدة التاريخ والوقت؛ بقية التواريخ تُقرأ يومًا فقط. */
export async function readTable(buf: Buffer, fileName: string, o: { sheet: string; cols: number; timeCols: number[]; midnightAsDay?: boolean; maxRows?: number; maxUnzipped?: number } = { sheet: 'orders', cols: TEMPLATE_COLUMNS.length, timeCols: [3], maxRows: MAX_ORDER_ROWS }): Promise<string[][]> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) {
    let text = buf.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return parseCsv(text, o.maxRows);
  }
  if (lower.endsWith('.xlsx')) {
    assertSafeXlsx(buf, o.maxUnzipped);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer, { ignoreNodes: IGNORED_NODES });
    const ws = wb.worksheets.find((w) => w.name === o.sheet) ?? wb.worksheets[0];
    if (!ws) return [];
    const out: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (out.length > (o.maxRows ?? Infinity)) throw tooManyRows(o.maxRows!);
      const vals: string[] = [];
      for (let c = 1; c <= o.cols; c++) {
        const v = row.getCell(c).value;
        vals.push(v instanceof Date ? excelDate(v, o.timeCols.includes(c) && !(o.midnightAsDay && v.getTime() % 86400_000 === 0)) : cellText(v));
      }
      out.push(vals);
    });
    return out;
  }
  throw new DomainError('ارفع ملف CSV أو XLSX من القالب.', 'Upload a CSV or XLSX file based on the template.');
}
// Excel يخزن التاريخ بلا منطقة زمنية؛ نقرأ القيمة كما كُتبت
function excelDate(d: Date, withTime: boolean) {
  const iso = d.toISOString();
  return withTime ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
}

const tooManyRows = (n: number) => new DomainError(`الحد ${n} صف في الملف. قسّمه على أكثر من ملف.`, `Max ${n} rows per file. Split it into several files.`, 'TOO_MANY_ROWS');
/** maxRows لا يشمل صف العناوين، ويوقف القراءة عند تجاوزه */
export function parseCsv(text: string, maxRows = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur.trim()); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur.trim()); cur = '';
      if (row.some((c) => c !== '')) rows.push(row);
      if (rows.length > maxRows + 1) throw tooManyRows(maxRows);
      row = [];
    } else cur += ch;
  }
  row.push(cur.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

/** التحقق من الصفوف: الأنواع والأرقام والتواريخ والتكرار داخل الملف */
export function validateRows(table: string[][], periodStart: string, periodEnd: string, knownCodes: Set<string>) {
  const errors: RejectedRow[] = [];
  const rows: Parsed[] = [];
  if (!table.length) throw new DomainError('الملف فارغ.', 'The file is empty.');
  const header = table[0].map((h) => h.toLowerCase().replace(/^﻿/, ''));
  if (TEMPLATE_COLUMNS.some((c, k) => header[k] !== c)) throw new DomainError(`عناوين الأعمدة لا تطابق القالب: ${TEMPLATE_COLUMNS.join(', ')}`, `Column headers do not match the template: ${TEMPLATE_COLUMNS.join(', ')}`);
  const seen = new Set<string>();
  const daily = new Map<string, Parsed>();
  for (let k = 1; k < table.length; k++) {
    const r = table[k];
    const n = k + 1;
    const [typeRaw, orderId, dt, dateRaw, code, countRaw] = r.map((x) => (x ?? '').trim());
    const type = typeRaw.toLowerCase();
    const kind = type === 'single' ? 'SINGLE' as const : type === 'daily' ? 'DAILY' as const : null;
    const atRaw = kind !== 'DAILY' ? riyadhLocalToDate(dt ?? '') : null;
    // نحفظ مندوب الصف ويومه مع سبب الرفض، حتى يقتصر أثره على السيارات المعنية
    const meta = { code: code || null, day: atRaw ? dayOf(atRaw) : kind !== 'SINGLE' && isDay(dateRaw) ? dateRaw : null, kind, ref: kind !== 'DAILY' && orderId ? orderId : null, count: kind === 'DAILY' && /^\d+$/.test(countRaw ?? '') ? Number(countRaw) : null };
    const err = (ar: string, en: string) => errors.push({ row: n, ar, en, ...meta });
    if (!code) { err('رقم المندوب فارغ.', 'driver_code is empty.'); continue; }
    if (!knownCodes.has(code)) { err(`رقم المندوب ${code} غير مسجل في المنصة.`, `driver_code ${code} is not registered.`); continue; }
    if (type === 'single') {
      if (!orderId) { err('معرّف الطلب مطلوب للطلب المفرد.', 'order_id is required for single orders.'); continue; }
      const at = riyadhLocalToDate(dt);
      if (!at) { err('وقت الطلب غير صحيح. الصيغة: YYYY-MM-DD HH:mm', 'Invalid order_datetime. Format: YYYY-MM-DD HH:mm'); continue; }
      const day = dayOf(at);
      if (day < periodStart || day > periodEnd) { err('وقت الطلب خارج فترة التقرير.', 'Order time is outside the report period.'); continue; }
      const key = `S:${orderId}`;
      if (seen.has(key)) { err(`الطلب ${orderId} مكرر داخل الملف.`, `Order ${orderId} is duplicated in the file.`); continue; }
      seen.add(key);
      rows.push({ row: n, kind: 'SINGLE', orderRef: orderId, orderAt: at, day, driverCode: code, count: 1 });
    } else if (type === 'daily') {
      if (!isDay(dateRaw)) { err('التاريخ غير صحيح. الصيغة: YYYY-MM-DD', 'Invalid date. Format: YYYY-MM-DD'); continue; }
      if (dateRaw < periodStart || dateRaw > periodEnd) { err('التاريخ خارج فترة التقرير.', 'Date is outside the report period.'); continue; }
      if (!/^\d+$/.test(countRaw) || Number(countRaw) > 2000) { err('عدد الطلبات يجب أن يكون رقمًا صحيحًا (0 أو أكثر).', 'orders_count must be a whole number (0 or more).'); continue; }
      const key = `D:${dateRaw}:${code}`;
      const first = daily.get(key);
      if (first) {
        err(`إجمالي يومي مكرر للمندوب ${code} في ${dateRaw}.`, `Duplicate daily total for ${code} on ${dateRaw}.`);
        // رقمان مختلفان لليوم نفسه: لا نختار أحدهما، فيُرفض الاثنان حتى يُصحّح الملف
        if (first.count !== Number(countRaw) && !errors.some((e) => e.row === first.row)) errors.push({ row: first.row, ar: `للمندوب ${code} إجماليان مختلفان في ${dateRaw}.`, en: `Two different daily totals for ${code} on ${dateRaw}.`, ...meta, count: first.count });
        continue;
      }
      const p: Parsed = { row: n, kind: 'DAILY', orderRef: null, orderAt: null, day: dateRaw, driverCode: code, count: Number(countRaw) };
      daily.set(key, p);
      rows.push(p);
    } else {
      err('نوع الصف يجب أن يكون single أو daily.', 'row_type must be single or daily.');
    }
  }
  // لا نخلط النوعين لنفس المندوب في نفس اليوم (يسبب ازدواجًا)
  const singleDays = new Set(rows.filter((r) => r.kind === 'SINGLE').map((r) => `${r.driverCode}:${r.day}`));
  for (const r of rows.filter((x) => x.kind === 'DAILY')) {
    if (singleDays.has(`${r.driverCode}:${r.day}`)) errors.push({ row: r.row, ar: 'يوجد إجمالي يومي وطلبات مفردة لنفس المندوب واليوم.', en: 'Daily total and single orders for the same driver and day.', code: r.driverCode, day: r.day, kind: 'DAILY', ref: null, count: r.count });
  }
  const bad = new Set(errors.map((e) => e.row));
  return { rows: rows.filter((r) => !bad.has(r.row)), errors };
}

/** المعاينة: تحفظ دفعة غير معتمدة، مع التعارضات وحالة المطابقة */
export async function previewImport(ctx: Ctx, input: { sourceName: string; periodStart: string; periodEnd: string; fileName: string; buf: Buffer }) {
  requirePerm(ctx, 'orders.import');
  const cid = ctx.user.companyId;
  const sourceName = input.sourceName?.trim();
  if (!sourceName || sourceName.length > 60) throw new DomainError('اكتب اسم مصدر التقرير (مثل: تطبيق التوصيل).', 'Enter the report source name.');
  if (!isDay(input.periodStart) || !isDay(input.periodEnd) || input.periodStart > input.periodEnd) throw new DomainError('فترة التقرير غير صحيحة.', 'Invalid report period.');
  if (input.periodEnd > todayRiyadh()) throw new DomainError('نهاية فترة التقرير في المستقبل. اختر آخر يوم يغطيه التقرير فعلًا.', 'The report period ends in the future. Choose the last day the report actually covers.');
  if (input.buf.length > MAX_ORDER_BYTES) throw new DomainError('حجم الملف أكبر من المسموح.', 'The file is too large.');
  const hash = createHash('sha256').update(input.buf).digest('hex');
  const same = await prisma.orderImport.findMany({ where: { companyId: cid, fileHash: { startsWith: hash }, status: 'COMMITTED' }, orderBy: { id: 'asc' } });
  const dupFile = same.at(-1);
  // ملف سبق وفيه صفوف مرفوضة يُقبل ثانية (مثلًا بعد تسجيل مندوب كان ناقصًا)؛ صفوفه المستوردة سابقًا تُعلَّم مكررة ولا تُضاف
  const fileHash = same.length ? `${hash}:${same.length + 1}` : hash;
  if (dupFile && dupFile.errorRows === 0) throw new DomainError(`هذا الملف مستورد مسبقًا (دفعة رقم ${dupFile.id}).`, `This file was already imported (batch ${dupFile.id}).`, 'DUPLICATE');
  const table = await readTable(input.buf, input.fileName);
  if (table.length > MAX_ORDER_ROWS + 1) throw tooManyRows(MAX_ORDER_ROWS);
  const drivers = await prisma.user.findMany({ where: { companyId: cid, driverCode: { not: null } }, select: { id: true, driverCode: true } });
  const { rows, errors } = validateRows(table, input.periodStart, input.periodEnd, new Set(drivers.map((d) => d.driverCode!)));
  // تعارض مع ما سبق استيراده
  const conflicts: RowError[] = [];
  const singles = rows.filter((r) => r.kind === 'SINGLE').map((r) => r.orderRef!);
  const existingSingles = new Set((await prisma.orderRow.findMany({ where: { companyId: cid, committed: true, sourceName, kind: 'SINGLE', orderRef: { in: singles } }, select: { orderRef: true } })).map((x) => x.orderRef));
  const inPeriod = await prisma.orderRow.findMany({ where: { companyId: cid, committed: true, sourceName, day: { gte: input.periodStart, lte: input.periodEnd } }, select: { kind: true, day: true, driverCode: true } });
  const daysOf = (kind: string) => new Set(inPeriod.filter((x) => x.kind === kind).map((x) => `${x.day}:${x.driverCode}`));
  const existingDaily = daysOf('DAILY'), singleDays = daysOf('SINGLE');
  const ok: Parsed[] = [];
  for (const r of rows) {
    if (r.kind === 'SINGLE' && existingSingles.has(r.orderRef)) conflicts.push({ row: r.row, ar: `الطلب ${r.orderRef} مستورد مسبقًا من نفس المصدر.`, en: `Order ${r.orderRef} already imported from this source.` });
    else if (r.kind === 'SINGLE' && existingDaily.has(`${r.day}:${r.driverCode}`)) conflicts.push({ row: r.row, ar: `الطلب ${r.orderRef} في يوم له إجمالي يومي مستورد للمندوب ${r.driverCode}.`, en: `Order ${r.orderRef} falls on a day that already has a daily total for ${r.driverCode}.` });
    else if (r.kind === 'DAILY' && singleDays.has(`${r.day}:${r.driverCode}`)) errors.push({ row: r.row, ar: `للمندوب ${r.driverCode} طلبات مفردة مستوردة في ${r.day}، فلا يُضاف إجمالي يومي فوقها.`, en: `${r.driverCode} already has single orders on ${r.day}; a daily total cannot be added on top.`, code: r.driverCode, day: r.day, kind: 'DAILY', ref: null, count: r.count });
    else if (r.kind === 'DAILY' && existingDaily.has(`${r.day}:${r.driverCode}`)) conflicts.push({ row: r.row, ar: `إجمالي ${r.driverCode} ليوم ${r.day} مستورد مسبقًا من نفس المصدر.`, en: `Daily total for ${r.driverCode} on ${r.day} already imported.` });
    else ok.push(r);
  }
  const spans = await loadSpans(cid);
  const byCode = new Map(drivers.map((d) => [d.driverCode!, d.id]));
  const batch = await prisma.$transaction(async (tx) => {
    await tx.orderImport.updateMany({ where: { companyId: cid, createdById: ctx.user.id, status: 'PREVIEW' }, data: { status: 'DISCARDED' } });
    const b = await tx.orderImport.create({
      data: {
        companyId: cid, sourceName, fileName: input.fileName.slice(0, 120), fileHash, periodStart: input.periodStart, periodEnd: input.periodEnd, status: 'PREVIEW',
        totalRows: table.length - 1, validRows: ok.length, errorRows: errors.length, conflictRows: conflicts.length, errors: JSON.stringify({ errors, conflicts }), createdById: ctx.user.id,
      },
    });
    if (ok.length) {
      await tx.orderRow.createMany({
        data: ok.map((r) => {
          const s = spans.get(byCode.get(r.driverCode)!);
          const m = r.kind === 'SINGLE' ? matchSingle(s, r.orderAt!) : matchDaily(s, r.day);
          return { companyId: cid, importId: b.id, kind: r.kind, sourceName, orderRef: r.orderRef, orderAt: r.orderAt, day: r.day, driverCode: r.driverCode, count: r.count, vehicleId: m.vehicleId, committed: false };
        }),
      });
    }
    return b;
  });
  return batch.id;
}

export async function commitImport(ctx: Ctx, batchId: number, acceptRejected: boolean) {
  requirePerm(ctx, 'orders.import');
  const b = await prisma.orderImport.findFirst({ where: { id: batchId, companyId: ctx.user.companyId } });
  if (!b) throw new NotFoundError();
  if (b.status !== 'PREVIEW') throw new DomainError('هذه الدفعة ليست في المعاينة.', 'This batch is not in preview.');
  if (b.validRows === 0) throw new DomainError('لا توجد صفوف صالحة للاستيراد.', 'No valid rows to import.');
  if ((b.errorRows > 0 || b.conflictRows > 0) && !acceptRejected) throw new DomainError('في الملف صفوف مرفوضة أو متعارضة. صحّحها وأعد الرفع، أو أكّد استيراد الصفوف الصالحة فقط.', 'The file has rejected or conflicting rows. Fix and re-upload, or confirm importing valid rows only.');
  try {
    await prisma.$transaction(async (tx) => {
      const r = await tx.orderImport.updateMany({ where: { id: b.id, status: 'PREVIEW' }, data: { status: 'COMMITTED', committedAt: new Date() } });
      if (r.count !== 1) throw new DomainError('تم التعامل مع الدفعة.', 'Batch already handled.', 'CONFLICT');
      await tx.orderRow.updateMany({ where: { importId: b.id }, data: { committed: true } });
      await tx.dataSource.updateMany({ where: { companyId: ctx.user.companyId, key: 'orders' }, data: { lastSyncAt: new Date(), note: b.sourceName } });
      await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'orders.import', entity: 'order_import', entityId: b.id, after: { source: b.sourceName, period: `${b.periodStart}..${b.periodEnd}`, rows: b.validRows, rejected: b.errorRows, conflicts: b.conflictRows } });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('تعارض: بعض الصفوف استوردت في دفعة أخرى للتو. أعد المعاينة.', 'Conflict: some rows were just imported in another batch. Preview again.', 'CONFLICT');
    throw e;
  }
}

export async function discardImport(ctx: Ctx, batchId: number) {
  requirePerm(ctx, 'orders.import');
  await prisma.orderImport.updateMany({ where: { id: batchId, companyId: ctx.user.companyId, status: 'PREVIEW' }, data: { status: 'DISCARDED' } });
}

/**
 * إغلاق الصفوف المرفوضة في دفعة معتمدة بعد مراجعتها (مثل إجمالي يومي رُفض لأن طلباته المفردة مستوردة، أو دفعة قديمة لا يُعرف مندوب صفوفها).
 * يرفع أثرها عن حالة التكلفة مع بقائها ظاهرة، بسبب مكتوب واسم من أغلقها.
 */
export async function closeRejected(ctx: Ctx, batchId: number, reason: string) {
  requirePerm(ctx, 'orders.import');
  const why = reason?.trim().slice(0, 300);
  if (!why || why.length < 3) throw new DomainError('اكتب سبب الإغلاق.', 'Enter the reason.');
  await prisma.$transaction(async (tx) => {
    const b = await tx.orderImport.findFirst({ where: { id: batchId, companyId: ctx.user.companyId } });
    if (!b) throw new NotFoundError();
    const data = JSON.parse(b.errors) as { closed?: ClosedInfo };
    if (b.status !== 'COMMITTED' || !b.errorRows || data.closed) throw new DomainError('لا توجد صفوف مرفوضة مفتوحة في هذه الدفعة.', 'This batch has no open rejected rows.', 'CONFLICT');
    const closed: ClosedInfo = { reason: why, by: ctx.user.name, at: new Date().toISOString() };
    await tx.orderImport.update({ where: { id: b.id }, data: { errors: JSON.stringify({ ...data, closed }) } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'orders.close_rejected', entity: 'order_import', entityId: b.id, after: { rows: b.errorRows }, reason: why });
  });
}

/** قالب الاستيراد: CSV أو Excel مع ورقة تعليمات وأمثلة */
export async function buildTemplate(format: 'csv' | 'xlsx', withExample: boolean): Promise<Buffer> {
  const ex = [
    ['single', 'ORD-50001', '2026-12-01 13:05', '', 'D-1012', '1'],
    ['single', 'ORD-50002', '2026-12-01 13:40', '', 'D-1012', '1'],
    ['daily', '', '', '2026-12-01', 'D-1015', '14'],
  ];
  const rows = withExample ? ex : [];
  if (format === 'csv') {
    const lines = [TEMPLATE_COLUMNS.join(','), ...rows.map((r) => r.join(','))];
    return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('orders');
  ws.addRow([...TEMPLATE_COLUMNS]);
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  ws.columns.forEach((c) => (c.width = 20));
  ws.getColumn(3).numFmt = '@';
  ws.getColumn(4).numFmt = '@';
  const help = wb.addWorksheet('تعليمات', { views: [{ rightToLeft: true }] });
  const lines = [
    ['قالب استيراد الطلبات — مسار | MASAR by VIGIL'],
    [''],
    ['العمود', 'المعنى'],
    ['row_type', 'single لطلب مفرد، أو daily لإجمالي يومي للمندوب'],
    ['order_id', 'معرّف الطلب من تطبيق التوصيل (مطلوب لـ single فقط)'],
    ['order_datetime', 'وقت الطلب بتوقيت الرياض: YYYY-MM-DD HH:mm (لـ single فقط)'],
    ['date', 'التاريخ: YYYY-MM-DD (لـ daily فقط)'],
    ['driver_code', 'رقم المندوب الثابت كما هو مسجّل في مسار'],
    ['orders_count', 'عدد الطلبات (لـ daily). اتركه 1 أو فارغًا لـ single'],
    [''],
    ['ملاحظات', ''],
    ['', 'لا تكتب صيغًا في الخلايا. اكتب التواريخ كنص.'],
    ['', 'الإجمالي اليومي لا يُنسب لسيارة إذا استخدم المندوب أكثر من سيارة في اليوم.'],
    ['', 'لا تخلط إجماليًا يوميًا وطلبات مفردة لنفس المندوب واليوم.'],
  ];
  for (const l of lines) help.addRow(l);
  help.getColumn(1).width = 18;
  help.getColumn(2).width = 80;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
