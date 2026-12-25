/**
 * التشغيل: فحص الإقلاع، وفهارس الضمان، والترحيل، والنسخ، والاستعادة، وإعادة التهيئة.
 * كل قاعدة هنا مؤقتة داخل .tmp/ops-audit، وكل سكربت يُشغَّل بمسارات صريحة، فلا تُلمس قاعدة التشغيل ولا مرفقاتها.
 */
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { GUARD_INDEXES, applyGuardIndexes, assertGuardIndexes, bootCheck, checkEnv, checkRuntime, guardProblems, migrationState, runningServer, serverMarkerFile, sqliteFile } from '@/lib/env-check';
import { backup, prune } from '../../scripts/backup';
import { assertNotInUse, inspectDb, lockState, openDb, readManifest, relocate, sha256File, spaceShort, swapIn } from '../../scripts/_ops';
import { runSeed } from '../../scripts/seed';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 600_000 });
const ROOT = path.resolve('.tmp/ops-audit', `run-${Date.now()}`), SRC = path.resolve('prisma', process.env.DATABASE_URL!.slice(5));
const KEYS = ['DATABASE_URL', 'STORAGE_DIR', 'BACKUP_DIR', 'DEMO_ACCOUNTS_FILE', 'MASAR_OPS_FAIL_AT', 'NODE_ENV'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const url = (f: string) => `file:${f.replace(/\\/g, '/')}`;
const put = (env: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
afterEach(() => { put(saved); vi.restoreAllMocks(); });

type World = { dir: string; db: string; storage: string; backups: string; accounts: string; env: Record<string, string> };
let n = 0, template = '';
/** مساحة عمل مستقلة. from: ملف قاعدة يُنسخ إليها (الافتراضي قاعدة تجريبية كاملة بملفات مرفقاتها)، وnull بلا قاعدة. */
function world(from: string | null = template): World {
  const dir = path.join(ROOT, `w${++n}`), w = { dir, db: path.join(dir, 'app.db'), storage: path.join(dir, 'storage'), backups: path.join(dir, 'backups'), accounts: path.join(dir, 'accounts.txt') };
  mkdirSync(w.storage, { recursive: true });
  if (from) cpSync(from, w.db);
  if (from === template) for (const k of keys) writeFileSync(path.join(w.storage, k), `file ${k}`);
  const env = { DATABASE_URL: url(w.db), STORAGE_DIR: w.storage, BACKUP_DIR: w.backups, DEMO_ACCOUNTS_FILE: w.accounts };
  put(env);
  return { ...w, env };
}
let keys: string[] = [];
const script = (w: World, file: string, args: string[] = [], env: Record<string, string> = {}) => new Promise<{ code: number; out: string }>((ok) =>
  execFile(process.execPath, ['node_modules/tsx/dist/cli.mjs', `scripts/${file}`, ...args], { env: { ...process.env, NODE_ENV: 'test', ...w.env, ...env } as NodeJS.ProcessEnv, encoding: 'utf8' }, (e, a, b) => ok({ code: e ? Number(e.code ?? 1) : 0, out: a + b })));
const q = async <T,>(file: string, fn: (db: PrismaClient) => Promise<T>) => { const db = openDb(file); try { return await fn(db); } finally { await db.$disconnect(); } };
/** كل ما في مجلد القاعدة عدا النسخ، للتأكد أنه لم يبقَ أثر ولم يتغير شيء */
const snapshot = (w: World) => JSON.stringify({ top: readdirSync(w.dir).filter((f) => f !== 'backups').sort(), db: existsSync(w.db) ? sha256File(w.db) : null, files: readdirSync(w.storage).sort().map((f) => f + sha256File(path.join(w.storage, f))) });

const MIGRATIONS = readdirSync('prisma/migrations').filter((f) => /^\d/.test(f)).sort();
/** ينشئ قاعدة بأول count من الترحيلات فقط، كما كانت في إصدار سابق */
const deployFirst = (w: World, count: number) => {
  const dir = path.join(w.dir, `schema-${count}`);
  for (const m of MIGRATIONS.slice(0, count)) cpSync(path.join('prisma/migrations', m), path.join(dir, 'migrations', m), { recursive: true });
  cpSync('prisma/migrations/migration_lock.toml', path.join(dir, 'migrations/migration_lock.toml'));
  cpSync('prisma/schema.prisma', path.join(dir, 'schema.prisma'));
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', path.join(dir, 'schema.prisma')], { env: { ...process.env, ...w.env }, stdio: 'pipe' });
  rmSync(dir, { recursive: true });
};
const columns = async (db: PrismaClient, table: string, schema = 'main') => (await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM pragma_table_info('${table}', '${schema}')`)).map((c) => c.name);
const tablesOf = async (db: PrismaClient) => (await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE '!_prisma%' ESCAPE '!' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name`)).map((t) => t.name);
/** قاعدة بمخطط إصدار سابق، فيها صفوف العينة كلها (الأعمدة الموجودة وقتها فقط) وملفات مرفقاتها */
async function olderWorld(count: number): Promise<World> {
  const w = world(null);
  deployFirst(w, count);
  await q(w.db, async (db) => {
    await db.$executeRawUnsafe(`ATTACH '${template.replace(/\\/g, '/')}' AS src`);
    await db.$queryRawUnsafe('PRAGMA foreign_keys = OFF');
    for (const t of await tablesOf(db)) {
      const now = await columns(db, t, 'src'), cols = (await columns(db, t)).filter((c) => now.includes(c)).map((c) => `"${c}"`).join(',');
      await db.$executeRawUnsafe(`INSERT INTO main."${t}" (${cols}) SELECT ${cols} FROM src."${t}"`);
    }
  });
  for (const k of keys) writeFileSync(path.join(w.storage, k), `file ${k}`);
  return w;
}
/** كل صف في كل جدول، بأعمدة محددة: يثبت أن الصفوف بقيت بقيمها لا بعددها فقط */
const dump = (file: string, shape?: Record<string, string[]>) => q(file, async (db) => {
  const out: Record<string, { cols: string[]; rows: string[] }> = {};
  for (const t of shape ? Object.keys(shape) : await tablesOf(db)) {
    const cols = shape?.[t] ?? await columns(db, t);
    out[t] = { cols, rows: (await db.$queryRawUnsafe<{ r: string }[]>(`SELECT ${cols.map((c) => `quote("${c}")`).join(` || ',' || `)} AS r FROM "${t}" ORDER BY rowid`)).map((x) => x.r) };
  }
  return out;
});

beforeAll(async () => {
  mkdirSync(ROOT, { recursive: true });
  template = path.join(ROOT, 'template.db');
  await q(SRC, (db) => db.$executeRawUnsafe(`VACUUM INTO '${template.replace(/\\/g, '/')}'`));
  keys = (await inspectDb(template)).keys;
  expect(keys.length).toBeGreaterThan(0);
});

describe('فحص الإعدادات (env-not-validated-insecure-defaults)', () => {
  const good = { SESSION_SECRET: 'x'.repeat(32), DATABASE_URL: 'file:./a.db' };
  it('الخطأ لما يمنع العمل، والتحذير للضعيف الذي يعمل', () => {
    expect(checkEnv(good)).toEqual({ errors: [], warnings: [] });
    expect(checkEnv({ DATABASE_URL: 'file:./a.db' }).errors).toHaveLength(1);
    expect(checkEnv({ ...good, SESSION_SECRET: 'short' }).errors[0].en).toContain('too short');
    expect(checkEnv({ ...good, SESSION_SECRET: 'short' }).errors[0].en).not.toContain('"short"');
    expect(checkEnv({ ...good, DATABASE_URL: 'postgres://x' }).errors).toHaveLength(1);
    expect(checkEnv({ ...good, COOKIE_SECURE: 'false' }).warnings).toHaveLength(1);
    expect(checkEnv({ ...good, COOKIE_SECURE: 'yes' }).warnings).toHaveLength(1);
    expect(checkEnv({ ...good, CORS_ORIGINS: 'https://a.example, https://b.example/path' }).warnings).toHaveLength(1);
  });
  it('TRUST_PROXY: true أو 1 إلى 9، وغيرها تحذير، وغيابه خلف وكيل تحذير', () => {
    for (const v of ['true', '1', '9']) expect(checkEnv({ ...good, COOKIE_SECURE: 'true', TRUST_PROXY: v }).warnings).toEqual([]);
    for (const v of ['10', 'yes', '-1']) expect(checkEnv({ ...good, TRUST_PROXY: v }).warnings).toHaveLength(1);
    for (const e of [{ COOKIE_SECURE: 'true' }, { RENDER: 'true' }, { RENDER: 'true', TRUST_PROXY: 'false' }]) expect(checkEnv({ ...good, ...e }).warnings).toHaveLength(1);
  });
  it('مسار القاعدة النسبي يُحسب من مجلد prisma كما يفعل Prisma', () => {
    expect(sqliteFile('file:./masar.db')).toBe(path.resolve('prisma/masar.db'));
    expect(sqliteFile('file:../x/a.db?connection_limit=1')).toBe(path.resolve('x/a.db'));
  });
});

describe('فحص الإقلاع (no-schema-check-at-start)', () => {
  it('قاعدة سليمة تمر، وقاعدة غير موجودة خطأ ولا تُنشأ فارغة', async () => {
    const w = world();
    expect(await checkRuntime(w.env)).toEqual({ errors: [], warnings: [] });
    const none = world(null);
    expect((await checkRuntime(none.env)).errors[0].en).toContain('not found');
    expect(existsSync(none.db)).toBe(false);
  });
  it('ترحيل ناقص أو قاعدة أحدث أو مجلد مرفقات خاطئ يُبلَّغ عنه بالاسم', async () => {
    const w = world(), last = (await q(w.db, (db) => migrationState(db))).applied.at(-1)!;
    await q(w.db, (db) => db.$executeRawUnsafe(`UPDATE "_prisma_migrations" SET migration_name = '29990101000000_future' WHERE migration_name = '${last}'`));
    const r = (await checkRuntime({ ...w.env, STORAGE_DIR: path.join(w.dir, 'other') }));
    expect(r.errors.some((e) => e.en.includes(last))).toBe(true);
    expect(r.errors.some((e) => e.en.includes('29990101000000_future'))).toBe(true);
    expect(r.warnings.some((e) => e.en.includes('have no file'))).toBe(true);
  });
  it('في الإنتاج يوقف الخادم، وفي التطوير يطبع فقط، وBOOT_CHECK=warn يكمل', async () => {
    const w = world(null), exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never), err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { ...w.env, SESSION_SECRET: 'x'.repeat(32) };
    await expect(bootCheck({ ...env, NODE_ENV: 'production' })).rejects.toThrow('exit');
    expect(exit).toHaveBeenCalledWith(1);
    expect((await bootCheck({ ...env, NODE_ENV: 'development' }))!.errors).toHaveLength(1);
    expect((await bootCheck({ ...env, NODE_ENV: 'production', BOOT_CHECK: 'warn' }))!.errors).toHaveLength(1);
    expect(await bootCheck({ ...env, NODE_ENV: 'production', BOOT_CHECK: 'off' })).toBeNull();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toContain('npm run setup');
  });
});

