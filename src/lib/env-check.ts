/**
 * فحص الإقلاع: الإعدادات، والترحيلات، وفهارس الضمان، ومجلد المرفقات. يُستدعى من src/instrumentation.ts ومن سكربتات التشغيل والاختبارات.
 * في الإنتاج: ما يمنع العمل الصحيح يوقف الخادم برسالة واضحة قبل أن يخدم أي طلب، والإعداد الضعيف الذي يعمل يُطبع تحذيرًا فقط.
 * في التطوير والاختبار: لا يوقف شيئًا. BOOT_CHECK=warn يحوّل الإيقاف إلى تحذير، وBOOT_CHECK=off يلغي الفحص (للطوارئ فقط).
 * لا يستورد شيئًا من التطبيق، حتى تستعمله السكربتات دون تحميل الخادم.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

export type Note = { ar: string; en: string };
export type Report = { errors: Note[]; warnings: Note[] };
type Env = Record<string, string | undefined>;
type Raw = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

/** مسار ملف SQLite من DATABASE_URL. المسار النسبي يُحسب من مجلد prisma/ كما يفعل Prisma. */
export function sqliteFile(url: string | undefined, schemaDir = path.resolve('prisma')): string | null {
  if (!url || !url.startsWith('file:')) return null;
  return path.resolve(schemaDir, url.slice(5).split('?')[0]);
}
/**
 * ملف فيه محتوى وليس قاعدة SQLite (بدايته تالفة). لا يُفتح بـ SQLite أبدًا: مجرد فتحه يحذف ملفاته الجانبية (-journal/-wal/-shm)،
 * وهي مع الملف كل ما بقي لمحاولة استرجاعه. ملف فارغ قاعدة جديدة صالحة، وما تعذرت قراءته يُترك لـ SQLite ليعطي سببه.
 */
export function notSqlite(file: string): boolean {
  let fd: number;
  try { fd = openSync(file, 'r'); } catch { return false; }
  try {
    const head = Buffer.alloc(16), n = readSync(fd, head, 0, 16, 0);
    return n > 0 && head.toString('latin1') !== 'SQLite format 3\0';
  } catch { return false; } finally { closeSync(fd); }
}
const fileUrl = (file: string) => `file:${file.replace(/\\/g, '/')}`;

