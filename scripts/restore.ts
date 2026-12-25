/**
 * استعادة نسخة احتياطية: npm run restore -- "backups/<المجلد>" --yes   (أوقف الخادم أولًا)
 * تُجهَّز النسخة بجانب البيانات الحالية وتُفحص وتُرحَّل، ثم تُبدَّل بإعادة تسمية فقط. البيانات الحالية لا تُمس قبل اكتمال البديل،
 * وأي عطل في أي خطوة يعيد كل شيء كما كان. الترتيب:
 *  1) فحوص بلا أي تغيير: النسخة موجودة وبصمتها مطابقة، والقاعدة الحالية غير مستخدمة (علامة الخادم + قفل حصري)، والمساحة تكفي.
 *  2) تجهيز: نسخ قاعدة النسخة ومرفقاتها إلى أسماء مؤقتة على القرص نفسه.
 *  3) فحص المجهَّز: integrity_check، ثم تطبيق الترحيلات الناقصة وفهارس الضمان عليه، ثم foreign_key_check ووجود ملف كل مرفق مسجّل.
 *  4) نسخة أمان من القاعدة الحالية. إن كانت تالفة لا تُقرأ يُحفظ ملفها كما هو، ولا يمنع ذلك الاستعادة.
 *  5) التبديل والفحص الأخير على القاعدة في مكانها. القاعدة القديمة وملفاتها الجانبية (-journal/-wal/-shm) ومجلد المرفقات القديم
 *     تُنقل إلى مجلد نسخة الأمان داخل backups/ (لا تبقى في مجلد المشروع ولا تُحذف).
 * خيارات: ‎--server-stopped‎ (علامة خادم قديمة) · ‎--accept-incomplete‎ (نسخة فيها مرفقات ناقصة أو مخالفات مفاتيح) · ‎--skip-migrate‎ (بلا ترحيل).
 */