describe('تبديل انقطع في منتصفه', () => {
  it('القاعدة نُحّيت ولم توضع الجديدة: الرسالة تدل على الاسترجاع، لا على إنشاء قاعدة تجريبية مكانها', async () => {
    const w = world(); renameSync(w.db, `${w.db}.replaced-1`); writeFileSync(`${w.db}.replaced-1-wal`, 'w');
    const [e] = (await checkRuntime(w.env)).errors;
    expect(e.en).toContain('.replaced-1'); expect(e.en).toContain('npm run restore'); expect(e.en + e.ar).not.toContain('setup'); expect(e.en).not.toContain('replaced-1-wal');
  });
  it('المرفقات نُحّيت ومجلدها فارغ أو غائب: خطأ يمنع التشغيل، ولا يُنشأ مجلد فارغ مكانها', async () => {
    const w = world(); renameSync(w.storage, `${w.storage}.replaced-1`);
    expect((await checkRuntime(w.env)).errors.some((e) => e.en.includes('interrupted restore'))).toBe(true); expect(existsSync(w.storage)).toBe(false);
    mkdirSync(w.storage); expect((await checkRuntime(w.env)).errors.some((e) => e.en.includes('interrupted restore'))).toBe(true);
    renameSync(`${w.storage}.replaced-1`, path.join(w.storage, 'x')); expect((await checkRuntime(w.env)).errors).toEqual([]);
  });
  it('علامة الخادم تُكتب حتى مع BOOT_CHECK=off', async () => {
    const w = world(); await bootCheck({ ...w.env, NODE_ENV: 'production', BOOT_CHECK: 'off' });
    expect(existsSync(`${w.db}.server-pid`)).toBe(true);
  });
});

