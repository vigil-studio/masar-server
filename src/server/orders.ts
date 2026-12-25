import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { isDay, riyadhLocalToDate, dayOf, todayRiyadh, toRiyadhLocalInput } from '@/lib/time';
import { loadSpans, matchDaily, matchSingle } from './matching';
import type { ClosedInfo, RejectedRow } from './rejected';
import { isOnlineDemo } from '@/lib/online';
import { cell, cleanSource, latinDigits, orderKey, sourceKey } from '@/lib/order-keys';

export { cleanSource, latinDigits, orderKey, sourceKey };

export const TEMPLATE_COLUMNS = ['row_type', 'order_id', 'order_datetime', 'date', 'driver_code', 'orders_count'] as const;
export type RowError = { row: number; ar: string; en: string };
/** صف صالح له طلبات مستوردة من مصدر آخر: لا يُضاف إلا بتأكيد صريح. key يعرّف الصف عند إعادة الفحص وقت الاعتماد */
export type OtherSourceRow = { row: number; key: string; kind: 'SINGLE' | 'DAILY'; ref: string | null; day: string; driver: string; /** المتقاطع كما عُرض: المصدر، ومجموع طلباته، وهل هو إجمالي يومي */ by: { source: string; n: number; daily: boolean }[] };
/** نص التقاطع. يُبنى وقت العرض ولا يُخزَّن: آلاف الصفوف المؤكدة كانت تحفظ ميجابايتات من نص متكرر */
export function otherSourceText(x: OtherSourceRow): { ar: string; en: string } {
  const ar = x.by.map((b) => `«${b.source}» (${b.n})`).join('، '), en = x.by.map((b) => `"${b.source}" (${b.n})`).join(', ');
  const what = x.kind === 'SINGLE' && !x.by.some((b) => b.daily)
    ? { ar: `الطلب ${x.ref} مستورد مسبقًا من مصدر آخر: ${ar}`, en: `Order ${x.ref} was already imported from another source: ${en}` }
    : { ar: `للمندوب ${x.driver} طلبات مستوردة ليوم ${x.day} من مصدر آخر: ${ar}`, en: `${x.driver} already has orders imported for ${x.day} from another source: ${en}` };
  return { ar: `${what.ar}. إن كان هذا التقرير نفسه فلا تعتمده.`, en: `${what.en}. If this is the same report, do not commit it.` };
}
/** صف في الملف يخالف قيمة معتمدة من المصدر نفسه، ويمكن أن يحل محلها بقرار صريح. old: الصفوف المعتمدة كما كانت وقت المعاينة */
export type ReplaceRow = { row: number; kind: 'SINGLE' | 'DAILY'; orderRef: string | null; /** كتابة الملف إن اختلفت عن الموحّدة: صف قديم خُزّن بها */ rawRef?: string; orderAt: string | null; day: string; driverCode: string; count: number; old: { id: number; orderAt: string | null; day: string; driverCode: string; count: number }[] };
/** صفوف نصية، و lines[k] هو رقم الصف table[k] الحقيقي في الملف (الصفوف الفارغة تُتخطى ولا تغيّر الترقيم) */
export type Table = string[][] & { lines?: number[] };
type Parsed = { row: number; kind: 'SINGLE' | 'DAILY'; orderRef: string | null; rawRef?: string; orderAt: Date | null; day: string; driverCode: string; count: number };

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

const XLSX_MAX_ENTRIES = 500;
// نسخة العرض المستضافة ذاكرتها محدودة، فحدودها أصغر
const MAX_ORDER_ROWS = isOnlineDemo() ? 2000 : 20_000, MAX_ORDER_BYTES = (isOnlineDemo() ? 1 : 5) * 1024 * 1024;
/** سقف فك الضغط مشتق من حد الصفوف: ما يحتاجه ملف شرعي بهذا الحد مع هامش للأنماط، لا أكثر */
const unzipCap = (maxRows: number, cols: number) => (maxRows + 1) * (cols * 128 + 64) + 1024 * 1024;
const XLSX_MAX_UNCOMPRESSED = unzipCap(MAX_ORDER_ROWS, TEMPLATE_COLUMNS.length);
/** لا نحتاج إلا قيم الخلايا. هذه العناصر تُوسَّع داخل المكتبة حسب مدى يكتبه الملف، فملف صغير قد يستهلك كل الذاكرة. */
const IGNORED_NODES = ['cols', 'mergeCells', 'dataValidations', 'conditionalFormatting', 'autoFilter', 'extLst'];

/** صف كل قيمه بعد هذا العمود ليس من القالب ويُعد فارغًا */
const SCAN_COLS = 64;

const badXlsx = () => new DomainError('ملف Excel غير صالح. احفظه من جديد أو استخدم القالب.', 'Invalid Excel file. Save it again or use the template.', 'BAD_FILE');
const bigXlsx = () => new DomainError('ملف Excel أكبر من المسموح بعد فك الضغط. احذف الأوراق والأعمدة الزائدة، أو قسّمه على أكثر من ملف.', 'The Excel file is too large when uncompressed. Remove extra sheets and columns, or split it into several files.', 'FILE_TOO_LARGE');
const tooManyRows = (n: number) => new DomainError(`الحد ${n} صف في الملف. قسّمه على أكثر من ملف.`, `Max ${n} rows per file. Split it into several files.`, 'TOO_MANY_ROWS');
const tooManyCells = (rows: number, cols: number) => new DomainError(`في الملف خلايا أكثر مما يحتاجه القالب (${cols} أعمدة و${rows} صف). احذف الأعمدة والأوراق الزائدة، أو استخدم القالب.`, `The file has more cells than the template needs (${cols} columns and ${rows} rows). Remove extra columns and sheets, or use the template.`, 'TOO_MANY_CELLS');
const badEncoding = (row?: number) => new DomainError(`${row ? `الصف ${row}: ` : ''}في الملف حروف غير مقروءة (ترميز غير مدعوم). احفظه بصيغة «CSV UTF-8» أو Excel ثم ارفعه من جديد.`, `${row ? `Row ${row}: ` : ''}The file has unreadable characters (unsupported encoding). Save it as "CSV UTF-8" or Excel and upload it again.`, 'BAD_ENCODING');

