/**
 * أدوات مشتركة لسكربتات التشغيل (نسخ، استعادة، إعادة تهيئة، ترحيل): المسارات، وفحص القاعدة، وكشف الاستخدام، والمساحة، والتبديل بتراجع.
 * القاعدة في كل السكربتات: لا شيء يُستبدل قبل أن يكتمل بديله ويُفحص، ولا شيء يُحذف من البيانات الحالية: القديم يُنقل إلى مجلد النسخ.
 */
import './_env';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { applyGuardIndexes, assertGuardIndexes, notSqlite, runningServer, sqliteFile } from '../src/lib/env-check';

/** خطأ متوقع برسالة للمشغّل بالعربية والإنجليزية. غيره خطأ برمجي يُطبع كاملًا. */
export class OpsError extends Error {
  constructor(public ar: string, public en: string) { super(`${ar}\n${en}`); }
}
export const say = (ar: string, en: string) => console.log(`${ar}\n${en}`);
export const warn = (ar: string, en: string) => console.warn(`! ${ar}\n! ${en}`);
/** يشغّل السكربت ويطبع خطأه بوضوح وينهي العملية برمز فشل. */
export function run(main: () => Promise<void>) {
  main().catch((e) => {
    if (e instanceof OpsError) console.error(`✗ ${e.ar}\n✗ ${e.en}`); else console.error(e);
    process.exit(1);
  });
}
export const short = (e: unknown) => e instanceof OpsError ? e.en : String((e as { meta?: { message?: string } })?.meta?.message ?? (e as Error)?.message ?? e).replace(/\s+/g, ' ').trim().slice(0, 300);
export const flagValue = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3).trim();
/** يرفض أي خيار غير معروف: خطأ إملائي في خيار أمان لا يجوز أن يمرّ بصمت. */
export function checkFlags(known: string[]) {
  const bad = process.argv.slice(2).filter((a) => a.startsWith('--') && !known.includes(a.split('=')[0]));
  if (bad.length) throw new OpsError(`خيار غير معروف: ${bad.join(' ')}. المتاح: ${known.join(' ')}`, `Unknown option: ${bad.join(' ')}. Available: ${known.join(' ')}`);
}

// ---- المسارات: تُحسب هنا فقط. BACKUP_DIR و DEMO_ACCOUNTS_FILE اختياريان (الافتراضي كما كان: backups/ و demo-accounts.local.txt).
export function dbFile() {
  const f = sqliteFile(process.env.DATABASE_URL ?? 'file:./masar.db');
  if (!f) throw new OpsError('DATABASE_URL يجب أن يبدأ بـ file:', 'DATABASE_URL must start with file:');
  return f;
}
export const storagePath = () => path.resolve(process.env.STORAGE_DIR || './storage');
export const backupRoot = () => path.resolve(process.env.BACKUP_DIR || 'backups');
export const accountsFile = () => path.resolve(process.env.DEMO_ACCOUNTS_FILE || 'demo-accounts.local.txt');
export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
/** ملفات SQLite الجانبية. تخص القاعدة التي بجانبها بالاسم، فلا يجوز أن تبقى بجانب قاعدة أخرى. */
export const SIDECARS = ['-journal', '-wal', '-shm'];
export const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

// ---- القاعدة
/** اتصال واحد بملف محدد. لا يُستدعى على ملف غير موجود: Prisma ينشئه فارغًا. وملف تالف البداية لا يُفتح: فتحه يحذف ملفاته الجانبية. */
export function openDb(file: string) {
  if (notSqlite(file)) throw new OpsError(`الملف تالف وليس قاعدة SQLite: ${file}`, `The file is damaged and is not a SQLite database: ${file}`);
  return new PrismaClient({ datasources: { db: { url: `file:${file.replace(/\\/g, '/')}?connection_limit=1` } } });
}
const sqliteCode = (e: unknown) => String((e as { meta?: { code?: unknown } })?.meta?.code ?? '');