describe('فهارس الضمان (partial-indexes-outside-schema)', () => {
  it('الترحيلات تنشئها كلها بالتعريف نفسه، وكل فهرس ux_ معرّف في المصدر الواحد', async () => {
    await q(SRC, async (db) => {
      expect(await guardProblems(db)).toEqual([]);
      const live = await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ux!_%' ESCAPE '!' ORDER BY name`);
      expect(live.map((r) => r.name)).toEqual(GUARD_INDEXES.map((g) => g.name).sort());
    });
  });
  it('يكشف الناقص والذي فقد شرطه، ويعيد الناقص فقط ولا يستبدل المختلف', async () => {
    const w = world();
    await q(w.db, async (db) => {
      await db.$executeRawUnsafe('DROP INDEX "ux_custody_open_vehicle"');
      await db.$executeRawUnsafe('DROP INDEX "ux_downtime_open"');
      await db.$executeRawUnsafe('CREATE INDEX "ux_downtime_open" ON "Downtime"("vehicleId")');
      expect((await guardProblems(db)).map((p) => p.name)).toEqual(['ux_custody_open_vehicle', 'ux_downtime_open']);
      expect((await checkRuntime(w.env)).errors).toHaveLength(2);
      expect(await applyGuardIndexes(db)).toEqual(['ux_custody_open_vehicle']);
      await expect(assertGuardIndexes(db)).rejects.toThrow('ux_downtime_open');
      const c = await db.custody.findFirstOrThrow({ where: { status: 'ACTIVE' } }), { id: _id, ...copy } = c;
      await expect(db.custody.create({ data: copy })).rejects.toMatchObject({ code: 'P2002' });
    });
  });
});