type ZipEntry = { name: Buffer; flags: number; data: Buffer };
/**
 * يقرأ ملف ZIP مرة واحدة ويفك مدخلاته فعليًا مع سقف لمجموع الناتج، بدل الثقة بالأحجام المعلنة في الملف.
 * ما يخرج من هنا هو كل ما تراه مكتبة Excel (تُعطى أرشيفًا نبنيه نحن من هذه المدخلات)، فلا يبقى فرق بين ما فُحص وما يُقرأ.
 * يرفض ZIP64 والأقراص المتعددة والتشفير والطرق غير المعروفة، وأي بيانات بعد سجل النهاية أو بين الدليل المركزي وسجل النهاية.
 */
function unzipWithin(buf: Buffer, cap: number): ZipEntry[] {
  const u16 = (i: number) => buf.readUInt16LE(i), u32 = (i: number) => buf.readUInt32LE(i);
  try {
    // آخر سجل نهاية في الملف، وهو ما تقرؤه المكتبات. يجب أن ينتهي الملف عنده تمامًا
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0 || eocd + 22 > buf.length || eocd + 22 + u16(eocd + 20) !== buf.length) throw badXlsx();
    const entries = u16(eocd + 10), cdSize = u32(eocd + 12), cdStart = u32(eocd + 16);
    // قرص واحد: رقم القرص غير الصفر (ومنه 0xFFFF) هو ما يجعل المكتبة تبحث عن دليل ZIP64 آخر لم نفحصه
    if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0 || entries !== u16(eocd + 8)) throw badXlsx();
    if (entries === 0 || entries === 0xffff || entries > XLSX_MAX_ENTRIES || cdStart === 0xffffffff || cdSize === 0xffffffff) throw badXlsx();
    // الدليل المركزي ينتهي عند سجل النهاية تمامًا، فلا مكان لسجل ZIP64 أو بيانات مخفية بينهما
    if (cdStart + cdSize !== eocd || (eocd >= 20 && u32(eocd - 20) === 0x07064b50)) throw badXlsx();
    const out: ZipEntry[] = [], names = new Set<string>();
    let off = cdStart, total = 0;
    for (let k = 0; k < entries; k++) {
      if (off + 46 > eocd || u32(off) !== 0x02014b50) throw badXlsx();
      const flags = u16(off + 8), method = u16(off + 10), csize = u32(off + 20), usize = u32(off + 24), nameLen = u16(off + 28), local = u32(off + 42);
      const next = off + 46 + nameLen + u16(off + 30) + u16(off + 32);
      if (next > eocd || !nameLen || (flags & 1) !== 0 || u16(off + 34) !== 0 || (method !== 0 && method !== 8)) throw badXlsx();
      if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw badXlsx(); // حجم أو موضع محال إلى حقل ZIP64
      if (local + 30 > cdStart || u32(local) !== 0x04034b50) throw badXlsx();
      const start = local + 30 + u16(local + 26) + u16(local + 28);
      if (start + csize > cdStart) throw badXlsx();
      const name = buf.subarray(off + 46, off + 46 + nameLen), id = name.toString('latin1');
      if (names.has(id)) throw badXlsx(); // اسم مكرر: لا نعرف أي النسختين ستُقرأ
      names.add(id);
      const raw = buf.subarray(start, start + csize);
      let data: Buffer;
      if (method === 0) data = raw;
      else try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, cap - total) }); } catch (e) { throw (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? bigXlsx() : badXlsx(); }
      total += data.length;
      if (total > cap) throw bigXlsx();
      if (name[nameLen - 1] !== 0x2f) out.push({ name, flags: flags & 0x0800, data }); // المجلدات لا تُقرأ
      off = next;
    }
    if (off !== eocd) throw badXlsx(); // سجلات في الدليل أكثر من العدد المعلن
    return out;
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw badXlsx(); // قراءة خارج حدود الملف أو بيانات تالفة
  }
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const builtinCrc = (zlib as { crc32?: (data: Buffer) => number }).crc32; // غير موجودة في إصدارات Node الأقدم
const crc32 = (data: Buffer) => { if (builtinCrc) return builtinCrc(data); let c = 0xffffffff; for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** أرشيف بسيط بلا ضغط من المدخلات التي فككناها نحن، وهو الوحيد الذي تُعطاه مكتبة Excel */
function storedZip(entries: ZipEntry[]): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const crc = crc32(e.data), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(e.flags, 6); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(e.data.length, 18); h.writeUInt32LE(e.data.length, 22); h.writeUInt16LE(e.name.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(e.flags, 8); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(e.data.length, 20); c.writeUInt32LE(e.data.length, 24); c.writeUInt16LE(e.name.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, e.name, e.data); dir.push(c, e.name);
    off += 30 + e.name.length + e.data.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, ...dir, end]);
}

/** يمنع «قنبلة الضغط» والأرشيف الملتبس: يرمي خطأ واضحًا إن لم يكن الملف ZIP عاديًا يُفك كله ضمن السقف */
export function assertSafeXlsx(buf: Buffer, cap = XLSX_MAX_UNCOMPRESSED) {
  unzipWithin(buf, cap);
}

/** يعدّ وسوم XML باسم معيّن (‎<row‎ أو ‎<c‎) دون بناء أي شيء في الذاكرة، ويتوقف عند تجاوز الحد */
function countTags(data: Buffer, tag: string, limit: number): number {
  const needle = Buffer.from(`<${tag}`);
  let n = 0;
  for (let i = data.indexOf(needle); i >= 0 && n <= limit; i = data.indexOf(needle, i + needle.length)) {
    const after = data[i + needle.length];
    if (after === 0x20 || after === 0x3e || after === 0x2f || after === 0x09 || after === 0x0a || after === 0x0d) n++;
  }
  return n;
}

/** تحليل Excel ثقيل على الذاكرة والمعالج: ملف واحد في اللحظة داخل العملية، حتى لا تتراكم الملفات المتزامنة */
let xlsxTail: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const job = xlsxTail.then(fn);
  xlsxTail = job.catch(() => {});
  return job;
}