export type DbInfo = { integrity: string; fk: number; tables: Record<string, number>; keys: string[] };
/** سلامة الملف (integrity_check)، ومخالفات المفاتيح الأجنبية، وعدد الصفوف لكل جدول، ومفاتيح المرفقات المسجّلة. قراءة فقط. */
export async function inspectDb(file: string): Promise<DbInfo> {
  const db = openDb(file);
  try {
    const integrity = (await db.$queryRawUnsafe<Record<string, string>[]>('PRAGMA integrity_check')).map((r) => Object.values(r)[0]).join('; ');
    const fk = (await db.$queryRawUnsafe<unknown[]>('PRAGMA foreign_key_check')).length;
    const names = (await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name`)).map((t) => t.name);
    const tables: Record<string, number> = {};
    for (const n of names) tables[n] = Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${n.replace(/"/g, '""')}"`))[0].n);
    const keys = names.includes('Attachment') ? (await db.$queryRawUnsafe<{ storageKey: string }[]>('SELECT "storageKey" FROM "Attachment"')).map((a) => a.storageKey) : [];
    return { integrity, fk, tables, keys };
  } finally { await db.$disconnect().catch(() => {}); }
}
export const missingFiles = (keys: string[], storage: string) => keys.filter((k) => !existsSync(path.join(storage, path.basename(k))));

/**
 * هل تستخدم عملية أخرى القاعدة الآن؟ نطلب قفلًا حصريًا بلا انتظار: يُرفض ما دام أحد يقرأ أو يكتب.
 * damaged: الملف لا يُقرأ أصلًا (وهذا سبب معتاد للاستعادة)، فلا يدل على استخدام.
 */
export async function lockState(file: string): Promise<'free' | 'busy' | 'damaged'> {
  if (!existsSync(file)) return 'free';
  if (notSqlite(file)) return 'damaged';
  const db = openDb(file);
  try {
    await db.$queryRawUnsafe('PRAGMA busy_timeout = 0');
    await db.$executeRawUnsafe('BEGIN EXCLUSIVE');
    await db.$executeRawUnsafe('ROLLBACK');
    return 'free';
  } catch (e) {
    return ['5', '6'].includes(sqliteCode(e)) || /database (table )?is locked/i.test(short(e)) ? 'busy' : 'damaged';
  } finally { await db.$disconnect().catch(() => {}); }
}

/** يرفض إن كان الخادم يعمل على القاعدة (علامة الإقلاع) أو كانت مقفلة الآن. القفل لا يُتجاوز بأي خيار. */
export async function assertNotInUse(file: string, serverStopped: boolean) {
  const s = runningServer(file);
  if (s && !serverStopped) throw new OpsError(
    `الخادم يعمل على هذه القاعدة (العملية ${s.pid} منذ ${s.startedAt}). أوقفه أولًا. لم يتغير شيء. إن كنت متأكدًا أنه متوقف وأن العلامة قديمة (${s.file}) أضف --server-stopped`,
    `The server is running on this database (process ${s.pid} since ${s.startedAt}). Stop it first. Nothing was changed. If you are sure it is stopped and the marker is stale (${s.file}), add --server-stopped`);
  if ((await lockState(file)) === 'busy') throw new OpsError(
    'قاعدة البيانات قيد الاستخدام الآن (عملية أخرى تقرأ منها أو تكتب فيها). أوقف الخادم ثم أعد المحاولة. لم يتغير شيء.',
    'The database is in use right now (another process is reading or writing it). Stop the server and try again. Nothing was changed.');
}