describe('الترحيل (migrations-not-atomic)', () => {
  it.each(['scripts/migrate.ts', 'prisma migrate deploy'])('ترحيلا 25 ديسمبر على قاعدة أقدم فيها بيانات: كل صف يبقى بقيمه وكل فهرس ux_ يبقى (%s)', async (how) => {
    const first = MIGRATIONS.indexOf('20261225090000_revoked_sessions');
    expect(MIGRATIONS.slice(first, first + 2)).toEqual(['20261225090000_revoked_sessions', '20261225130000_audit_guards']);
    const w = await olderWorld(first), before = await dump(w.db);
    expect((await q(w.db, (db) => migrationState(db))).pending).toEqual(MIGRATIONS.slice(first));
    expect(before.Expense.cols).not.toContain('rev');
    for (const t of ['Company', 'User', 'Vehicle', 'Custody', 'Issue', 'Expense', 'OdometerReading', 'VehicleDocument', 'OrderRow', 'Attachment']) expect(before[t].rows.length, t).toBeGreaterThan(0);
    if (how === 'scripts/migrate.ts') { const r = await script(w, 'migrate.ts'); expect(r.code, r.out).toBe(0); }
    else execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, ...w.env }, stdio: 'pipe' });
    expect(await dump(w.db, Object.fromEntries(Object.entries(before).map(([t, d]) => [t, d.cols])))).toEqual(before);
    await q(w.db, async (db) => {
      expect((await migrationState(db)).pending).toEqual([]);
      expect(await guardProblems(db)).toEqual([]);
      expect(await db.expense.count({ where: { rev: { not: 0 } } })).toBe(0);
      expect(await db.issue.count({ where: { clientKey: { not: null } } })).toBe(0);
      expect(await db.revokedSession.count()).toBe(0);
    });
    expect(await checkRuntime(w.env)).toEqual({ errors: [], warnings: [] });
  });
  it('فهرس ضمان ناقص بلا ترحيل ناقص: الإقلاع يسميه، وسكربت الترحيل يعيده', async () => {
    const w = world();
    await q(w.db, (db) => db.$executeRawUnsafe('DROP INDEX "ux_document_current"'));
    const { errors } = await checkRuntime(w.env);
    expect(errors).toHaveLength(1);
    expect(errors[0].en).toMatch(/ux_document_current is missing.*scripts\/migrate\.ts/);
    const r = await script(w, 'migrate.ts');
    expect(r.code, r.out).toBe(0);
    expect(await checkRuntime(w.env)).toEqual({ errors: [], warnings: [] });
  });
  it('قاعدة غائبة وبجانبها قاعدة من تبديل انقطع: لا تُنشأ قاعدة فارغة', async () => {
    const w = world();
    cpSync(w.db, `${w.db}.replaced-1`); rmSync(w.db);
    const r = await script(w, 'migrate.ts');
    expect(r.code).toBe(1); expect(r.out).toContain('app.db.replaced-1');
    expect(existsSync(w.db)).toBe(false);
  });
  it('فشل في منتصف ترحيل يترك القاعدة كما كانت، وبعد معالجة السبب يكتمل وتبقى البيانات', async () => {
    const w = world(null);
    deployFirst(w, 1);
    await q(w.db, async (db) => {
      await db.$executeRawUnsafe(`INSERT INTO "Company"("id","name","nameEn","isDemo") VALUES (1,'شركة اختبار','Test company',0)`);
      await db.$executeRawUnsafe(`INSERT INTO "Role"("id","companyId","key","nameAr","nameEn","kind","permissions","system") VALUES (1,1,'ops','تشغيل','Ops','STAFF','["issues.view","issues.manage"]',1)`);
    });
    deployFirst(w, 2);
    // تعارض حقيقي في ترحيل follow_up: المزوّد بالاسمين القديم والجديد للشركة نفسها
    await q(w.db, (db) => db.$executeRawUnsafe(`INSERT INTO "ProviderLink"("companyId","provider","kind") VALUES (1,'AWL','TRACKING'),(1,'AWTL','TRACKING')`));
    const before = sha256File(w.db);
    const bad = await script(w, 'migrate.ts');
    expect(bad.code, bad.out).toBe(1);
    expect(bad.out).toContain('20261223180000_follow_up');
    expect(sha256File(w.db)).toBe(before);
    expect(readdirSync(w.dir).filter((f) => f.includes('staging') || f.includes('replaced'))).toEqual([]);
    expect(await q(w.db, async (db) => (await migrationState(db)).failed)).toEqual([]);

    await q(w.db, (db) => db.$executeRawUnsafe(`DELETE FROM "ProviderLink" WHERE "provider" = 'AWL'`));
    const good = await script(w, 'migrate.ts');
    expect(good.code, good.out).toBe(0);
    await q(w.db, async (db) => {
      expect((await migrationState(db)).pending).toEqual([]);
      expect(await guardProblems(db)).toEqual([]);
      expect((await db.company.findFirstOrThrow()).name).toBe('شركة اختبار');
      expect(JSON.parse((await db.role.findFirstOrThrow()).permissions)).toEqual(expect.arrayContaining(['issues.view', 'accidents.view', 'accidents.manage', 'documents.view']));
    });
    expect(readdirSync(w.backups).filter((d) => d.includes('before-migrate')).length).toBe(2);
    const again = await script(w, 'migrate.ts');
    expect(again.out).toContain('Nothing to apply');
    expect(readdirSync(w.backups).length).toBe(2);
  });
  it('ملفات الترحيل المتعددة الأوامر الجديدة داخل معاملة', () => {
    // القديمة مطبّقة عند العملاء فلا تُعدَّل، ويحميها scripts/migrate.ts
    for (const m of MIGRATIONS.filter((f) => f >= '20261225100000')) {
      const sql = readFileSync(path.join('prisma/migrations', m, 'migration.sql'), 'utf8').replace(/^\s*--.*$/gm, '').trim();
      expect(sql, m).toMatch(/^BEGIN;[\s\S]*COMMIT;$/);
    }
  });
});