type ReadOptions = { sheet: string; cols: number; timeCols: number[]; midnightAsDay?: boolean; maxRows?: number; maxUnzipped?: number };
async function readXlsx(buf: Buffer, o: ReadOptions, maxRows: number): Promise<Table> {
  const entries = unzipWithin(buf, o.maxUnzipped ?? unzipCap(maxRows, o.cols));
  // حد الصفوف والخلايا يُفحص على XML الخام قبل أن تبني المكتبة أي خلية: ورقة بمئات آلاف الصفوف تُرفض هنا بلا كلفة
  const rowLimit = (maxRows + 1) * 2 + 1000, cellLimit = (maxRows + 1) * o.cols * 2 + 1000;
  let rowTags = 0, cellTags = 0;
  for (const e of entries) {
    if ((rowTags += countTags(e.data, 'row', rowLimit - rowTags)) > rowLimit) throw tooManyRows(maxRows);
    if ((cellTags += countTags(e.data, 'c', cellLimit - cellTags)) > cellLimit) throw tooManyCells(maxRows, o.cols);
  }
  const wb = new ExcelJS.Workbook();
  // الأسماء المعرّفة تُوسَّع خلية خلية داخل المكتبة ولا نستخدمها، فنعطّل تحميلها
  Object.defineProperty(wb.definedNames, 'model', { get: () => [], set: () => {} });
  try { await wb.xlsx.load(storedZip(entries) as unknown as ArrayBuffer, { ignoreNodes: IGNORED_NODES }); } catch { throw badXlsx(); }
  const out: Table = Object.assign([] as string[][], { lines: [] as number[] });
  const ws = wb.worksheets.find((w) => w.name === o.sheet) ?? wb.worksheets[0];
  if (!ws) return out;
  if (ws.rowCount > 1_048_576) throw badXlsx(); // رقم صف خيالي يجعل المرور على الصفوف بلا نهاية
  // لا نستعمل eachRow: تمر على كل عمود حتى آخر خلية في الصف، فخلية في آخر عمود (XFD) من كل صف تحجز المعالج ثواني كثيرة
  for (let n = 1; n <= ws.rowCount; n++) {
    const row = ws.findRow(n);
    if (!row) continue;
    let filled = false;
    for (let c = 1; c <= Math.max(o.cols, SCAN_COLS) && !filled; c++) { const x = row.findCell(c); filled = !!x && x.type !== ExcelJS.ValueType.Null; }
    if (!filled) continue;
    if (out.length > maxRows) throw tooManyRows(maxRows);
    const vals: string[] = [];
    for (let c = 1; c <= o.cols; c++) {
      const v = row.getCell(c).value;
      vals.push(v instanceof Date ? excelDate(v, o.timeCols.includes(c) && !(o.midnightAsDay && v.getTime() % 86400_000 === 0)) : cellText(v));
    }
    out.push(vals); out.lines!.push(n); // n رقم الصف في الورقة كما يراه المستخدم
  }
  return out;
}

/**
 * نص CSV من بايتاته: UTF-8 صارم (و UTF-16 إن بدأ الملف بعلامته)، ولا نلجأ إلى Windows-1256 (حفظ Excel القديم بالعربية) إلا إذا لم يكن الملف UTF-8 أصلًا.
 * ملف UTF-8 فيه بايتات تالفة قليلة لا يُعاد تفسيره بترميز آخر (يشوّه كل الأسماء بصمت)، بل يُرفض برسالة واضحة.
 */
function decodeCsv(buf: Buffer): string {
  let text: string;
  try {
    if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) text = new TextDecoder(buf[0] === 0xff ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(buf);
    else try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch {
      const loose = new TextDecoder('utf-8').decode(buf);
      let good = 0, broken = 0;
      for (let i = 0; i < loose.length; i++) { const ch = loose.charCodeAt(i); if (ch === 0xfffd) broken++; else if (ch > 0x7f) good++; }
      if (good > broken) throw badEncoding();
      text = new TextDecoder('windows-1256').decode(buf);
    }
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw badEncoding(); // ترميز لا يعرفه الخادم
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\u0000')) throw badEncoding(); // UTF-16 بلا علامة أو ملف ثنائي
  return text;
}

/** يقرأ ملف CSV أو Excel ويرجع صفوفًا نصية مع رقم كل صف في الملف. timeCols: أعمدة التاريخ والوقت؛ بقية التواريخ تُقرأ يومًا فقط. */
export async function readTable(buf: Buffer, fileName: string, o: ReadOptions = { sheet: 'orders', cols: TEMPLATE_COLUMNS.length, timeCols: [3] }): Promise<Table> {
  const lower = fileName.toLowerCase(), maxRows = o.maxRows ?? MAX_ORDER_ROWS;
  let table: Table;
  if (lower.endsWith('.csv')) table = parseCsv(decodeCsv(buf), maxRows);
  else if (lower.endsWith('.xlsx')) table = await oneAtATime(() => readXlsx(buf, o, maxRows));
  else throw new DomainError('ارفع ملف CSV أو XLSX من القالب.', 'Upload a CSV or XLSX file based on the template.');
  // حرف الاستبدال يعني أن النص تلف قبل أن يصلنا: لا نخزّن أسماء مشوّهة
  table.forEach((r, k) => { if (r.some((c) => c.includes('\ufffd'))) throw badEncoding(table.lines?.[k] ?? k + 1); });
  return table;
}
// Excel يخزن التاريخ بلا منطقة زمنية؛ نقرأ القيمة كما كُتبت
function excelDate(d: Date, withTime: boolean) {
  const iso = d.toISOString();
  return withTime ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
}

/** فاصل الأعمدة من صف العناوين: فاصلة، أو فاصلة منقوطة (إعدادات Excel الإقليمية)، أو Tab */
function csvSeparator(text: string, from: number): string {
  const n = { ',': 0, ';': 0, '\t': 0 };
  let q = false, seen = false;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') q = !q;
    else if (!q && (ch === '\n' || ch === '\r')) { if (seen) break; } else {
      if (!q && (ch === ',' || ch === ';' || ch === '\t')) n[ch]++;
      if (ch.trim() !== '') seen = true;
    }
  }
  return n[';'] > n[','] && n[';'] >= n['\t'] ? ';' : n['\t'] > n[','] ? '\t' : ',';
}
/** maxRows لا يشمل صف العناوين، ويوقف القراءة عند تجاوزه. الصفوف الفارغة تُتخطى مع بقاء رقم كل صف كما هو في الملف. */
export function parseCsv(text: string, maxRows = Infinity): Table {
  const rows: Table = Object.assign([] as string[][], { lines: [] as number[] });
  // سطر «sep=;» الذي يكتبه Excel أحيانًا في أول الملف يحدد الفاصل وليس صفًا
  const hint = /^sep=([,;\t|])(\r\n|\r|\n|$)/i.exec(text);
  let i = hint ? hint[0].length : 0, line = hint && hint[2] ? 2 : 1, start = line;
  const sep = hint ? hint[1] : csvSeparator(text, 0);
  let row: string[] = [], cur = '', q = false;
  const endRow = () => {
    row.push(cur.trim()); cur = '';
    if (row.some((c) => c !== '')) { rows.push(row); rows.lines!.push(start); }
    if (rows.length > maxRows + 1) throw tooManyRows(maxRows);
    row = [];
  };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else {
        cur += ch;
        if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) line++; // سطر داخل خلية مقتبسة
      }
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur.trim()); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      start = ++line;
    } else cur += ch;
  }
  endRow();
  return rows;
}