import './_env';
import { copyFileSync, cpSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { guardProblems, migrationState } from '../src/lib/env-check';
import { backup } from './backup';
import { OpsError, SIDECARS, assertNotInUse, backupRoot, checkFlags, dbFile, dirStats, failpoint, inspectDb, mb, migrateAndGuard, missingFiles, openDb, readManifest, removeStaged, requireSpace, run, say, sha256File, shelve, short, stamp, storagePath, swapIn, warn, type DbInfo } from './_ops';

run(async () => {
  checkFlags(['--yes', '--server-stopped', '--accept-incomplete', '--skip-migrate']);
  const has = (f: string) => process.argv.includes(f), src = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!src || !existsSync(path.join(src, 'masar.db'))) throw new OpsError('حدد مجلد نسخة احتياطية صحيح: npm run restore -- "backups/<المجلد>" --yes', 'Give a valid backup folder: npm run restore -- "backups/<folder>" --yes');
  if (!has('--yes')) throw new OpsError('الاستعادة تستبدل البيانات الحالية. أوقف الخادم أولًا ثم أعد التشغيل مع --yes. ستُحفظ نسخة من الحالية قبل الاستبدال.', 'Restore replaces the current data. Stop the server first, then run again with --yes. The current data is saved before it is replaced.');

  const from = path.resolve(src), target = dbFile(), storage = storagePath(), id = `${stamp()}-${process.pid}`;
  const backupDb = path.join(from, 'masar.db'), backupStorage = existsSync(path.join(from, 'storage')) ? path.join(from, 'storage') : null;
  const stagedDb = `${target}.staging-${id}`, stagedStorage = backupStorage ? `${storage}.staging-${id}` : null;

  // 1) فحوص بلا أي تغيير
  if (from.endsWith('.partial')) throw new OpsError('هذا مجلد نسخة لم تكتمل (‎.partial‎). اختر نسخة مكتملة.', 'This is an unfinished backup folder (.partial). Choose a complete one.');
  const manifest = readManifest(from);
  if (manifest?.db.sha256 && sha256File(backupDb) !== manifest.db.sha256) throw new OpsError('ملف القاعدة في هذه النسخة تغيّر بعد إنشائها (بصمته لا تطابق manifest.json). لم يتغير شيء. اختر نسخة أخرى.', 'The database file in this backup changed after it was created (its hash does not match manifest.json). Nothing was changed. Choose another backup.');
  if (manifest?.db.mode === 'raw-copy') warn('هذه نسخة خام من قاعدة تعذرت قراءتها عند حفظها. ستُفحص، وتُرفض إن لم تكن سليمة.', 'This is a raw copy of a database that was unreadable when saved. It will be checked, and refused unless sound.');
  await assertNotInUse(target, has('--server-stopped'));
  const need = dirStats(from).bytes + (existsSync(target) ? statSync(target).size : 0);
  for (const d of new Set([path.dirname(target), path.dirname(storage), backupRoot()])) requireSpace(d, need, 'للاستعادة', 'the restore');

  let safety: string | null = null, replaced: Awaited<ReturnType<typeof swapIn>>, info: DbInfo;
  try {
    // 2) التجهيز
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(backupDb, stagedDb);
    // نسخة خام من قاعدة تعطلت أثناء الكتابة: ملفها الجانبي جزء منها، وبلاه تكون القاعدة ناقصة
    for (const s of SIDECARS) if (existsSync(backupDb + s)) copyFileSync(backupDb + s, stagedDb + s);
    if (stagedStorage) cpSync(backupStorage!, stagedStorage, { recursive: true });
    failpoint('staged');

    // 3) فحص المجهَّز وترحيله
    try { info = await inspectDb(stagedDb); } catch (e) { throw new OpsError(`قاعدة النسخة الاحتياطية لا تُقرأ (${short(e)}). لم يتغير شيء. اختر نسخة أخرى.`, `The backup database is unreadable (${short(e)}). Nothing was changed. Choose another backup.`); }
    if (info.integrity !== 'ok') throw new OpsError(`قاعدة النسخة الاحتياطية تالفة (integrity_check: ${info.integrity.slice(0, 200)}). لم يتغير شيء. اختر نسخة أخرى.`, 'The backup database is damaged (integrity_check failed). Nothing was changed. Choose another backup.');
    if (!has('--skip-migrate')) {
      const db = openDb(stagedDb);
      const m = await migrationState(db).finally(() => db.$disconnect());
      if (m.unknown.length) throw new OpsError(`هذه النسخة من إصدار أحدث من الكود الحالي (ترحيلات غير موجودة هنا: ${m.unknown.join(', ')}). حدّث الكود أولًا. لم يتغير شيء.`, `This backup comes from a newer release than this code (migrations not shipped here: ${m.unknown.join(', ')}). Update the code first. Nothing was changed.`);
      if (m.failed.length) throw new OpsError(`في هذه النسخة ترحيل لم يكتمل (${m.failed.join(', ')}). اختر نسخة أقدم منه. لم يتغير شيء.`, `This backup contains an unfinished migration (${m.failed.join(', ')}). Choose an older backup. Nothing was changed.`);
      if (m.pending.length) say(`النسخة أقدم من الكود: تُطبَّق عليها ${m.pending.length} ترحيلات قبل وضعها (${m.pending.join(', ')}).`, `The backup is older than the code: applying ${m.pending.length} migration(s) to it before it goes live.`);
      const created = await migrateAndGuard(stagedDb);
      if (created.length) say(`أُعيد إنشاء فهارس ضمان ناقصة: ${created.join(', ')}`, `Recreated missing guard indexes: ${created.join(', ')}`);
      info = await inspectDb(stagedDb);
      if (info.integrity !== 'ok') throw new OpsError('فشل فحص سلامة القاعدة بعد ترحيلها. لم يتغير شيء.', 'The database failed its integrity check after migration. Nothing was changed.');
    }
    const lost = missingFiles(info.keys, stagedStorage ?? storage);
    // نسخة نُقلت من جهاز آخر وانقطع نقلها: الأعداد أقل مما كُتب عند إنشائها
    const have = stagedStorage ? dirStats(stagedStorage) : { files: 0, bytes: 0 }, fewer = manifest?.storage.included && (have.files < manifest.storage.files || have.bytes < manifest.storage.bytes);
    const gaps = [fewer ? [`المرفقات ناقصة عما في manifest.json (${have.files} من ${manifest!.storage.files} ملفًا)`, `attachments are fewer than manifest.json records (${have.files} of ${manifest!.storage.files} file(s))`] : null, info.fk ? [`${info.fk} مخالفة للمفاتيح الأجنبية`, `${info.fk} foreign-key violation(s)`] : null, lost.length ? [`${lost.length} مرفقًا مسجّلًا بلا ملف`, `${lost.length} recorded attachment(s) without a file`] : null].filter((g): g is string[] => !!g);
    if (gaps.length && !has('--accept-incomplete')) throw new OpsError(
      `النسخة غير مكتملة: ${gaps.map((g) => g[0]).join('، ')}. لم يتغير شيء. اختر نسخة أخرى، أو أضف --accept-incomplete لاستعادتها كما هي.`,
      `The backup is incomplete: ${gaps.map((g) => g[1]).join(', ')}. Nothing was changed. Choose another backup, or add --accept-incomplete to restore it as it is.`);
    if (gaps.length) warn(`تُستعاد النسخة مع نواقصها بطلبك: ${gaps.map((g) => g[0]).join('، ')}`, `Restoring with known gaps as requested: ${gaps.map((g) => g[1]).join(', ')}`);

    // 4) نسخة أمان من القاعدة الحالية. مجلد المرفقات الحالي لا يُنسخ هنا: يُنقل هو نفسه إلى مجلد نسخة الأمان بعد التبديل.
    try {
      safety = await backup('before-restore', { storage: false, rawFallback: true });
      say(`حُفظت نسخة من القاعدة الحالية في: ${safety}`, `The current database was saved to: ${safety}`);
    } catch (e) {
      warn(`تعذر أخذ نسخة أمان (${short(e)}). الاستعادة تكمل: الملفات الحالية تُنقل ولا تُحذف.`, `Could not take the safety copy (${short(e)}). The restore continues: current files are moved, not deleted.`);
    }

    // 5) التبديل، والفحص الأخير على القاعدة في مكانها
    await assertNotInUse(target, has('--server-stopped'));
    const expect = JSON.stringify(info.tables);
    replaced = await swapIn({
      id, target, stagedDb, storage, stagedStorage,
      check: async () => {
        const live = await inspectDb(target);
        if (live.integrity !== 'ok' || JSON.stringify(live.tables) !== expect) throw new Error('post-restore check: database differs from the verified copy');
        if (!has('--accept-incomplete') && missingFiles(live.keys, storage).length) throw new Error('post-restore check: attachment files missing');
        if (!has('--skip-migrate')) { const db = openDb(target); const bad = await guardProblems(db).finally(() => db.$disconnect()); if (bad.length) throw new Error(`post-restore check: ${bad.map((b) => b.en).join(' ')}`); }
      },
    });
  } catch (e) {
    removeStaged(stagedDb, stagedStorage);
    throw e;
  }

  // القديم يخرج من مجلد المشروع إلى شجرة النسخ: المرفقات القديمة تكمل نسخة الأمان، وملف القاعدة الخام بجانبها
  const shelf = safety ?? path.join(backupRoot(), `${stamp()}-replaced`);

  say(`تمت الاستعادة من: ${from}`, `Restored from: ${from}`);
  say(`القاعدة سليمة ومرحّلة (${Object.values(info.tables).reduce((a, b) => a + b, 0)} صفًا، ${info.keys.length} مرفقًا مسجّلًا${stagedStorage ? `، ${mb(dirStats(storage).bytes)} مرفقات` : ''}).`, `Database verified and migrated (${Object.values(info.tables).reduce((a, b) => a + b, 0)} rows, ${info.keys.length} recorded attachment(s)).`);
  shelve(replaced, shelf);
  say('شغّل الخادم من جديد.', 'Start the server again.');
});