describe('النسخ الاحتياطي (backup-full-copy-no-retention)', () => {
  it('نسخة مفحوصة ببيان وبصمة، والثانية في اللحظة نفسها لا تصطدم، والمرفق الموجود لا يُنسخ من جديد', async () => {
    const w = world(), [a, b] = await Promise.all([backup('manual'), backup('manual')]);
    expect(a).not.toBe(b);
    const m = readManifest(a)!;
    expect(m.db).toMatchObject({ mode: 'vacuum', integrity: 'ok', fkViolations: 0, sha256: sha256File(path.join(a, 'masar.db')) });
    expect(m.storage).toMatchObject({ included: true, files: keys.length, missingForAttachments: 0 });
    writeFileSync(path.join(w.storage, 'new.pdf'), 'new');
    const c = await backup('manual');
    expect(readManifest(c)!.storage).toMatchObject({ files: keys.length + 1, linked: keys.length });
    expect(statSync(path.join(c, 'storage', keys[0])).nlink).toBeGreaterThan(1);
    expect(statSync(path.join(w.storage, keys[0])).nlink).toBe(1); // البيانات الحية لا ترتبط بالنسخ
  });
  it('الحذف بطلب صريح، ولا يمس إلا ما أنشأه السكربت بالتسمية نفسها، والباقي يبقى كاملًا', async () => {
    const w = world(), old = await backup('nightly'), keep = await backup('nightly'), other = await backup('manual');
    const foreign = path.join(w.backups, '2020-01-01T00-00-00-nightly'), partial = path.join(w.backups, '2020-01-01T00-00-01-nightly.partial');
    mkdirSync(foreign); mkdirSync(partial); writeFileSync(path.join(foreign, 'keep.txt'), 'x');
    expect(prune('nightly', 1)).toEqual([old]);
    for (const d of [keep, other, foreign, partial]) expect(existsSync(d), d).toBe(true);
    expect(readFileSync(path.join(keep, 'storage', keys[0]), 'utf8')).toBe(`file ${keys[0]}`); // حذف القديمة لا يحذف ملفًا مشتركًا
  });
  it('قاعدة تالفة: النسخ اليدوي يفشل بلا أثر، ونسخة الأمان تحفظ الملف الخام مع ملفاته الجانبية', async () => {
    const w = world();
    writeFileSync(w.db, Buffer.alloc(8192, 7)); writeFileSync(`${w.db}-journal`, 'j');
    expect((await checkRuntime(w.env)).errors[0].en).toContain('damaged');
    expect(await lockState(w.db)).toBe('damaged');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(backup('manual')).rejects.toThrow('No backup was saved');
    expect(readdirSync(w.backups)).toEqual([]);
    const d = await backup('before-restore', { storage: false, rawFallback: true });
    expect(readManifest(d)!.db.mode).toBe('raw-copy');
    expect(sha256File(path.join(d, 'masar.db'))).toBe(sha256File(w.db));
    expect(existsSync(path.join(d, 'masar.db-journal'))).toBe(true);
  });
  it('مرفق يُرفع أثناء نسخ القاعدة يدخل النسخة مع سجله', async () => {
    const w = world(), a = await q(w.db, (db) => db.attachment.findFirstOrThrow()), { id: _id, ...row } = a, run = backup('manual');
    // الملف يُكتب قبل سجله كما في withStoredFiles
    writeFileSync(path.join(w.storage, 'late.pdf'), 'late');
    await q(w.db, (db) => db.attachment.create({ data: { ...row, storageKey: 'late.pdf' } }));
    const dir = await run;
    expect(existsSync(path.join(dir, 'storage/late.pdf'))).toBe(true); // سواء لحق سجله بالنسخة أو لا
    expect(readManifest(dir)!.storage.missingForAttachments).toBe(0);
  });
  it('مجلد النسخ على قرص آخر: يُنقل بالنسخ والمطابقة، ولا يُزال الأصل إن فشل', () => {
    const w = world(), to = path.join(w.dir, 'far'), exdev = () => { throw Object.assign(new Error('x'), { code: 'EXDEV' }); };
    relocate(w.storage, to, exdev);
    expect(existsSync(w.storage)).toBe(false);
    expect(readFileSync(path.join(to, keys[0]), 'utf8')).toBe(`file ${keys[0]}`);
    expect(() => relocate(to, path.join(w.dir, 'x'), () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); })).toThrow();
    expect(readdirSync(to).length).toBe(keys.length);
  });
  it('هامش المساحة', () => { expect(spaceShort(100e6, 100e6)).toBe(true); expect(spaceShort(100e6, 200e6)).toBe(false); });
});

