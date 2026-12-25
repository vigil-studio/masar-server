import 'server-only';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import type { Report, Cell, Col } from './reports';
import type { Locale } from '@/lib/i18n';
import { fmtDay } from '@/lib/i18n';
import { fmtSar } from '@/lib/money';

/** يمنع حقن الصيغ في Excel: أي نص يبدأ بـ = + - @ أو Tab/CR يُسبق بعلامة اقتباس */
export function safeText(v: string) {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}
const periodText = (r: Report, locale: Locale) => (r.asOf ? `${locale === 'ar' ? 'حتى تاريخ' : 'As of'}: ${fmtDay(r.asOf, locale)}` : `${locale === 'ar' ? 'الفترة' : 'Period'}: ${fmtDay(r.from, locale)} – ${fmtDay(r.to, locale)}`);
export type ExportMeta = { company: string; by: string; at: string; isDemo: boolean };
function cellValue(c: Cell, col: Col): string | number | null {
  if (c == null) return null;
  if (col.kind === 'sar' && typeof c === 'number') return c / 100;
  if (typeof c === 'number') return c;
  return safeText(String(c));
}

export async function reportToXlsx(r: Report, locale: Locale, meta: ExportMeta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'MASAR by VIGIL';
  const ws = wb.addWorksheet(r.type, { views: [{ rightToLeft: locale === 'ar', state: 'frozen', ySplit: 5 }] });
  ws.addRow([safeText(r.title)]).font = { bold: true, size: 14 };
  ws.addRow([safeText(`${meta.company}`)]);
  ws.addRow([safeText(`${periodText(r, locale)} · ${locale === 'ar' ? 'أُعدّ بواسطة' : 'Prepared by'} ${meta.by} · ${meta.at}`)]);
  ws.addRow([meta.isDemo ? (locale === 'ar' ? 'بيانات تجريبية مصطنعة — ليست بيانات حقيقية' : 'Synthetic demo data — not real data') : '']).font = { color: { argb: 'FFC2330E' }, bold: true };
  const head = ws.addRow(r.columns.map((c) => c.label + (c.kind === 'sar' ? (locale === 'ar' ? ' (ر.س)' : ' (SAR)') : '')));
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B0B0D' } }; c.alignment = { wrapText: true, vertical: 'middle' }; });
  for (const row of r.rows) ws.addRow(row.map((c, i) => cellValue(c, r.columns[i])));
  if (r.totals) { const tr = ws.addRow(r.totals.map((c, i) => cellValue(c, r.columns[i]))); tr.font = { bold: true }; }
  r.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.kind === 'text' ? Math.min(34, Math.max(12, c.label.length + 4)) : 16;
    if (c.kind === 'sar') col.numFmt = '#,##0.00';
    if (c.kind === 'int' || c.kind === 'hours') col.numFmt = '#,##0';
  });
  ws.addRow([]);
  for (const n of r.notes) ws.addRow([safeText(n)]).font = { italic: true, color: { argb: 'FF5B5B66' } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function font(file: string) {
  const p = path.join(process.cwd(), 'node_modules', '@fontsource', file.startsWith('ibm-plex-sans-arabic') ? 'ibm-plex-sans-arabic' : 'ibm-plex-sans', 'files', file);
  return existsSync(p) ? `url(data:font/woff2;base64,${readFileSync(p).toString('base64')}) format('woff2')` : 'local(Arial)';
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function reportHtml(r: Report, locale: Locale, meta: ExportMeta) {
  const fmt = (c: Cell, col: Col) => (c == null ? '—' : col.kind === 'sar' && typeof c === 'number' ? fmtSar(c, locale, false) : typeof c === 'number' ? c.toLocaleString('en-US') : esc(String(c)));
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>
@font-face{font-family:Plex;font-weight:400;src:${font('ibm-plex-sans-arabic-arabic-400-normal.woff2')};unicode-range:U+0600-06FF,U+0750-077F,U+FB50-FDFF,U+FE70-FEFF,U+200C-200E}
@font-face{font-family:Plex;font-weight:700;src:${font('ibm-plex-sans-arabic-arabic-700-normal.woff2')};unicode-range:U+0600-06FF,U+0750-077F,U+FB50-FDFF,U+FE70-FEFF,U+200C-200E}
@font-face{font-family:Plex;font-weight:400;src:${font('ibm-plex-sans-latin-400-normal.woff2')};unicode-range:U+0000-00FF,U+2000-206F,U+20AC}
@font-face{font-family:Plex;font-weight:700;src:${font('ibm-plex-sans-latin-700-normal.woff2')};unicode-range:U+0000-00FF,U+2000-206F,U+20AC}
@page{size:A4 landscape;margin:14mm 10mm}
body{font-family:Plex,sans-serif;color:#0B0B0D;font-size:10px;margin:0}
header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #FF4A1C;padding-bottom:8px;margin-bottom:10px}
h1{font-size:18px;margin:0}.brand{font-weight:700}.brand i{display:inline-block;width:9px;height:9px;background:#FF4A1C;border-radius:50%;margin-inline-end:5px}
.meta{color:#5b5b66;font-size:9.5px}.demo{color:#c2330e;font-weight:700}
table{width:100%;border-collapse:collapse}th{background:#0B0B0D;color:#fff;font-weight:700;text-align:start;padding:5px 6px;font-size:9px}
td{padding:4px 6px;border-bottom:1px solid #e0d9c6}td.n{text-align:end;font-variant-numeric:tabular-nums;white-space:nowrap}
tr:nth-child(even) td{background:#faf8f2}tfoot td{font-weight:700;border-top:2px solid #0B0B0D;background:#F2EEE3}
.notes{margin-top:10px;color:#5b5b66;font-size:9px}thead{display:table-header-group}tr{page-break-inside:avoid}
</style></head><body>
<header><div><div class="brand"><i></i>${locale === 'ar' ? 'مسار' : 'MASAR'} · MASAR by VIGIL</div><h1>${esc(r.title)}</h1>
<div class="meta">${esc(meta.company)} · ${periodText(r, locale)}</div></div>
<div class="meta" style="text-align:end">${locale === 'ar' ? 'أُعدّ بواسطة' : 'Prepared by'} ${esc(meta.by)}<br>${esc(meta.at)}${meta.isDemo ? `<br><span class="demo">${locale === 'ar' ? 'بيانات تجريبية مصطنعة' : 'Synthetic demo data'}</span>` : ''}</div></header>
<table><thead><tr>${r.columns.map((c) => `<th>${esc(c.label)}${c.kind === 'sar' ? (locale === 'ar' ? ' (ر.س)' : ' (SAR)') : ''}</th>`).join('')}</tr></thead>
<tbody>${r.rows.length ? r.rows.map((row) => `<tr>${row.map((c, i) => `<td class="${r.columns[i].kind === 'text' ? '' : 'n'}">${fmt(c, r.columns[i])}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${r.columns.length}">${locale === 'ar' ? 'لا توجد بيانات في هذه الفترة' : 'No data in this period'}</td></tr>`}</tbody>
${r.totals ? `<tfoot><tr>${r.totals.map((c, i) => `<td class="${r.columns[i].kind === 'text' ? '' : 'n'}">${c === '' ? '' : fmt(c, r.columns[i])}</td>`).join('')}</tr></tfoot>` : ''}
</table><div class="notes">${r.notes.map((n) => `<div>• ${esc(n)}</div>`).join('')}</div></body></html>`;
}

/** لا متصفح يمكن تشغيله. causes: سبب كل محاولة، لسجل الخادم */
export class PdfBrowserError extends Error { constructor(public causes: string[]) { super('PDF_BROWSER_UNAVAILABLE'); } }

/** PDF عبر متصفح Chromium/Edge المثبت محليًا (playwright-core). لا خدمات خارجية. */
export async function htmlToPdf(html: string) {
  const { chromium } = await import('playwright-core');
  const tries: [string, () => Promise<import('playwright-core').Browser>][] = [
    ...(process.env.CHROME_PATH ? [['CHROME_PATH', () => chromium.launch({ executablePath: process.env.CHROME_PATH })] as [string, () => Promise<import('playwright-core').Browser>]] : []),
    ['msedge', () => chromium.launch({ channel: 'msedge' })],
    ['chrome', () => chromium.launch({ channel: 'chrome' })],
    ['bundled', () => chromium.launch()], // نسخة playwright المثبتة إن وُجدت، بمسارها على أي نظام
  ];
  let browser = null;
  const causes: string[] = [];
  for (const [name, launch] of tries) { try { browser = await launch(); break; } catch (e) { causes.push(`${name}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`); } }
  if (!browser) throw new PdfBrowserError(causes);
  try {
    const page = await browser.newPage();
    await page.route('**/*', (r) => (r.request().url().startsWith('data:') || r.request().url() === 'about:blank' ? r.continue() : r.abort()));
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    return Buffer.from(await page.pdf({ format: 'A4', landscape: true, printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '10mm', right: '10mm' } }));
  } finally {
    await browser.close();
  }
}
