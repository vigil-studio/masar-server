/**
 * تطبيق الترحيلات بأمان: npx tsx scripts/migrate.ts   (أوقف الخادم أولًا)
 * Prisma ينفّذ ملف الترحيل أمرًا أمرًا بلا معاملة، فعطل في منتصفه يترك قاعدة نصف مرحّلة لا تُكمل ولا تتراجع (P3009).
 * لذلك تُطبَّق هنا على نسخة من القاعدة، وتُفحص، ثم توضع مكان الحالية بإعادة تسمية. أي فشل يترك القاعدة الحالية كما كانت تمامًا.
 * بعد الترحيل تُضمن الفهارس الجزئية (src/lib/env-check.ts). لا شيء ناقص: يطبع ذلك ولا يغيّر شيئًا، فيصلح قبل كل تشغيل.
 */
import './_env';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { guardProblems, leftAside, migrationState } from '../src/lib/env-check';
import { backup } from './backup';
import { OpsError, assertNotInUse, checkFlags, dbFile, failpoint, inspectDb, migrateAndGuard, openDb, removeStaged, requireSpace, run, say, shelve, short, stamp, swapIn, warn } from './_ops';

run(async () => {
  checkFlags(['--server-stopped']);
  const target = dbFile(), fresh = !existsSync(target), staged = `${target}.staging-${stamp()}-${process.pid}`, stopped = process.argv.includes('--server-stopped');
  // انقطاع الكهرباء بين خطوتي التبديل يترك القاعدة باسمها المؤقت. لا تُنشأ قاعدة فارغة مكانها فتبدو البيانات كأنها ضاعت
  const aside = fresh ? leftAside(target) : [];
  if (aside.length) throw new OpsError(
    `القاعدة ${target} غير موجودة، وبجانبها قاعدة من تبديل لم يكتمل: ${aside.join('، ')}. أعد تسميتها إلى ${path.basename(target)} (ومعها ملفاتها الجانبية إن وُجدت)، أو استعد نسخة: npm run restore. لم يتغير شيء.`,
    `Database ${target} is missing, and next to it is one left by an interrupted swap: ${aside.join(', ')}. Rename it back to ${path.basename(target)} (with its side files, if any), or restore a backup: npm run restore. Nothing was changed.`);
  if (!fresh) {
    const db = openDb(target);
    let m: Awaited<ReturnType<typeof migrationState>>, guards: Awaited<ReturnType<typeof guardProblems>>;
    try { m = await migrationState(db); guards = await guardProblems(db); } catch (e) {
      throw new OpsError(`تعذرت قراءة القاعدة ${target} (${short(e)}). لم يتغير شيء. إن كانت تالفة فاستعد آخر نسخة: npm run restore`, `Could not read the database ${target} (${short(e)}). Nothing was changed. If it is damaged, restore the last backup: npm run restore`);
    } finally { await db.$disconnect().catch(() => {}); }
    if (m.unknown.length) throw new OpsError(`القاعدة أحدث من الكود (ترحيلات غير موجودة هنا: ${m.unknown.join(', ')}). حدّث الكود. لم يتغير شيء.`, `The database is newer than this code (migrations not shipped here: ${m.unknown.join(', ')}). Update the code. Nothing was changed.`);
    if (m.failed.length) throw new OpsError(`في القاعدة ترحيل سابق لم يكتمل (${m.failed.join(', ')}). استعد آخر نسخة قبله (npm run restore) ثم أعد هذا الأمر. لم يتغير شيء.`, `The database contains an unfinished migration (${m.failed.join(', ')}). Restore the last backup before it (npm run restore), then run this again. Nothing was changed.`);
    if (!m.pending.length && !guards.length) return say('القاعدة محدّثة وفهارس الضمان في مكانها. لا شيء يُطبَّق.', 'The database is up to date and the guard indexes are in place. Nothing to apply.');
    say(`سيُطبَّق: ${[...m.pending, ...guards.map((g) => g.name)].join(', ')}`, `To apply: ${[...m.pending, ...guards.map((g) => g.name)].join(', ')}`);
    await assertNotInUse(target, stopped);
    // نسخة الأمان + النسخة المجهّزة
    requireSpace(path.dirname(target), statSync(target).size * 2, 'للترحيل', 'the migration');
  }
  mkdirSync(path.dirname(target), { recursive: true });
  let safety: string | null = null, replaced: Awaited<ReturnType<typeof swapIn>>, before = 0;
  try {
    if (!fresh) {
      safety = await backup('before-migrate', { storage: false });
      copyFileSync(path.join(safety, 'masar.db'), staged);
      before = (await inspectDb(staged)).fk;
    }
    await migrateAndGuard(staged);
    failpoint('migrated');
    const info = await inspectDb(staged);
    if (info.integrity !== 'ok' || info.fk > before) throw new OpsError(`القاعدة بعد الترحيل لم تجتز الفحص (السلامة: ${info.integrity.slice(0, 200)}، مخالفات المفاتيح: ${info.fk}، وكانت ${before}).`, `The migrated copy failed its checks (integrity: ${info.integrity.slice(0, 200)}, foreign-key violations: ${info.fk}, was ${before}).`);
    if (info.fk) warn(`في القاعدة ${info.fk} مخالفة للمفاتيح الأجنبية من قبل الترحيل.`, `The database has ${info.fk} foreign-key violation(s) that predate the migration.`);
    if (!fresh) await assertNotInUse(target, stopped);
    replaced = await swapIn({ id: `${stamp()}-${process.pid}`, target, stagedDb: staged, check: async () => { if ((await inspectDb(target)).integrity !== 'ok') throw new Error('post-migration integrity check'); } });
  } catch (e) {
    removeStaged(staged);
    if (!fresh) warn('القاعدة الحالية لم تتغير.', 'The current database was not changed.');
    throw e;
  }
  if (safety) shelve(replaced, safety);
  say(fresh ? `أُنشئت القاعدة: ${target}` : 'اكتمل الترحيل، وفهارس الضمان في مكانها.', fresh ? `Database created: ${target}` : 'Migration complete, guard indexes in place.');
});