describe('الاستعادة (restore-unsafe-nonatomic)', () => {
  it('أي عطل أثناء التبديل يعيد كل شيء كما كان', async () => {
    const w = world(), staged = path.join(w.dir, 'staged.db'), stagedStorage = path.join(w.dir, 'staged-storage');
    writeFileSync(`${w.db}-wal`, 'w');
    for (const at of ['db-swapped', 'swapped', 'check']) {
      cpSync(template, staged); mkdirSync(stagedStorage, { recursive: true });
      const before = snapshot(w);
      put({ MASAR_OPS_FAIL_AT: at });
      await expect(swapIn({ id: 't', target: w.db, stagedDb: staged, storage: w.storage, stagedStorage, check: async () => { if (at === 'check') throw new Error('check'); } })).rejects.toThrow('put back');
      expect(snapshot(w), at).toBe(before);
    }
  });
  it('يرفض والقاعدة مقفلة أو علامة خادم حي موجودة، ويهمل العلامة القديمة', async () => {
    const w = world();
    await q(w.db, async (db) => {
      await db.$executeRawUnsafe('BEGIN IMMEDIATE');
      expect(await lockState(w.db)).toBe('busy');
      await expect(assertNotInUse(w.db, true)).rejects.toThrow('in use');
      await db.$executeRawUnsafe('ROLLBACK');
    });
    expect(await lockState(w.db)).toBe('free');
    writeFileSync(serverMarkerFile(w.db), JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString() }));
    await expect(assertNotInUse(w.db, false)).rejects.toThrow('server is running');
    await assertNotInUse(w.db, true);
    writeFileSync(serverMarkerFile(w.db), JSON.stringify({ pid: 2 ** 30, startedAt: new Date().toISOString() }));
    expect(runningServer(w.db)).toBeNull();
  });
  it('تعمل والقاعدة الحالية تالفة: تحفظها خامًا، وتُبعد -journal/-wal/-shm معها، وتُرحّل نسخة أقدم', async () => {
    // نسخة من إصدار سابق: بلا آخر ترحيل وبلا أحد فهارس الضمان
    const w = await olderWorld(MIGRATIONS.length - 1), last = MIGRATIONS.at(-1)!;
    await q(w.db, (db) => db.$executeRawUnsafe('DROP INDEX "ux_import_hash"'));
    const old = await inspectDb(w.db), copy = await backup('manual'), damaged = Buffer.alloc(20000, 9);
    writeFileSync(w.db, damaged);
    for (const s of ['-journal', '-wal', '-shm']) writeFileSync(w.db + s, `old${s}`);
    rmSync(path.join(w.storage, keys[0]));
    const r = await script(w, 'restore.ts', [copy, '--yes']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(last);
    const now = await inspectDb(w.db);
    expect(now.integrity).toBe('ok');
    expect({ ...now.tables, _prisma_migrations: 0 }).toMatchObject({ ...old.tables, _prisma_migrations: 0 });
    expect(await checkRuntime(w.env)).toEqual({ errors: [], warnings: [] });
    expect(readdirSync(w.dir).sort()).toEqual(['app.db', 'backups', 'storage']);
    const shelf = path.join(w.backups, readdirSync(w.backups).find((d) => d.includes('before-restore'))!);
    expect(readManifest(shelf)!.db.mode).toBe('raw-copy');
    expect(readFileSync(path.join(shelf, 'replaced/masar.db')).equals(damaged)).toBe(true);
    for (const s of ['-journal', '-wal', '-shm']) expect(readFileSync(path.join(shelf, `replaced/masar.db${s}`), 'utf8')).toBe(`old${s}`);
    expect(readdirSync(path.join(shelf, 'storage')).length).toBe(keys.length - 1);
  });
  it('تعمل والقاعدة الحالية تُفتح لكن صفحاتها تالفة', async () => {
    const w = world(), copy = await backup('manual'), good = await dump(w.db), raw = readFileSync(w.db);
    raw.fill(0xaa, 4096 * 3, 4096 * 40);
    writeFileSync(w.db, raw);
    const r = await script(w, 'restore.ts', [copy, '--yes']);
    expect(r.code, r.out).toBe(0);
    expect(await dump(w.db)).toEqual(good);
    const shelf = path.join(w.backups, readdirSync(w.backups).find((d) => d.includes('before-restore'))!);
    expect(readManifest(shelf)!.db.mode).toBe('raw-copy');
    expect(readFileSync(path.join(shelf, 'masar.db')).equals(raw)).toBe(true);
  });
  it('ترفض نسخة تغيّر ملفها أو نقصت مرفقاتها، ولا تغيّر شيئًا', async () => {
    const w = world(), copy = await backup('manual'), before = snapshot(w);
    rmSync(path.join(copy, 'storage', keys[0]));
    const gap = await script(w, 'restore.ts', [copy, '--yes']);
    expect(gap.code).toBe(1); expect(gap.out).toContain('incomplete');
    truncateSync(path.join(copy, 'masar.db'), 4096);
    const cut = await script(w, 'restore.ts', [copy, '--yes']);
    expect(cut.code).toBe(1); expect(cut.out).toContain('hash');
    expect(snapshot(w)).toBe(before);
  });
  it('ما يبقى من الاستعادة وما بجانب القاعدة مستثنى من git (restore-leftovers-not-gitignored)', () => {
    const paths = ['prisma/masar.db.replaced-1', 'prisma/masar.db.replaced-1-journal', 'prisma/masar.db.staging-1', 'prisma/masar.db-wal', 'prisma/masar.db-shm', 'prisma/masar.db-journal', 'prisma/masar.db.server-pid', 'storage.replaced-1/a.pdf', 'storage.staging-1/a.pdf', 'storage.seeding-1/a.pdf', 'backups/x/masar.db', 'demo-accounts.local.txt.new', '.env.production'];
    const out = execFileSync('git', ['check-ignore', '--no-index', ...paths], { encoding: 'utf8' }).trim().split(/\r?\n/);
    expect(out).toEqual(paths);
    expect(execFileSync('git', ['ls-files', '-ci', '--exclude-standard'], { encoding: 'utf8' })).toBe(''); // لا ملف متتبَّع صار مستثنى
  });
});