// ---------------------------------------------------------------------------------------------------------------------
// فهارس الضمان: المصدر الوحيد لتعريفها. Prisma لا يعرف الفهارس الجزئية، فأي ترحيل يعيد بناء أحد هذه الجداول يحذفها بصمت.
// لذلك تُطبَّق بعد كل ترحيل (scripts/migrate.ts) وتُفحص عند الإقلاع وفي الاختبارات. كل أمر يُعاد تشغيله بأمان (IF NOT EXISTS).
// ترحيل جديد يمس Custody أو OrderRow أو OrderImport أو Downtime أو VehicleDocument يُراجع يدويًا، وأي ضمان جديد يُضاف هنا.
// ---------------------------------------------------------------------------------------------------------------------
export const GUARD_INDEXES = [
  { name: 'ux_custody_open_vehicle', ar: 'عهدة مفتوحة واحدة لكل سيارة', en: 'one open custody per vehicle', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_custody_open_vehicle" ON "Custody"("vehicleId") WHERE "status" IN ('PENDING_PICKUP','ACTIVE','RETURN_REQUESTED')` },
  { name: 'ux_custody_open_driver', ar: 'عهدة مفتوحة واحدة لكل مندوب', en: 'one open custody per driver', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_custody_open_driver" ON "Custody"("driverId") WHERE "status" IN ('PENDING_PICKUP','ACTIVE','RETURN_REQUESTED')` },
  { name: 'ux_order_single', ar: 'لا يتكرر الطلب المفرد المستورد', en: 'no duplicate imported single order', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_order_single" ON "OrderRow"("companyId","sourceName","orderRef") WHERE "committed" = 1 AND "kind" = 'SINGLE'` },
  { name: 'ux_order_daily', ar: 'لا يتكرر مجموع اليوم المستورد', en: 'no duplicate imported daily total', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_order_daily" ON "OrderRow"("companyId","sourceName","day","driverCode") WHERE "committed" = 1 AND "kind" = 'DAILY'` },
  { name: 'ux_import_hash', ar: 'لا يُعتمد ملف الطلبات نفسه مرتين', en: 'the same order file is not committed twice', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_import_hash" ON "OrderImport"("companyId","fileHash") WHERE "status" = 'COMMITTED'` },
  { name: 'ux_downtime_open', ar: 'فترة توقف مفتوحة واحدة لكل سيارة', en: 'one open downtime per vehicle', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_downtime_open" ON "Downtime"("vehicleId") WHERE "endAt" IS NULL` },
  { name: 'ux_document_current', ar: 'نسخة سارية واحدة لكل سيارة ونوع وثيقة', en: 'one current document per vehicle and type', sql: `CREATE UNIQUE INDEX IF NOT EXISTS "ux_document_current" ON "VehicleDocument"("vehicleId","type") WHERE "isCurrent" = 1` },
] as const;
/** النص الكامل كما يُنفَّذ بعد الترحيل. */
export const GUARD_SQL = GUARD_INDEXES.map((g) => `${g.sql};`).join('\n');

/** يوحّد شكل التعريف للمقارنة: بلا IF NOT EXISTS ولا علامات اقتباس الأسماء ولا فراغات زائدة. القيم النصية تبقى كما هي. */
export const normalizeIndexSql = (s: string) => s.replace(/\bIF\s+NOT\s+EXISTS\b/i, '').replace(/["`]/g, '').replace(/\s+/g, ' ').replace(/\s*([(),=])\s*/g, '$1').replace(/;\s*$/, '').trim();

/** الفهارس الناقصة أو التي تغيّر تعريفها (ومنه شرط WHERE)، من sqlite_master مباشرة. */
export async function guardProblems(db: Raw): Promise<(Note & { name: string })[]> {
  const rows = await db.$queryRawUnsafe<{ name: string; sql: string | null }[]>(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE 'ux!_%' ESCAPE '!'`);
  const found = new Map(rows.map((r) => [r.name, r.sql ?? '']));
  const out: (Note & { name: string })[] = [];
  for (const g of GUARD_INDEXES) {
    const sql = found.get(g.name);
    if (sql === undefined) out.push({ name: g.name, ar: `فهرس الضمان ${g.name} غير موجود (${g.ar}).`, en: `Guard index ${g.name} is missing (${g.en}).` });
    else if (normalizeIndexSql(sql) !== normalizeIndexSql(g.sql)) out.push({ name: g.name, ar: `فهرس الضمان ${g.name} موجود بتعريف مختلف (${g.ar}). الموجود: ${sql}`, en: `Guard index ${g.name} has a different definition (${g.en}). Found: ${sql}` });
  }
  return out;
}

/** يفشل إن نقص أي فهرس ضمان أو تغيّر شرطه. بلا عميل: يفتح قاعدة DATABASE_URL ثم يغلقها. */
export async function assertGuardIndexes(db?: Raw): Promise<void> {
  const own = db ? null : new PrismaClient();
  try {
    const bad = await guardProblems(db ?? own!);
    if (bad.length) throw new Error(`${bad.map((b) => b.ar).join('\n')}\n${bad.map((b) => b.en).join('\n')}\nالإصلاح: npx tsx scripts/migrate.ts\nFix: npx tsx scripts/migrate.ts`);
  } finally { await own?.$disconnect(); }
}

/** ينشئ الناقص فقط ويرجع أسماء ما أنشأه. الفهرس الموجود بتعريف مختلف لا يُحذف ولا يُستبدل: يبقى ليراجَع يدويًا، وassertGuardIndexes يبلّغ عنه. */
export async function applyGuardIndexes(db: Raw): Promise<string[]> {
  const found = new Set((await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type = 'index'`)).map((r) => r.name)), created: string[] = [];
  for (const g of GUARD_INDEXES) {
    if (found.has(g.name)) continue;
    await db.$executeRawUnsafe(g.sql);
    created.push(g.name);
  }
  return created;
}

// ---------------------------------------------------------------------------------------------------------------------
// الترحيلات: المطبّق في القاعدة مقابل الموجود مع الكود.
// ---------------------------------------------------------------------------------------------------------------------
export type MigrationState = {
  bundled: string[] | null; // null: مجلد الترحيلات غير موجود مع التشغيل، فلا مقارنة
  applied: string[];
  pending: string[]; // مع الكود ولم يُطبَّق
  unknown: string[]; // مطبّق وليس مع الكود: القاعدة أحدث من الكود
  failed: string[]; // بدأ ولم يكتمل
  modified: string[]; // طُبّق ثم تغيّر ملفه
  noTable: boolean;
};

export function bundledMigrations(dir = path.resolve('prisma/migrations')): { name: string; checksum: string }[] | null {
  if (!existsSync(dir)) return null;
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, 'migration.sql'))).map((d) => d.name).sort()
    .map((name) => ({ name, checksum: createHash('sha256').update(readFileSync(path.join(dir, name, 'migration.sql'))).digest('hex') }));
}

export async function migrationState(db: Raw, dir?: string): Promise<MigrationState> {
  const files = bundledMigrations(dir), bundled = files ? files.map((f) => f.name) : null;
  const has = await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'`);
  if (!has.length) return { bundled, applied: [], pending: bundled ?? [], unknown: [], failed: [], modified: [], noTable: true };
  const rows = await db.$queryRawUnsafe<{ migration_name: string; checksum: string; finished_at: unknown; rolled_back_at: unknown }[]>('SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name');
  const live = rows.filter((r) => r.rolled_back_at === null), done = live.filter((r) => r.finished_at !== null);
  const applied = [...new Set(done.map((r) => r.migration_name))];
  const failed = [...new Set(live.filter((r) => r.finished_at === null).map((r) => r.migration_name))].filter((n) => !applied.includes(n));
  const sum = new Map((files ?? []).map((f) => [f.name, f.checksum]));
  return {
    bundled, applied, failed, noTable: false,
    pending: (bundled ?? []).filter((n) => !applied.includes(n)),
    unknown: bundled ? applied.filter((n) => !sum.has(n)) : [],
    modified: done.filter((r) => sum.has(r.migration_name) && sum.get(r.migration_name) !== r.checksum).map((r) => r.migration_name),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// الإعدادات
// ---------------------------------------------------------------------------------------------------------------------
/** متغيرات تضعها منصات الاستضافة: وجودها يعني أن الخادم خلف وكيل عكسي. */
const PROXY_HINTS = ['RENDER', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT', 'DYNO', 'K_SERVICE'];

/** فحص المتغيرات وحدها، بلا قرص ولا قاعدة. الأخطاء تمنع العمل الصحيح، والتحذيرات إعداد ضعيف يعمل. */
export function checkEnv(env: Env = process.env): Report {
  const errors: Note[] = [], warnings: Note[] = [];
  const secret = env.SESSION_SECRET ?? '';
  if (secret.length < 32) errors.push({
    ar: secret ? `SESSION_SECRET قصير (${secret.length} حرفًا). المطلوب 32 حرفًا على الأقل، وإلا رُفض كل طلب.` : 'SESSION_SECRET غير مضبوط. المطلوب 32 حرفًا على الأقل، وإلا رُفض كل طلب. انظر .env.example',
    en: secret ? `SESSION_SECRET is too short (${secret.length} chars). 32+ are required, otherwise every request fails.` : 'SESSION_SECRET is not set. 32+ chars are required, otherwise every request fails. See .env.example',
  });
  if (!sqliteFile(env.DATABASE_URL)) errors.push({ ar: 'DATABASE_URL غير مضبوط أو لا يبدأ بـ file: (المنصة تعمل على ملف SQLite).', en: 'DATABASE_URL is not set or does not start with file: (the platform runs on a SQLite file).' });

  const secure = env.COOKIE_SECURE ?? '';
  if (secure === 'false') warnings.push({ ar: 'COOKIE_SECURE=false: كوكيز الجلسة تُرسل بلا علامة Secure حتى عبر https. احذف المتغير ليُحدَّد تلقائيًا، أو اجعله true.', en: 'COOKIE_SECURE=false: session cookies are sent without the Secure flag even over https. Unset it for automatic detection, or set it to true.' });
  else if (secure && secure !== 'true') warnings.push({ ar: `COOKIE_SECURE="${secure}" قيمة غير مفهومة. المقبول true أو false أو فارغ (تلقائي حسب https).`, en: `COOKIE_SECURE="${secure}" is not understood. Use true, false, or leave it empty (automatic by https).` });

  const proxy = env.TRUST_PROXY ?? '', hops = proxy === 'true' ? 1 : /^[1-9]$/.test(proxy) ? Number(proxy) : 0;
  if (proxy && !hops && proxy !== 'false' && proxy !== '0') warnings.push({ ar: `TRUST_PROXY="${proxy}" قيمة غير مفهومة فتُعامل كأنها غير مضبوطة. المقبول true (وكيل واحد) أو عدد الوكلاء من 1 إلى 9.`, en: `TRUST_PROXY="${proxy}" is not understood and is treated as unset. Use true (one proxy) or the number of proxies, 1 to 9.` });
  else if (!hops && (secure === 'true' || PROXY_HINTS.some((k) => env[k]))) warnings.push({ ar: 'الخادم يبدو خلف وكيل عكسي وTRUST_PROXY غير مضبوط: حد محاولات الدخول لكل عنوان IP متوقف (يبقى حد الرقم والحد العام). اضبطه على عدد الوكلاء أمام الخادم.', en: 'The server looks like it is behind a reverse proxy and TRUST_PROXY is not set: the per-IP login limit is off (the per-number and global limits remain). Set it to the number of proxies in front of the server.' });

  for (const o of (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean)) {
    let ok = false;
    try { const u = new URL(o); ok = (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === o; } catch { /* ليس عنوانًا */ }
    if (!ok) warnings.push({ ar: `CORS_ORIGINS: "${o}" ليس أصلًا صحيحًا فلن يطابق أي طلب. الصيغة: https://example.com بلا مسار.`, en: `CORS_ORIGINS: "${o}" is not a valid origin and will never match. Format: https://example.com with no path.` });
  }
  return { errors, warnings };
}

/** ما تركه تبديل انقطع في منتصفه (‎.replaced-‎) بجانب القاعدة أو مجلد المرفقات. الأسماء فقط، بلا الملفات الجانبية. */
export function leftAside(target: string): string[] {
  const dir = path.dirname(target);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith(`${path.basename(target)}.replaced-`) && !/-(journal|wal|shm)$/.test(f)) : [];
}

/** فحص القرص والقاعدة: المرفقات قابلة للكتابة، والقاعدة موجودة ومرحّلة، وفهارس الضمان في مكانها. يقرأ فقط، ولا ينشئ قاعدة. */
export async function checkRuntime(env: Env = process.env, migrationsDir?: string): Promise<Report> {
  const errors: Note[] = [], warnings: Note[] = [];
  const storage = path.resolve(env.STORAGE_DIR || './storage');
  // قبل إنشاء المجلد: مجلد فارغ جديد مكان مرفقات نُحّيت يُخفي أن الاستعادة لم تكتمل
  const oldFiles = leftAside(storage);
  if (oldFiles.length && (!existsSync(storage) || !readdirSync(storage).length)) errors.push({ ar: `مجلد المرفقات ${storage} غير موجود أو فارغ، وبجانبه مرفقات من استعادة لم تكتمل: ${oldFiles.join('، ')}. لا تحذف شيئًا. أعد الاستعادة نفسها: npm run restore`, en: `The attachments folder ${storage} is missing or empty, and next to it are attachments from an interrupted restore: ${oldFiles.join(', ')}. Do not delete anything. Run the same restore again: npm run restore` });
  else try {
    mkdirSync(storage, { recursive: true });
    const probe = path.join(storage, `.write-check-${process.pid}`);
    writeFileSync(probe, ''); rmSync(probe);
  } catch (e) {
    errors.push({ ar: `مجلد المرفقات غير قابل للكتابة: ${storage} (${(e as Error).message}). الرفع سيفشل. صحّح STORAGE_DIR أو الصلاحيات.`, en: `The attachments folder is not writable: ${storage} (${(e as Error).message}). Uploads would fail. Fix STORAGE_DIR or its permissions.` });
  }
  const file = sqliteFile(env.DATABASE_URL);
  if (!file) return { errors, warnings }; // بلّغ عنه checkEnv
  if (!existsSync(file)) {
    const aside = leftAside(file), name = path.basename(file);
    if (aside.length) errors.push({ ar: `القاعدة ${file} غير موجودة، وبجانبها قاعدة من تبديل لم يكتمل: ${aside.join('، ')}. لا تنشئ قاعدة جديدة. أعد تسميتها إلى ${name} (ومعها ملفاتها الجانبية إن وُجدت)، أو استعد نسخة: npm run restore`, en: `Database ${file} is missing, and next to it is one left by an interrupted swap: ${aside.join(', ')}. Do not create a new database. Rename it back to ${name} (with its side files, if any), or restore a backup: npm run restore` });
    else errors.push({ ar: `ملف قاعدة البيانات غير موجود: ${file} (مجلد التشغيل: ${process.cwd()}). شغّل الخادم من مجلد المشروع، أو صحّح DATABASE_URL، أو أنشئ القاعدة: npm run company:init لشركة حقيقية، أو npm run setup لبيانات تجريبية`, en: `Database file not found: ${file} (working directory: ${process.cwd()}). Start the server from the project folder, fix DATABASE_URL, or create the database: npm run company:init for a real company, or npm run setup for demo data` });
    return { errors, warnings };
  }
  if (notSqlite(file)) {
    errors.push({ ar: `ملف قاعدة البيانات تالف (ليس ملف SQLite): ${file}. استعد آخر نسخة احتياطية: npm run restore`, en: `The database file is damaged (not a SQLite file): ${file}. Restore the last backup: npm run restore` });
    return { errors, warnings };
  }
  const db = new PrismaClient({ datasources: { db: { url: fileUrl(file) } } });
  try {
    const m = await migrationState(db, migrationsDir);
    if (m.noTable) errors.push({ ar: `القاعدة ${file} بلا سجل ترحيلات (فارغة أو لم تُبنَ بالترحيلات). جهّزها: npm run company:init لشركة حقيقية، أو npm run setup لبيانات تجريبية`, en: `Database ${file} has no migration history (empty or not built from migrations). Prepare it: npm run company:init for a real company, or npm run setup for demo data` });
    else {
      if (m.failed.length) errors.push({ ar: `ترحيل لم يكتمل في القاعدة: ${m.failed.join(', ')}. استعد آخر نسخة احتياطية (npm run restore) ثم أعد الترحيل.`, en: `A migration did not finish: ${m.failed.join(', ')}. Restore the last backup (npm run restore), then migrate again.` });
      if (m.bundled === null) warnings.push({ ar: 'مجلد prisma/migrations غير موجود مع التشغيل، فلم تُقارن الترحيلات المطبّقة بنسخة الكود.', en: 'prisma/migrations is not available at runtime, so applied migrations were not compared with this release.' });
      if (m.pending.length) errors.push({ ar: `ترحيلات لم تُطبَّق على القاعدة: ${m.pending.join(', ')}. أوقف الخادم ثم: npx tsx scripts/migrate.ts`, en: `Migrations not applied to the database: ${m.pending.join(', ')}. Stop the server, then: npx tsx scripts/migrate.ts` });
      if (m.unknown.length) errors.push({ ar: `القاعدة أحدث من هذه النسخة من الكود (ترحيلات غير موجودة هنا: ${m.unknown.join(', ')}). حدّث الكود، أو استعد نسخة احتياطية مطابقة.`, en: `The database is newer than this release (migrations not shipped here: ${m.unknown.join(', ')}). Update the code, or restore a matching backup.` });
      if (m.modified.length) warnings.push({ ar: `ملفات ترحيل تغيّرت بعد تطبيقها: ${m.modified.join(', ')}. الترحيلات المطبّقة لا تُعدَّل (قد يكون الفرق في نهايات الأسطر فقط).`, en: `Migration files changed after being applied: ${m.modified.join(', ')}. Applied migrations must not be edited (the difference may be line endings only).` });
      if (!m.pending.length) for (const g of await guardProblems(db)) errors.push({ ar: `${g.ar} الإصلاح: أوقف الخادم ثم npx tsx scripts/migrate.ts`, en: `${g.en} Fix: stop the server, then npx tsx scripts/migrate.ts` });
      // مرفقات مسجّلة وملفاتها غير موجودة: غالبًا STORAGE_DIR يشير إلى مجلد آخر
      const table = await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Attachment'`);
      const keys = table.length ? await db.$queryRawUnsafe<{ storageKey: string }[]>('SELECT "storageKey" FROM "Attachment" ORDER BY "id" DESC LIMIT 20') : [];
      const lost = keys.filter((k) => !existsSync(path.join(storage, path.basename(k.storageKey)))).length;
      if (lost) warnings.push({ ar: `${lost} من آخر ${keys.length} مرفقًا مسجّلًا لا يوجد ملفه في ${storage}. تأكد أن STORAGE_DIR يشير إلى مجلد المرفقات الصحيح.`, en: `${lost} of the latest ${keys.length} recorded attachments have no file in ${storage}. Check that STORAGE_DIR points to the right folder.` });
    }
  } catch (e) {
    errors.push({ ar: `تعذرت قراءة قاعدة البيانات ${file}: ${(e as Error).message.replace(/\s+/g, ' ').trim()}`, en: `Could not read the database ${file}.` });
  } finally { await db.$disconnect().catch(() => {}); }
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------
// علامة الخادم العامل: ملف صغير بجانب القاعدة يكتبه الخادم عند الإقلاع. الاستعادة وإعادة التهيئة ترفضان العمل ما دام صاحبه حيًّا،
// لأن استبدال ملف قاعدة مفتوح على Linux ينجح بصمت ويضيع كل ما يكتبه الخادم بعده.
// ---------------------------------------------------------------------------------------------------------------------
export const serverMarkerFile = (dbFile: string) => `${dbFile}.server-pid`;

export function writeServerMarker(dbFile: string) {
  const f = serverMarkerFile(dbFile);
  try {
    writeFileSync(f, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
    process.once('exit', () => { try { if (JSON.parse(readFileSync(f, 'utf8')).pid === process.pid) rmSync(f); } catch { /* أزاله غيرنا */ } });
  } catch { /* العلامة احتياط إضافي: تعذّر كتابتها لا يمنع التشغيل */ }
}

/** الخادم الذي كتب العلامة إن كان ما زال يعمل. علامة قديمة (عملية انتهت، أو كُتبت قبل آخر إقلاع للجهاز) تُهمل. */
export function runningServer(dbFile: string): { pid: number; startedAt: string; file: string } | null {
  const f = serverMarkerFile(dbFile);
  try {
    const m = JSON.parse(readFileSync(f, 'utf8')) as { pid: number; startedAt: string };
    if (!Number.isInteger(m.pid) || m.pid === process.pid) return null;
    if (Date.parse(m.startedAt) < Date.now() - os.uptime() * 1000 - 60_000) return null;
    try { process.kill(m.pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EPERM') return null; }
    return { pid: m.pid, startedAt: m.startedAt, file: f };
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------------
// الإقلاع
// ---------------------------------------------------------------------------------------------------------------------
const lines = (mark: string, notes: Note[]) => notes.map((n) => `  ${mark} ${n.ar}\n    ${n.en}`).join('\n');

/**
 * يُستدعى مرة عند بدء الخادم. في الإنتاج يوقف العملية عند أي خطأ (قبل أن يُخدَم أي طلب)، وفي غيره يطبع فقط.
 * عطل في الفحص نفسه لا يوقف الخادم: الإيقاف لمشكلة مؤكدة فقط.
 */
export async function bootCheck(env: Env = process.env): Promise<Report | null> {
  const report = await check(env);
  // العلامة تُكتب متى بدأ الخادم، ولو أُوقف الفحص أو تعطّل: هي ما يمنع استبدال القاعدة تحته
  const file = sqliteFile(env.DATABASE_URL);
  if (file && existsSync(file)) writeServerMarker(file);
  return report;
}
async function check(env: Env): Promise<Report | null> {
  const mode = env.BOOT_CHECK ?? '';
  if (mode === 'off') return null;
  const production = env.NODE_ENV === 'production';
  let report: Report;
  try {
    const a = checkEnv(env), b = await checkRuntime(env);
    report = { errors: [...a.errors, ...b.errors], warnings: [...a.warnings, ...b.warnings] };
  } catch (e) {
    console.warn(`[masar] تعذر إكمال فحص الإقلاع، والخادم يكمل التشغيل: ${(e as Error).message}\n[masar] The boot check could not complete; the server continues: ${(e as Error).message}`);
    return null;
  }
  // التحذيرات تخص النشر الفعلي: لا تُطبع في التطوير حتى لا تتحول إلى ضجيج
  if (production && report.warnings.length) console.warn(`[masar] تحذيرات الإعداد (${report.warnings.length}) | Configuration warnings:\n${lines('!', report.warnings)}`);
  if (report.errors.length) {
    const stop = production && mode !== 'warn';
    console.error(`[masar] فحص الإقلاع: ${report.errors.length} مشكلة ${stop ? 'تمنع التشغيل' : 'يجب إصلاحها (كانت ستمنع التشغيل في الإنتاج)'} | Boot check: ${report.errors.length} problem(s) ${stop ? 'block startup' : 'to fix (would block startup in production)'}:\n${lines('✗', report.errors)}`);
    if (stop) {
      console.error('[masar] لم يبدأ الخادم. أصلح ما سبق ثم أعد التشغيل. للتشغيل المؤقت مع بقاء التحذير: BOOT_CHECK=warn\n[masar] The server did not start. Fix the above and start again. To start anyway with warnings only: BOOT_CHECK=warn');
      process.exit(1);
    }
  }
  return report;
}
