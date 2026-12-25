/**
 * نسخة احتياطية: npm run backup
 * - نسخة متسقة من القاعدة (VACUUM INTO) تُفحص بعد النسخ (integrity_check)، ونسخة من مجلد المرفقات، وmanifest.json بالأعداد والبصمة.
 * - المرفق لا يتغير بعد حفظه، فما كان في نسخة سابقة يُربط بها (hard link) بدل نسخه من جديد: كل مجلد كامل بذاته، ولا يكبر القرص إلا بالجديد.
 * - تُكتب في مجلد مؤقت ‎.partial‎ ثم تُسمّى باسمها النهائي عند الاكتمال فقط، فلا تُحسب نسخة ناقصة نسخةً صالحة.
 * - لا تحذف شيئًا تلقائيًا. الحذف بطلب صريح فقط: ‎--keep=N‎ يبقي أحدث N نسخة من التسمية نفسها، ولا يمس إلا مجلدات أنشأها هذا السكربت (فيها manifest.json منه).
 *   أمثلة: npm run backup -- --keep=7 | npm run backup -- --label=nightly --keep=14 | npm run backup -- --prune-only --label=before-restore --keep=2
 * المكان: BACKUP_DIR (الافتراضي backups/). النسخ على القرص نفسه لا تحمي من تلف القرص: انسخ المجلد إلى جهاز آخر دوريًا.
 */
import './_env';
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OpsError, SIDECARS, backupRoot, checkFlags, dbFile, dirStats, flagValue, inspectDb, mb, missingFiles, openDb, readManifest, rename, requireSpace, run, say, sha256File, short, stamp, storagePath, warn, type DbInfo, type Manifest } from './_ops';

export { dbFile } from './_ops';
const CREATED_BY = 'scripts/backup.ts';
const NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[a-z0-9-]+$/;