describe('البيانات التجريبية', () => {
  it('التعبئة كلها أو لا شيء (seed-not-atomic)', async () => {
    const w = world(null);
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, ...w.env }, stdio: 'pipe' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    writeFileSync(w.accounts, 'previous');
    await q(w.db, async (db) => {
      put({ MASAR_OPS_FAIL_AT: 'seeded' });
      await expect(runSeed(db)).rejects.toThrow('failpoint');
      expect(await db.company.count()).toBe(0);
      expect(await db.user.count()).toBe(0);
      expect(readdirSync(w.storage)).toEqual([]);
      expect(readFileSync(w.accounts, 'utf8')).toBe('previous');
      put({ MASAR_OPS_FAIL_AT: undefined });
      await runSeed(db);
      expect(await db.company.count()).toBe(1);
      expect(readFileSync(w.accounts, 'utf8')).toContain('0500000001');
    });
    expect(process.env.STORAGE_DIR).toBe(w.storage);
    expect(readdirSync(w.dir).sort()).toEqual(['accounts.txt', 'app.db', 'storage']);
    expect(await checkRuntime(w.env)).toEqual({ errors: [], warnings: [] });
  });
  it('إعادة التهيئة ترفض قاعدة شركة فعلية وترفض الإنتاج (demo-reset-no-demo-guard)', async () => {
    const w = world();
    const prod = await script(w, 'reset-demo.ts', ['--yes'], { NODE_ENV: 'production' });
    expect(prod.code).toBe(1); expect(prod.out).toContain('NODE_ENV=production');
    await q(w.db, (db) => db.company.updateMany({ data: { isDemo: false } }));
    const before = snapshot(w);
    for (const args of [['--yes'], ['--yes', '--replace-real-data=other.db']]) {
      const r = await script(w, 'reset-demo.ts', args);
      expect(r.code).toBe(1); expect(r.out).toContain('--replace-real-data=app.db');
    }
    expect(snapshot(w)).toBe(before);
    expect(existsSync(w.backups)).toBe(false);
  });
  it('إعادة التهيئة على قاعدة تجريبية تبني قاعدة جديدة وتحفظ القديمة', async () => {
    const w = world();
    await q(w.db, (db) => db.company.updateMany({ data: { name: 'قبل' } }));
    const r = await script(w, 'reset-demo.ts', ['--yes']);
    expect(r.code, r.out).toBe(0);
    await q(w.db, async (db) => { expect(await db.company.count({ where: { name: 'قبل' } })).toBe(0); expect(await db.vehicle.count()).toBe(8); });
    expect(await checkRuntime(w.env)).toEqual({ errors: [], warnings: [] });
    const [dir] = readdirSync(w.backups);
    expect(await q(path.join(w.backups, dir, 'masar.db'), (db) => db.company.count({ where: { name: 'قبل' } }))).toBe(1);
    expect(existsSync(path.join(w.storage, keys[0]))).toBe(true);
    expect(readdirSync(w.dir).sort()).toEqual(['accounts.txt', 'app.db', 'backups', 'storage']);
  });
});