/** التحقق من الصفوف: الأنواع والأرقام والتواريخ والتكرار داخل الملف. القيم تُوحَّد أولًا (أرقام لاتينية، ومعرّف طلب بشكل واحد). */
export function validateRows(table: Table, periodStart: string, periodEnd: string, knownCodes: Set<string>) {
  const errors: RejectedRow[] = [];
  const rows: Parsed[] = [];
  if (!table.length) throw new DomainError('الملف فارغ.', 'The file is empty.');
  const header = table[0].map((h) => h.toLowerCase().replace(/^\ufeff/, '').trim());
  if (TEMPLATE_COLUMNS.some((c, k) => header[k] !== c)) throw new DomainError(`عناوين الأعمدة لا تطابق القالب: ${TEMPLATE_COLUMNS.join(', ')}`, `Column headers do not match the template: ${TEMPLATE_COLUMNS.join(', ')}`);
  const seen = new Set<string>();
  const daily = new Map<string, Parsed>();
  for (let k = 1; k < table.length; k++) {
    const n = table.lines?.[k] ?? k + 1; // رقم الصف في الملف نفسه، لا ترتيبه بين الصفوف غير الفارغة
    const [typeRaw, idRaw, dt, dateRaw, code, countCell] = TEMPLATE_COLUMNS.map((_, c) => cell(table[k][c]));
    const type = typeRaw.toLowerCase();
    const kind = type === 'single' ? 'SINGLE' as const : type === 'daily' ? 'DAILY' as const : null;
    const orderId = orderKey(idRaw), countRaw = countCell.replace(/^(\d+)\.0+$/, '$1');
    const atRaw = kind !== 'DAILY' ? riyadhLocalToDate(dt ?? '') : null;
    // نحفظ مندوب الصف ويومه مع سبب الرفض، حتى يقتصر أثره على السيارات المعنية
    const meta = { code: code || null, day: atRaw ? dayOf(atRaw) : kind !== 'SINGLE' && isDay(dateRaw) ? dateRaw : null, kind, ref: kind !== 'DAILY' && orderId ? orderId : null, count: kind === 'DAILY' && /^\d+$/.test(countRaw ?? '') ? Number(countRaw) : null };
    const err = (ar: string, en: string) => errors.push({ row: n, ar, en, ...meta });
    if (!code) { err('رقم المندوب فارغ.', 'driver_code is empty.'); continue; }
    if (!knownCodes.has(code)) { err(`رقم المندوب ${code} غير مسجل في المنصة.`, `driver_code ${code} is not registered.`); continue; }
    if (type === 'single') {
      if (!orderId) { err('معرّف الطلب مطلوب للطلب المفرد.', 'order_id is required for single orders.'); continue; }
      if (orderId.length > 80) { err('معرّف الطلب أطول من 80 حرفًا.', 'order_id is longer than 80 characters.'); continue; }
      // Excel يحوّل الرقم الطويل إلى صيغة علمية فتضيع خاناته، وتصير طلبات مختلفة معرّفًا واحدًا
      if (/^\d(\.\d+)?E\+\d+$/.test(orderId)) { err(`معرّف الطلب ${idRaw} مكتوب بصيغة علمية، أي أن Excel حوّله إلى رقم وضاعت خاناته. نسّق العمود كنص وأعد التصدير.`, `order_id ${idRaw} is in scientific notation: Excel turned it into a number and digits were lost. Format the column as text and export again.`); continue; }
      const at = riyadhLocalToDate(dt);
      if (!at) { err('وقت الطلب غير صحيح. الصيغة: YYYY-MM-DD HH:mm', 'Invalid order_datetime. Format: YYYY-MM-DD HH:mm'); continue; }
      const day = dayOf(at);
      if (day < periodStart || day > periodEnd) { err('وقت الطلب خارج فترة التقرير.', 'Order time is outside the report period.'); continue; }
      const key = `S:${orderId}`;
      if (seen.has(key)) { err(`الطلب ${orderId} مكرر داخل الملف.`, `Order ${orderId} is duplicated in the file.`); continue; }
      seen.add(key);
      rows.push({ row: n, kind: 'SINGLE', orderRef: orderId, rawRef: (table[k][1] ?? '').trim(), orderAt: at, day, driverCode: code, count: 1 });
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

/** مصادر التقارير المعتمدة للشركة، الأحدث استعمالًا أولًا. تُعرض اقتراحات في نموذج الرفع حتى لا يُكتب المصدر نفسه بصيغ مختلفة. */
export async function orderSources(cid: number, db: Tx = prisma, except = 0) {
  const g = await db.orderImport.groupBy({ by: ['sourceName'], where: { companyId: cid, status: 'COMMITTED', id: { not: except } }, _min: { id: true }, _max: { id: true } });
  return g.map((x) => ({ name: x.sourceName, first: x._min.id ?? 0, last: x._max.id ?? 0 })).sort((a, b) => b.last - a.last);
}
/**
 * الاسم الذي يُخزَّن للمصدر، وكل الأسماء المعتمدة التي تعني المصدر نفسه.
 * المصدر المسجل سابقًا بكتابة أخرى (حالة أحرف، مسافات، همزة) يبقى باسمه المسجل كما هو، فلا تُعدَّل بيانات قائمة.
 */
async function resolveSource(db: Tx, cid: number, raw: string, except = 0) {
  const name = cleanSource(raw), key = sourceKey(name);
  if (!key || name.length > 60) throw new DomainError('اكتب اسم مصدر التقرير (مثل: تطبيق التوصيل)، حتى 60 حرفًا.', 'Enter the report source name (up to 60 characters).');
  const same = (await orderSources(cid, db, except)).filter((s) => sourceKey(s.name) === key).sort((a, b) => a.first - b.first).map((s) => s.name);
  return { name: same[0] ?? name, same: same.length ? same : [name] };
}

const rowKey = (r: { kind: string; orderRef: string | null; day: string; driverCode: string }) => (r.kind === 'SINGLE' ? `S:${r.orderRef}` : `D:${r.day}:${r.driverCode}`);
const when = (d: Date | null, seconds = false) => (d ? toRiyadhLocalInput(d).replace('T', ' ') + (seconds ? `:${String(d.getUTCSeconds()).padStart(2, '0')}` : '') : '?');
const minuteOf = (d: Date) => Math.floor(d.getTime() / 60_000);
/** الوقت نفسه. خلية تاريخ في Excel تُقرأ بلا ثوانٍ وCSV يحفظها، فالدقيقة تكفي إذا كان أحدهما بلا ثوانٍ */
const sameTime = (a: Date, b: Date) => a.getTime() === b.getTime() || (minuteOf(a) === minuteOf(b) && (a.getTime() % 60_000 === 0 || b.getTime() % 60_000 === 0));
/**
 * يقارن صفوفًا صالحة بما هو معتمد الآن. يُستعمل عند المعاينة، ويُعاد داخل معاملة الاعتماد لأن البيانات قد تتغير بينهما.
 * - المصدر نفسه (same: كل كتاباته): المطابق تمامًا مكرر لا يُضاف ولا يضر. المخالف (عدد آخر لليوم، أو مندوب أو وقت آخر للطلب) خطأ يذكر القيمتين، لأن أحدهما خاطئ ولا نختار.
 *   ويُرجع أيضًا في replace: يستطيع المستخدم أن يستبدل به المعتمد بقرار صريح عند الاعتماد.
 * - مصدر آخر: المندوب واليوم نفسه، أو الطلب نفسه برقمه، يُعرض تقاطعًا يحتاج تأكيدًا صريحًا، فقد يكون التقرير نفسه كُتب مصدره باسم آخر.
 */
async function findClashes(db: Tx, cid: number, same: string[], rows: Parsed[], from: string, to: string) {
  const select = { id: true, kind: true, sourceName: true, orderRef: true, orderAt: true, day: true, driverCode: true, count: true } as const;
  type Stored = Prisma.OrderRowGetPayload<{ select: typeof select }>;
  const got = new Map<number, Stored>();
  for (const x of await db.orderRow.findMany({ where: { companyId: cid, committed: true, day: { gte: from, lte: to } }, select })) got.set(x.id, x);
  // الطلب نفسه قد يكون مستوردًا في فترة أخرى. المعرّف يُبحث عنه موحّدًا وكما كُتب في الملف (صفوف قديمة خُزّنت قبل التوحيد)
  const refs = [...new Set(rows.flatMap((r) => (r.kind === 'SINGLE' ? [r.orderRef!, r.orderRef!.toLowerCase(), ...(r.rawRef ? [r.rawRef] : [])] : [])))];
  // الفهرس مذكور صراحةً: Prisma يمرر committed و kind كمتغيرات فلا يستطيع SQLite استعمال الفهرس الجزئي، ويمسح كل طلبات الشركة لكل دفعة أرقام.
  // مع 200 ألف طلب مخزن كانت المعاينة تأخذ أكثر من دقيقة والاعتماد يتجاوز مهلته. ux_order_single مضمون: فحص الإقلاع يمنع التشغيل بدونه.
  const sources = refs.length ? (await orderSources(cid, db)).map((x) => x.name) : [], qs = (a: unknown[]) => a.map(() => '?').join(',');
  const ids: number[] = [];
  if (sources.length) for (let i = 0; i < refs.length; i += 900) {
    const part = refs.slice(i, i + 900);
    for (const x of await db.$queryRawUnsafe<{ id: number | bigint }[]>(`SELECT "id" FROM "OrderRow" INDEXED BY "ux_order_single" WHERE "companyId" = ? AND "sourceName" IN (${qs(sources)}) AND "orderRef" IN (${qs(part)}) AND "committed" = 1 AND "kind" = 'SINGLE'`, cid, ...sources, ...part)) if (!got.has(Number(x.id))) ids.push(Number(x.id));
  }
  for (let i = 0; i < ids.length; i += 900) for (const x of await db.orderRow.findMany({ where: { id: { in: ids.slice(i, i + 900) } }, select })) got.set(x.id, x);
  const mine = (x: Stored) => same.includes(x.sourceName);
  const byRef = new Map<string, Stored[]>(), byDay = new Map<string, Stored[]>();
  const put = (m: Map<string, Stored[]>, k: string, x: Stored) => { (m.get(k) ?? m.set(k, []).get(k)!).push(x); };
  for (const x of got.values()) {
    if (x.kind === 'SINGLE' && x.orderRef) put(byRef, orderKey(x.orderRef), x);
    put(byDay, `${x.day}:${x.driverCode}`, x);
  }
  const ok: Parsed[] = [], errors: RejectedRow[] = [], conflicts: RowError[] = [], other: OtherSourceRow[] = [], replace: ReplaceRow[] = [];
  const iso = (x: Date | null) => x?.toISOString() ?? null;
  const canReplace = (r: Parsed, old: Stored[]) => replace.push({ row: r.row, kind: r.kind, orderRef: r.orderRef, ...(r.rawRef ? { rawRef: r.rawRef } : {}), orderAt: iso(r.orderAt), day: r.day, driverCode: r.driverCode, count: r.count, old: old.map((x) => ({ id: x.id, orderAt: iso(x.orderAt), day: x.day, driverCode: x.driverCode, count: x.count })).sort((a, b) => a.id - b.id) });
  for (const r of rows) {
    const here = byDay.get(`${r.day}:${r.driverCode}`) ?? [], c = r.driverCode, d = r.day;
    const meta = { code: c, day: d, kind: r.kind, ref: r.orderRef, count: r.kind === 'DAILY' ? r.count : null };
    // كل المصادر المتقاطعة بمجاميعها، لا أولها فقط: الاعتماد يقارنها بما رآه المستخدم
    const far = (list: Stored[]) => {
      const by = new Map<string, { source: string; n: number; daily: boolean }>();
      for (const x of list) { const k = `${x.sourceName}|${x.kind}`, cur = by.get(k) ?? { source: x.sourceName, n: 0, daily: x.kind === 'DAILY' }; cur.n += x.count; by.set(k, cur); }
      other.push({ row: r.row, key: rowKey(r), kind: r.kind, ref: r.orderRef, day: d, driver: c, by: [...by.entries()].sort((p, q) => (p[0] < q[0] ? -1 : 1)).map((e) => e[1]) });
    };
    if (r.kind === 'SINGLE') {
      const twins = byRef.get(r.orderRef!) ?? [], olds = twins.filter(mine), old = olds[0];
      if (olds.some((x) => x.driverCode === c && !!x.orderAt && sameTime(x.orderAt, r.orderAt!))) { conflicts.push({ row: r.row, ar: `الطلب ${r.orderRef} مستورد مسبقًا من نفس المصدر.`, en: `Order ${r.orderRef} already imported from this source.` }); continue; }
      if (old) {
        // المندوب نفسه بوقت آخر: لا نحفظ المرجع مع الرفض، وإلا عُدّ الصف المعتمد المخالف بديلًا له وسقط أثره
        // لا يُعرض الاستبدال إن كان ينقل الطلب إلى يوم له إجمالي يومي، أو يجعله نسخة من طلب في مصدر آخر (يُحسب مرتين)
        const moved = old.driverCode !== c || old.day !== d;
        if (!moved || (!here.some((x) => x.kind === 'DAILY') && !twins.some((x) => !mine(x) && (x.driverCode === c || x.day === d)))) canReplace(r, olds);
        const sec = !!old.orderAt && minuteOf(old.orderAt) === minuteOf(r.orderAt!);
        errors.push({ row: r.row, ar: `الطلب ${r.orderRef} مستورد مسبقًا من نفس المصدر بقيم مختلفة: المسجل للمندوب ${old.driverCode} في ${when(old.orderAt, sec)}، وفي الملف للمندوب ${c} في ${when(r.orderAt, sec)}. لم يتغير المسجل.`, en: `Order ${r.orderRef} was already imported from this source with different values: stored for ${old.driverCode} at ${when(old.orderAt, sec)}, in the file for ${c} at ${when(r.orderAt, sec)}. The stored order was not changed.`, ...meta, ref: old.driverCode === c ? null : r.orderRef });
        continue;
      }
      if (here.some((x) => mine(x) && x.kind === 'DAILY')) { conflicts.push({ row: r.row, ar: `الطلب ${r.orderRef} في يوم له إجمالي يومي مستورد للمندوب ${c}.`, en: `Order ${r.orderRef} falls on a day that already has a daily total for ${c}.` }); continue; }
      // رقم الطلب وحده قد يتكرر بين تطبيقين؛ نعدّه الطلب نفسه إذا كان للمندوب نفسه أو في اليوم نفسه
      const twin = twins.filter((x) => !mine(x) && (x.driverCode === c || x.day === d)), total = here.filter((x) => !mine(x) && x.kind === 'DAILY');
      if (twin.length + total.length) far([...twin, ...total]);
    } else {
      if (here.some((x) => mine(x) && x.kind === 'SINGLE')) { errors.push({ row: r.row, ar: `للمندوب ${c} طلبات مفردة مستوردة في ${d}، فلا يُضاف إجمالي يومي فوقها.`, en: `${c} already has single orders on ${d}; a daily total cannot be added on top.`, ...meta }); continue; }
      const old = here.filter((x) => mine(x) && x.kind === 'DAILY');
      if (old.length && old.every((x) => x.count === r.count)) { conflicts.push({ row: r.row, ar: `إجمالي ${c} ليوم ${d} مستورد مسبقًا من نفس المصدر.`, en: `Daily total for ${c} on ${d} already imported.` }); continue; }
      if (old.length) {
        const was = [...new Set(old.map((x) => x.count))].join(' / ');
        canReplace(r, old);
        errors.push({ row: r.row, ar: `إجمالي ${c} ليوم ${d} مستورد مسبقًا من نفس المصدر بعدد مختلف: المسجل ${was}، وفي الملف ${r.count}. لم يتغير المسجل.`, en: `Daily total for ${c} on ${d} was already imported from this source with a different count: stored ${was}, in the file ${r.count}. The stored total was not changed.`, ...meta });
        continue;
      }
      const others = here.filter((x) => !mine(x));
      if (others.length) far(others);
    }
    ok.push(r);
  }
  return { ok, errors, conflicts, other, replace };
}

const NO_ISSUES = JSON.stringify({ errors: [], conflicts: [] });
/**
 * يلغي دفعات معاينة ويحذف صفوفها غير المعتمدة في المعاملة نفسها (لا تبقى صفوف ميتة تكبر بها القاعدة والنسخ الاحتياطية).
 * وينظّف معها ما تركته دفعات أُلغيت قبل هذا التصحيح.
 */
async function dropPreviews(tx: Tx, cid: number, where: Prisma.OrderImportWhereInput) {
  const ids = (await tx.orderImport.findMany({ where: { ...where, companyId: cid, status: 'PREVIEW' }, select: { id: true } })).map((x) => x.id);
  if (ids.length) {
    await tx.orderRow.deleteMany({ where: { importId: { in: ids }, committed: false } });
    await tx.orderImport.updateMany({ where: { id: { in: ids }, status: 'PREVIEW' }, data: { status: 'DISCARDED', errors: NO_ISSUES } });
  }
  await tx.orderRow.deleteMany({ where: { companyId: cid, committed: false, import: { status: 'DISCARDED' } } });
}

/** معاينة تُركت أسبوعًا بلا اعتماد لا يُعوَّل عليها، وإعادة رفع الملف تعيدها */
const STALE_PREVIEW_MS = 7 * 86400_000;
/** المعاينة: تحفظ دفعة غير معتمدة، مع التعارضات وحالة المطابقة */
export async function previewImport(ctx: Ctx, input: { sourceName: string; periodStart: string; periodEnd: string; fileName: string; buf: Buffer }) {
  requirePerm(ctx, 'orders.import');
  const cid = ctx.user.companyId;
  const src = await resolveSource(prisma, cid, input.sourceName), sourceName = src.name;
  if (!isDay(input.periodStart) || !isDay(input.periodEnd) || input.periodStart > input.periodEnd) throw new DomainError('فترة التقرير غير صحيحة.', 'Invalid report period.');
  if (input.periodEnd > todayRiyadh()) throw new DomainError('نهاية فترة التقرير في المستقبل. اختر آخر يوم يغطيه التقرير فعلًا.', 'The report period ends in the future. Choose the last day the report actually covers.');
  if (input.buf.length > MAX_ORDER_BYTES) throw new DomainError('حجم الملف أكبر من المسموح.', 'The file is too large.');
  const hash = createHash('sha256').update(input.buf).digest('hex');
  const same = await prisma.orderImport.findMany({ where: { companyId: cid, fileHash: { startsWith: hash }, status: 'COMMITTED' }, orderBy: { id: 'asc' } });
  const dupFile = same.at(-1);
  // ملف سبق وفيه صفوف مرفوضة يُقبل ثانية (مثلًا بعد تسجيل مندوب كان ناقصًا)؛ صفوفه المستوردة سابقًا تُعلَّم مكررة ولا تُضاف
  const fileHash = same.length ? `${hash}:${same.length + 1}` : hash;
  // وكذلك ملف حلّت محل صفوفه قيم دفعة لاحقة: إعادة رفعه هي طريق استرجاع قيمه
  if (dupFile && dupFile.errorRows === 0 && (await prisma.orderRow.count({ where: { importId: dupFile.id, committed: true } })) >= dupFile.validRows) throw new DomainError(`هذا الملف مستورد مسبقًا (دفعة رقم ${dupFile.id}).`, `This file was already imported (batch ${dupFile.id}).`, 'DUPLICATE');
  const table = await readTable(input.buf, input.fileName);
  if (table.length > MAX_ORDER_ROWS + 1) throw tooManyRows(MAX_ORDER_ROWS);
  const drivers = await prisma.user.findMany({ where: { companyId: cid, driverCode: { not: null } }, select: { id: true, driverCode: true } });
  const checked = validateRows(table, input.periodStart, input.periodEnd, new Set(drivers.map((d) => d.driverCode!)));
  // تعارض مع ما سبق استيراده، من المصدر نفسه أو من غيره
  const found = await findClashes(prisma, cid, src.same, checked.rows, input.periodStart, input.periodEnd);
  const ok = found.ok, errors = [...checked.errors, ...found.errors], conflicts = found.conflicts;
  const spans = await loadSpans(cid, undefined, { from: input.periodStart, to: input.periodEnd });
  const byCode = new Map(drivers.map((d) => [d.driverCode!, d.id]));
  const batch = await prisma.$transaction(async (tx) => {
    await dropPreviews(tx, cid, { OR: [{ createdById: ctx.user.id }, { createdAt: { lt: new Date(Date.now() - STALE_PREVIEW_MS) } }] });
    const b = await tx.orderImport.create({
      data: {
        companyId: cid, sourceName, fileName: input.fileName.slice(0, 120), fileHash, periodStart: input.periodStart, periodEnd: input.periodEnd, status: 'PREVIEW',
        totalRows: table.length - 1, validRows: ok.length, errorRows: errors.length, conflictRows: conflicts.length, errors: JSON.stringify({ errors, conflicts, otherSource: found.other, replace: found.replace }), createdById: ctx.user.id,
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
  }, { timeout: 60_000 });
  return batch.id;
}

type Notes = { errors: RejectedRow[]; conflicts: RowError[]; otherSource?: OtherSourceRow[]; replace?: ReplaceRow[]; replaced?: ReplaceRow[] };
const notesList = <K extends 'otherSource' | 'replace' | 'replaced'>(json: string, key: K): NonNullable<Notes[K]> => {
  try { const v = (JSON.parse(json) as Notes)[key]; return (Array.isArray(v) ? v : []) as NonNullable<Notes[K]>; } catch { return [] as unknown as NonNullable<Notes[K]>; }
};
/** الصفوف التي عُرض تقاطعها مع مصدر آخر في المعاينة */
export const otherSourceRows = (errorsJson: string) => notesList(errorsJson, 'otherSource');
/** صفوف مرفوضة تخالف قيمة معتمدة ويمكن أن تحل محلها عند الاعتماد */
export const replaceableRows = (errorsJson: string) => notesList(errorsJson, 'replace');
/** صفوف حلّت محل قيم معتمدة سابقًا عند اعتماد الدفعة */
export const replacedRows = (errorsJson: string) => notesList(errorsJson, 'replaced');

export type CommitOptions = {
  /** يؤكد أن الصفوف المتقاطعة مع مصدر آخر طلبات مختلفة تُضاف */
  confirmOtherSource?: boolean;
  /** يستبدل القيم المعتمدة المخالفة بقيم هذا الملف، مع حفظ القيمتين في سجل النشاط */
  replaceStored?: boolean;
};
/**
 * الاعتماد. acceptRejected: يقبل ألا تُستورد الصفوف المرفوضة والمكررة.
 * التعارضات تُعاد فحصها داخل المعاملة مقابل ما هو معتمد الآن: إن تغيّرت البيانات منذ المعاينة يُرفض الاعتماد كله وتبقى الدفعة معاينة.
 */
export async function commitImport(ctx: Ctx, batchId: number, acceptRejected: boolean, o: CommitOptions = {}) {
  requirePerm(ctx, 'orders.import');
  const cid = ctx.user.companyId;
  const b = await prisma.orderImport.findFirst({ where: { id: batchId, companyId: cid } });
  if (!b) throw new NotFoundError();
  if (b.status !== 'PREVIEW') throw new DomainError('هذه الدفعة ليست في المعاينة.', 'This batch is not in preview.');
  const canSwap = replaceableRows(b.errors), swap = o.replaceStored ? canSwap : [];
  if (b.validRows + swap.length === 0) throw canSwap.length
    ? new DomainError('لا توجد صفوف جديدة في الملف. فيه قيم تخالف المعتمد: أكّد استبدال المعتمد بها، أو ألغِ المعاينة.', 'The file has no new rows. It has values that differ from the imported ones: confirm replacing them, or discard the preview.')
    : new DomainError('لا توجد صفوف صالحة للاستيراد.', 'No valid rows to import.');
  if (b.errorRows - swap.length + b.conflictRows > 0 && !acceptRejected) throw new DomainError('في الملف صفوف مرفوضة أو متعارضة. صحّحها وأعد الرفع، أو أكّد استيراد الصفوف الصالحة فقط.', 'The file has rejected or conflicting rows. Fix and re-upload, or confirm importing valid rows only.');
  const shown = otherSourceRows(b.errors);
  if (shown.length && !o.confirmOtherSource) throw new DomainError('في الدفعة صفوف لها طلبات مستوردة من مصدر آخر (المندوب واليوم نفسه، أو رقم الطلب نفسه). إن كان هذا التقرير نفسه فألغِ المعاينة وأعد الرفع باسم المصدر المسجل. وإن كانت طلبات مختلفة فأكّد إضافتها صراحةً.', 'Some rows already have orders imported from another source (same driver and day, or same order ID). If this is the same report, discard the preview and upload it under the registered source name. If they are different orders, confirm adding them explicitly.', 'CONFIRM_SOURCE');
  const changed = () => new DomainError('تغيّرت بيانات الطلبات منذ المعاينة: استُوردت صفوف تتعارض مع هذه الدفعة. ألغِ المعاينة وأعد رفع الملف لمراجعتها.', 'Order data changed since the preview: rows that conflict with this batch were imported. Discard the preview and upload the file again to review it.', 'CONFLICT');
  try {
    await prisma.$transaction(async (tx) => {
      const r = await tx.orderImport.updateMany({ where: { id: b.id, status: 'PREVIEW' }, data: { status: 'COMMITTED', committedAt: new Date() } });
      if (r.count !== 1) throw new DomainError('تم التعامل مع الدفعة.', 'Batch already handled.', 'CONFLICT');
      // قد يكون المصدر نفسه اعتُمد بكتابة أخرى بعد المعاينة: الاسم المعتمد قبل هذه الدفعة هو الباقي
      const src = await resolveSource(tx, cid, b.sourceName, b.id);
      const mine = await tx.orderRow.findMany({ where: { importId: b.id, committed: false }, select: { kind: true, orderRef: true, orderAt: true, day: true, driverCode: true, count: true } });
      if (mine.length !== b.validRows) throw changed();
      const now = await findClashes(tx, cid, src.same, mine.map((x) => ({ ...x, row: 0, kind: x.kind as Parsed['kind'] })), b.periodStart, b.periodEnd);
      const known = new Map(shown.map((x) => [x.key, JSON.stringify(x.by)]));
      if (now.errors.length || now.conflicts.length || now.other.some((x) => known.get(x.key) !== JSON.stringify(x.by))) throw changed();
      if (swap.length) {
        // لا نستبدل إلا القيمة التي رآها المستخدم في المعاينة
        const again = await findClashes(tx, cid, src.same, swap.map(({ old: _, ...x }) => ({ ...x, orderAt: x.orderAt ? new Date(x.orderAt) : null })), b.periodStart, b.periodEnd);
        const seen = new Map(again.replace.map((x) => [x.row, JSON.stringify(x.old)]));
        if (swap.some((x) => seen.get(x.row) !== JSON.stringify(x.old))) throw changed();
        const ids = swap.flatMap((x) => x.old.map((y) => y.id));
        for (let i = 0; i < ids.length; i += 900) await tx.orderRow.deleteMany({ where: { id: { in: ids.slice(i, i + 900) }, companyId: cid } });
        await tx.orderRow.createMany({ data: swap.map((x) => ({ companyId: cid, importId: b.id, kind: x.kind, sourceName: src.name, orderRef: x.orderRef, orderAt: x.orderAt ? new Date(x.orderAt) : null, day: x.day, driverCode: x.driverCode, count: x.count, committed: true })) });
        for (let i = 0; i < swap.length; i += 200) {
          const part = swap.slice(i, i + 200), brief = (x: { orderAt: string | null; day: string; driverCode: string; count: number }) => ({ driver: x.driverCode, day: x.day, at: x.orderAt ?? undefined, count: x.count });
          await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'orders.replace', entity: 'order_import', entityId: b.id, before: part.flatMap((x) => x.old.map((y) => ({ ref: x.orderRef ?? undefined, ...brief(y) }))), after: part.map((x) => ({ ref: x.orderRef ?? undefined, ...brief(x) })) });
        }
      }
      await tx.orderRow.updateMany({ where: { importId: b.id, committed: false }, data: { committed: true, sourceName: src.name } });
      const notes = JSON.parse(b.errors) as Notes, done = new Set(swap.map((x) => x.row)), errors = notes.errors.filter((e) => !done.has(e.row));
      await tx.orderImport.update({ where: { id: b.id }, data: { sourceName: src.name, validRows: b.validRows + swap.length, errorRows: b.errorRows - swap.length, errors: JSON.stringify({ ...notes, errors, replace: undefined, replaced: swap.length ? swap : undefined }) } });
      await tx.dataSource.updateMany({ where: { companyId: cid, key: 'orders' }, data: { lastSyncAt: new Date(), note: src.name } });
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'orders.import', entity: 'order_import', entityId: b.id, after: { source: src.name, period: `${b.periodStart}..${b.periodEnd}`, rows: b.validRows + swap.length, rejected: b.errorRows - swap.length, conflicts: b.conflictRows, replaced: swap.length, otherSourceConfirmed: shown.length } });
    }, { timeout: 60_000 });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('تعارض: بعض الصفوف استوردت في دفعة أخرى للتو. أعد المعاينة.', 'Conflict: some rows were just imported in another batch. Preview again.', 'CONFLICT');
    throw e;
  }
}

export async function discardImport(ctx: Ctx, batchId: number) {
  requirePerm(ctx, 'orders.import');
  await prisma.$transaction((tx) => dropPreviews(tx, ctx.user.companyId, { id: batchId }), { timeout: 60_000 });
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