/** يحجز اسمًا فريدًا حتى لو بدأت نسختان في الثانية نفسها: إنشاء المجلد المؤقت هو الحجز، ومن سبق أخذ الاسم. */
function reserve(root: string, label: string) {
  const base = path.join(root, `${stamp()}-${label}`);
  for (let n = 1; n < 1000; n++) {
    const dir = n === 1 ? base : `${base}-${n}`;
    if (existsSync(dir)) continue;
    try { mkdirSync(`${dir}.partial`); return dir; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
  throw new Error('no free backup name');
}

/** النسخ التي أنشأها هذا السكربت فقط، الأحدث أولًا. غيرها من المجلدات لا يُقرأ ولا يُمس. */
function ownBackups() {
  const root = backupRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && NAME.test(d.name))
    .flatMap((d) => { const dir = path.join(root, d.name), m = readManifest(dir); return m?.app === 'masar' && m.createdBy === CREATED_BY ? [{ dir, m }] : []; })
    .sort((a, b) => (a.m.createdAt < b.m.createdAt ? 1 : -1));
}

type Item = { rel: string; bytes: number; prior: string | null };
/** ملفات المرفقات، ومع كل ملف نظيره في أحدث نسخة سابقة إن وُجد بالحجم نفسه. */
function plan(live: string): Item[] {
  const last = ownBackups().find((b) => b.m.storage.included && existsSync(path.join(b.dir, 'storage')));
  return readdirSync(live, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.write-check-')).map((f) => {
    const full = path.join(f.parentPath, f.name), rel = path.relative(live, full), bytes = statSync(full).size, p = last ? path.join(last.dir, 'storage', rel) : null;
    return { rel, bytes, prior: p && existsSync(p) && statSync(p).size === bytes ? p : null };
  });
}
function copyStorage(live: string, to: string, items: Item[]) {
  mkdirSync(to, { recursive: true });
  let linked = 0;
  for (const { rel, prior } of items) {
    const dest = path.join(to, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    // نظام ملفات بلا روابط: ينسخ كالمعتاد
    if (prior) try { linkSync(prior, dest); linked++; continue; } catch { /* ينسخ أدناه */ }
    // رفع فشل فحُذف ملفه أثناء النسخ ليس نقصًا. الناقص فعلًا يكشفه فحص المرفقات المسجّلة بعد النسخ
    try { copyFileSync(path.join(live, rel), dest); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  return linked;
}

async function vacuumInto(source: string, copy: string) {
  const db = openDb(source);
  try { await db.$executeRawUnsafe(`VACUUM INTO '${copy.replace(/\\/g, '/').replace(/'/g, "''")}'`); } finally { await db.$disconnect().catch(() => {}); }
}

/**
 * storage: false = القاعدة فقط (قبل الترحيل، وقبل الاستعادة حيث يُنقل مجلد المرفقات القديم نفسه بدل نسخه).
 * rawFallback: قبل الاستعادة وإعادة التهيئة فقط. إن تعذرت قراءة القاعدة (تالفة) يُحفظ ملفها كما هو مع ملفاته الجانبية ويوسم raw-copy،
 * حتى لا يمنع تلف القاعدة الحالية استعادة نسخة سليمة فوقها. النسخ اليدوي لا يقبل ذلك: نسخة من قاعدة تالفة لا تُعرض كأنها نجحت.
 */
export async function backup(label = 'manual', opts: { storage?: boolean; rawFallback?: boolean } = {}): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(label)) throw new OpsError('تسمية النسخة: حروف إنجليزية صغيرة وأرقام وشرطة فقط.', 'Backup label: lowercase letters, digits and dashes only.');
  const root = backupRoot(), source = dbFile(), live = storagePath();
  const hasDb = existsSync(source), withStorage = opts.storage !== false && existsSync(live);
  if (!hasDb && !opts.rawFallback) throw new OpsError(`لا توجد قاعدة بيانات في ${source}. لا شيء يُنسخ.`, `No database at ${source}. Nothing to back up.`);
  mkdirSync(root, { recursive: true });
  let items = withStorage ? plan(live) : [];
  requireSpace(root, (hasDb ? statSync(source).size : 0) + items.reduce((n, i) => n + (i.prior ? 0 : i.bytes), 0), 'للنسخة الاحتياطية', 'the backup');
  const dir = reserve(root, label), work = `${dir}.partial`, copy = path.join(work, 'masar.db');
  try {
    let mode: Manifest['db']['mode'] = 'none', info: DbInfo | null = null, problem = '';
    if (hasDb) {
      try {
        await vacuumInto(source, copy);
        info = await inspectDb(copy);
        if (info.integrity !== 'ok') problem = `integrity_check: ${info.integrity.slice(0, 200)}`;
        mode = 'vacuum';
      } catch (e) { problem = short(e); }
      if (problem) {
        for (const f of [copy, ...SIDECARS.map((s) => copy + s)]) rmSync(f, { force: true });
        if (!opts.rawFallback) throw new OpsError(
          `تعذر أخذ نسخة سليمة من القاعدة (${problem}). لم تُحفظ نسخة. إن كانت القاعدة مقفلة فأعد المحاولة، وإن كانت تالفة فاستعد آخر نسخة سليمة: npm run restore`,
          `Could not take a sound copy of the database (${problem}). No backup was saved. If the database was locked, try again; if it is damaged, restore the last good backup: npm run restore`);
        copyFileSync(source, copy);
        for (const s of SIDECARS) if (existsSync(source + s)) copyFileSync(source + s, copy + s);
        mode = 'raw-copy'; info = null;
        warn(`القاعدة الحالية لا تُقرأ (${problem}). حُفظ ملفها كما هو، بلا فحص.`, `The current database is unreadable (${problem}). Its file was saved as is, unverified.`);
      }
    }
    let files = { files: 0, bytes: 0 }, linked = 0, missing: number | null = null;
    if (withStorage) {
      items = plan(live); // من جديد بعد نسخ القاعدة: مرفق رُفع أثناءه مسجّل فيها، فيجب أن يكون ملفه في النسخة
      linked = copyStorage(live, path.join(work, 'storage'), items);
      files = dirStats(path.join(work, 'storage'));
      if (info) missing = missingFiles(info.keys, path.join(work, 'storage')).length;
    }
    const manifest: Manifest = {
      app: 'masar', format: 1, createdBy: CREATED_BY, label, createdAt: new Date().toISOString(),
      db: { file: 'masar.db', mode, bytes: mode === 'none' ? 0 : statSync(copy).size, sha256: mode === 'none' ? null : sha256File(copy), integrity: info ? info.integrity : 'unchecked', fkViolations: info ? info.fk : null },
      tables: info ? info.tables : null,
      storage: { included: withStorage, ...files, linked, missingForAttachments: missing },
    };
    writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    writeFileSync(path.join(work, 'README.txt'), `نسخة احتياطية من مسار | MASAR backup\nالوقت | Time: ${manifest.createdAt}\nللاستعادة (أوقف الخادم أولًا) | To restore (stop the server first):\nnpm run restore -- "${dir}" --yes\n`, 'utf8');
    rename(work, dir);
    if (info?.fk) warn(`في القاعدة ${info.fk} مخالفة للمفاتيح الأجنبية، ونُسخت كما هي.`, `The database has ${info.fk} foreign-key violation(s); they were copied as they are.`);
    if (missing) warn(`${missing} مرفقًا مسجّلًا بلا ملف في مجلد المرفقات، فلا يوجد في النسخة أيضًا.`, `${missing} recorded attachment(s) have no file in the attachments folder, so they are not in the backup either.`);
    return dir;
  } catch (e) {
    rmSync(work, { recursive: true, force: true });
    throw e;
  }
}

/** يحذف الأقدم من نسخ هذه التسمية ويبقي أحدث keep. لا يمس مجلدًا بلا manifest.json من هذا السكربت، ولا تسمية أخرى، ولا النسخة protect. */
export function prune(label: string, keep: number, protect?: string): string[] {
  const gone: string[] = [];
  for (const b of ownBackups().filter((x) => x.m.label === label).slice(keep)) {
    if (b.dir === protect) continue;
    rmSync(b.dir, { recursive: true, force: true });
    gone.push(b.dir);
  }
  return gone;
}

if (process.argv[1]?.endsWith('backup.ts')) run(async () => {
  checkFlags(['--label', '--keep', '--prune-only']);
  const label = flagValue('label') ?? 'manual', keepArg = flagValue('keep'), keep = keepArg === undefined ? null : Number(keepArg), only = process.argv.includes('--prune-only');
  if (keep !== null && (!Number.isInteger(keep) || keep < 1)) throw new OpsError('--keep يحتاج عددًا صحيحًا من 1 فأكثر، مثل --keep=7', '--keep needs a whole number, 1 or more, e.g. --keep=7');
  if (only && keep === null) throw new OpsError('--prune-only يحتاج --keep=N', '--prune-only needs --keep=N');
  let dir: string | undefined;
  if (!only) {
    dir = await backup(label);
    const m = readManifest(dir)!;
    say(`تم حفظ النسخة الاحتياطية في: ${dir}`, `Backup saved to: ${dir}`);
    say(`القاعدة سليمة (${mb(m.db.bytes)}، ${Object.values(m.tables ?? {}).reduce((a, b) => a + b, 0)} صفًا) | المرفقات: ${m.storage.files} ملفًا (${mb(m.storage.bytes)}، منها ${m.storage.linked ?? 0} محفوظ من نسخة سابقة بلا مساحة إضافية)`, `Database verified (${mb(m.db.bytes)}, ${Object.values(m.tables ?? {}).reduce((a, b) => a + b, 0)} rows) | attachments: ${m.storage.files} file(s) (${mb(m.storage.bytes)}, ${m.storage.linked ?? 0} already held by an earlier backup and taking no extra space)`);
  }
  if (keep !== null) {
    const gone = prune(label, keep, dir);
    for (const g of gone) say(`حُذفت نسخة أقدم بطلبك (--keep=${keep}): ${g}`, `Older backup deleted as requested (--keep=${keep}): ${g}`);
    if (!gone.length) say(`لا نسخ أقدم من أحدث ${keep} بتسمية ${label}. لم يُحذف شيء.`, `No "${label}" backups beyond the newest ${keep}. Nothing was deleted.`);
  }
});