describe('التوثيق يطابق الكود', () => {
  it('جدول API.md يذكر كل مسار وطريقة في src/app/api/v1، ولا يذكر غيرها', () => {
    const base = 'src/app/api/v1';
    const routes = readdirSync(base, { recursive: true, encoding: 'utf8' }).filter((f) => path.basename(f) === 'route.ts').flatMap((f) =>
      [...readFileSync(path.join(base, f), 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => `${m[1]} /api/v1/${path.dirname(f).replace(/\\/g, '/').replace(/\[(\w+)\]/g, ':$1')}`)).sort();
    const doc = [...readFileSync('API.md', 'utf8').matchAll(/^\| (GET|POST|PUT|PATCH|DELETE) \| `(\/api\/v1\/[^`?]+)/gm)].map((m) => `${m[1]} ${m[2]}`).sort();
    expect(doc).toEqual(routes);
  });
  it('كل متغير في .env.example مشروح في README', () => {
    const vars = [...readFileSync('.env.example', 'utf8').matchAll(/^#? ?([A-Z_]{4,})=/gm)].map((m) => m[1]), readme = readFileSync('README.md', 'utf8');
    expect(vars.length).toBeGreaterThan(8);
    for (const v of vars) expect(readme, v).toContain(`\`${v}\``);
  });
});