// ---- القرص
export function dirStats(dir: string): { files: number; bytes: number } {
  let files = 0, bytes = 0;
  if (existsSync(dir)) for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) { files++; bytes += statSync(path.join(f.parentPath, f.name)).size; }
  return { files, bytes };
}
export function sha256File(file: string) {
  const h = createHash('sha256'), fd = openSync(file, 'r'), buf = Buffer.alloc(1024 * 1024);
  try { for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}
export function freeBytes(dir: string) {
  let d = path.resolve(dir);
  while (!existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  const s = statfsSync(d);
  return Number(s.bavail) * Number(s.bsize);
}
/** هامش 10% و32MB فوق المطلوب: امتلاء القرص أثناء العمل أسوأ من رفض البدء. */
export const spaceShort = (need: number, free: number) => free < need * 1.1 + 32 * 1024 * 1024;
export function requireSpace(dir: string, need: number, ar: string, en: string) {
  const free = freeBytes(dir);
  if (spaceShort(need, free)) throw new OpsError(
    `المساحة الحرة لا تكفي ${ar}: المطلوب ${mb(need)} والمتاح ${mb(free)} في ${dir}. لم يتغير شيء. أفرغ مساحة ثم أعد المحاولة.`,
    `Not enough free space for ${en}: ${mb(need)} needed, ${mb(free)} available in ${dir}. Nothing was changed. Free some space and try again.`);
}
/** إعادة تسمية مع محاولات قليلة: على Windows يمسك فاحص الفيروسات الملف الجديد لحظات. */
export function rename(from: string, to: string) {
  for (let i = 0; ; i++) {
    try { return renameSync(from, to); } catch (e) {
      if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

const digest = (p: string) => (statSync(p).isDirectory()
  ? readdirSync(p, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).map((f) => `${path.relative(p, f)} ${sha256File(f)}`).sort().join('\n')
  : sha256File(p));
/** نقل ملف أو مجلد. BACKUP_DIR على قرص آخر لا تصله إعادة التسمية (EXDEV)، فيُنسخ ويُطابق ملفًا ملفًا، ولا يُزال الأصل إلا بعد المطابقة. */
export function relocate(from: string, to: string, move: (a: string, b: string) => void = rename) {
  try { return move(from, to); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e; }
  if (spaceShort(statSync(from).isDirectory() ? dirStats(from).bytes : statSync(from).size, freeBytes(path.dirname(to)))) throw new Error('not enough free space');
  const part = `${to}.copying`;
  try {
    cpSync(from, part, { recursive: true });
    if (digest(from) !== digest(part)) throw new Error('copy differs from the original');
    rename(part, to);
  } catch (e) { rmSync(part, { recursive: true, force: true }); throw e; }
  rmSync(from, { recursive: true, force: true });
}

// ---- الترحيل
/** يطبّق الترحيلات على ملف محدد ثم يضمن فهارس الضمان ويتحقق منها. */
export async function migrateAndGuard(file: string) {
  const cli = path.resolve('node_modules/prisma/build/index.js');
  if (!existsSync(cli)) throw new OpsError('أداة الترحيل prisma غير مثبتة (تأتي مع npm install بلا --omit=dev).', 'The prisma migration tool is not installed (it comes with npm install without --omit=dev).');
  try {
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: `file:${file.replace(/\\/g, '/')}` }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (e) {
    const out = `${(e as { stdout?: string }).stdout ?? ''}${(e as { stderr?: string }).stderr ?? ''}`.trim();
    throw new OpsError(`فشل تطبيق الترحيلات على ${file}:\n${out}`, `Applying migrations to ${file} failed.`);
  }
  const db = openDb(file);
  try {
    const created = await applyGuardIndexes(db);
    await assertGuardIndexes(db);
    return created;
  } catch (e) {
    // بيانات مكررة تمنع إنشاء فهرس فريد، أو فهرس بتعريف مختلف: يحتاج مراجعة يدوية، ولا يُحذف شيء تلقائيًا
    throw new OpsError(`تعذر ضمان فهارس القاعدة، ويحتاج مراجعة يدوية: ${(e as Error).message}`, 'The guard indexes could not be ensured. This needs a manual review (details above).');
  } finally { await db.$disconnect().catch(() => {}); }
}

// ---- التبديل
/** لتجربة الاستعادة فقط (tests/restore-drill.ts): يفتعل عطلًا عند نقطة محددة للتأكد أن التراجع يعيد كل شيء كما كان. */
export const failpoint = (name: string) => { if (process.env.MASAR_OPS_FAIL_AT === name) throw new Error(`failpoint ${name}`); };

export type Replaced = { db: string | null; sidecars: string[]; storage: string | null };
/**
 * يضع القاعدة المجهّزة (والمرفقات المجهّزة إن وُجدت) مكان الحالية بإعادة تسمية فقط، على القرص نفسه.
 * الحالية تنتقل مع ملفاتها الجانبية باسم واحد (‎.replaced-<id>‎) فلا يبقى journal قديم بجانب القاعدة الجديدة، وتبقى القديمة قابلة للفتح.
 * أي خطأ، ومنه فشل الفحص الأخير check، يعيد كل تسمية بالترتيب المعاكس: إما أن يكتمل التبديل كله أو يبقى الأصل كما كان.
 */
export async function swapIn(o: { id: string; target: string; stagedDb: string; storage?: string; stagedStorage?: string | null; check: () => Promise<void> }): Promise<Replaced> {
  const undo: [string, string][] = [], out: Replaced = { db: null, sidecars: [], storage: null };
  const move = (from: string, to: string) => { rename(from, to); undo.push([to, from]); };
  const oldDb = `${o.target}.replaced-${o.id}`;
  try {
    if (existsSync(o.target)) { move(o.target, oldDb); out.db = oldDb; }
    for (const s of SIDECARS) if (existsSync(o.target + s)) { move(o.target + s, oldDb + s); out.sidecars.push(oldDb + s); }
    move(o.stagedDb, o.target);
    failpoint('db-swapped');
    if (o.storage && o.stagedStorage) {
      if (existsSync(o.storage)) { move(o.storage, `${o.storage}.replaced-${o.id}`); out.storage = `${o.storage}.replaced-${o.id}`; }
      move(o.stagedStorage, o.storage);
    }
    failpoint('swapped');
    await o.check();
    return out;
  } catch (e) {
    const stuck: string[] = [];
    for (const [now, was] of undo.reverse()) { try { rename(now, was); } catch { stuck.push(`${now} ← ${was}`); } }
    if (stuck.length) throw new OpsError(
      `فشل التبديل (${short(e)}) وتعذر التراجع عن بعض الخطوات. أعد تسمية هذه يدويًا قبل تشغيل الخادم (الموجود الآن ← اسمه الأصلي): ${stuck.join(' ؛ ')}`,
      `The swap failed (${short(e)}) and some steps could not be rolled back. Rename these by hand before starting the server (current ← original): ${stuck.join(' ; ')}`);
    if (e instanceof OpsError) throw e;
    throw new OpsError(`فشل تبديل البيانات، وأُعيد كل شيء كما كان: ${short(e)}. إن كان الخادم يعمل فأوقفه ثم أعد المحاولة.`, `Swapping the data failed and everything was put back as it was: ${short(e)}. If the server is running, stop it and try again.`);
  }
}

/**
 * ينقل البيانات المستبدَلة إلى مجلد نسخة الأمان داخل شجرة النسخ (المستثناة من git): ملف القاعدة وملفاته الجانبية في replaced/، والمرفقات في storage/.
 * ما تعذر نقله يبقى في مكانه باسمه ‎.replaced-‎ ويُنبَّه إليه.
 */
export function shelve(r: Replaced, shelf: string): void {
  const left: string[] = [], items = [
    ...(r.storage ? [{ from: r.storage, to: path.join(shelf, 'storage') }] : []),
    ...(r.db ? [{ from: r.db, to: path.join(shelf, 'replaced', 'masar.db') }] : []),
    ...r.sidecars.map((f) => ({ from: f, to: path.join(shelf, 'replaced', `masar.db${SIDECARS.find((s) => f.endsWith(s))}`) })),
  ];
  for (const { from, to } of items) {
    try { mkdirSync(path.dirname(to), { recursive: true }); relocate(from, to); } catch { left.push(from); }
  }
  const m = readManifest(shelf);
  if (m && r.storage && !left.includes(r.storage)) writeFileSync(path.join(shelf, 'manifest.json'), JSON.stringify({ ...m, storage: { ...m.storage, included: true, ...dirStats(path.join(shelf, 'storage')), movedFromLive: true } }, null, 2), 'utf8');
  if (items.length) say(`البيانات السابقة محفوظة في: ${shelf}`, `The previous data is kept in: ${shelf}`);
  if (left.length) warn(`تعذر نقل هذه إلى مجلد النسخ، فبقيت في مكانها (مستثناة من git): ${left.join(' ؛ ')}`, `These could not be moved to the backups folder and stay where they are (ignored by git): ${left.join(' ; ')}`);
}

export type Manifest = {
  app: 'masar'; format: 1; createdBy: string; label: string; createdAt: string;
  db: { file: string; mode: 'vacuum' | 'raw-copy' | 'none'; bytes: number; sha256: string | null; integrity: string; fkViolations: number | null };
  tables: Record<string, number> | null;
  storage: { included: boolean; files: number; bytes: number; linked?: number; missingForAttachments: number | null; movedFromLive?: boolean };
};
export function readManifest(dir: string): Manifest | null {
  try { return JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest; } catch { return null; }
}
export const removeStaged = (stagedDb: string, stagedStorage?: string | null) => {
  for (const f of [stagedDb, ...SIDECARS.map((s) => stagedDb + s)]) rmSync(f, { force: true });
  if (stagedStorage) rmSync(stagedStorage, { recursive: true, force: true });
};
