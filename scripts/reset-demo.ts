/**
 * إعادة البيانات التجريبية: npm run demo:reset -- --yes   (أوقف الخادم أولًا)
 * تعمل على قاعدة تجريبية فقط: كل شركة فيها isDemo. قاعدة فيها شركة فعلية تُرفض، وفي الإنتاج تُرفض دائمًا.
 * القاعدة الجديدة تُبنى وتُعبّأ بجانب الحالية، ثم تُبدَّل بإعادة تسمية. لا حذف: القديمة تنتقل إلى مجلد نسختها الاحتياطية.
 * لاستبدال قاعدة غير تجريبية عمدًا يُكتب اسم ملفها: ‎--replace-real-data=masar.db‎
 */
import './_env';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { backup } from './backup';
import { runSeed } from './seed';
import { OpsError, assertNotInUse, backupRoot, checkFlags, dbFile, flagValue, inspectDb, migrateAndGuard, openDb, removeStaged, run, say, shelve, short, stamp, swapIn } from './_ops';

/** null: قاعدة فارغة أو تجريبية بالكامل. غير ذلك: سبب الرفض. */
async function notDemo(file: string): Promise<[string, string] | null> {
  if (!existsSync(file)) return null;
  let db: ReturnType<typeof openDb> | undefined;
  try {
    db = openDb(file);
    if (!(await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'Company'`)).length) {
      const other = await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '!_prisma%' ESCAPE '!' AND name NOT LIKE 'sqlite!_%' ESCAPE '!'`);
      return other.length ? ['القاعدة ليست قاعدة مسار', 'this is not a MASAR database'] : null;
    }
    const real = Number((await db.$queryRawUnsafe<{ n: bigint }[]>('SELECT count(*) AS n FROM "Company" WHERE "isDemo" IS NOT 1'))[0].n);
    return real ? [`فيها ${real} شركة فعلية (غير تجريبية)`, `it holds ${real} real (non-demo) company(ies)`] : null;
  } catch (e) {
    return [`تعذر التأكد أنها تجريبية (${short(e)})`, `could not confirm that it is a demo database (${short(e)})`];
  } finally { await db?.$disconnect().catch(() => {}); }
}

run(async () => {
  checkFlags(['--yes', '--server-stopped', '--replace-real-data']);
  const target = dbFile(), name = path.basename(target), id = `${stamp()}-${process.pid}`, staged = `${target}.staging-${id}`, stopped = process.argv.includes('--server-stopped');
  if (process.env.NODE_ENV === 'production') throw new OpsError('إعادة البيانات التجريبية ممنوعة مع NODE_ENV=production. لم يتغير شيء.', 'Demo reset is refused with NODE_ENV=production. Nothing was changed.');
  const why = await notDemo(target);
  if (why && flagValue('replace-real-data') !== name) throw new OpsError(
    `رُفضت إعادة التهيئة على ${target}: ${why[0]}. لم يتغير شيء. إن كنت تقصد استبدالها فعلًا أضف: --replace-real-data=${name}`,
    `Demo reset refused on ${target}: ${why[1]}. Nothing was changed. If you really mean to replace it, add: --replace-real-data=${name}`);
  if (!process.argv.includes('--yes')) throw new OpsError(
    `إعادة التهيئة تستبدل كل البيانات في ${target} بالبيانات التجريبية. تُحفظ نسخة احتياطية أولًا. أوقف الخادم ثم أكّد: npm run demo:reset -- --yes`,
    `The reset replaces all data in ${target} with the demo data. A backup is saved first. Stop the server, then confirm: npm run demo:reset -- --yes`);
  await assertNotInUse(target, stopped);

  const dir = existsSync(target) ? await backup('before-demo-reset', { rawFallback: true }) : null;
  if (dir) say(`نسخة احتياطية قبل إعادة التهيئة: ${dir}`, `Backup before the reset: ${dir}`);
  let replaced: Awaited<ReturnType<typeof swapIn>> | null = null;
  try {
    await migrateAndGuard(staged);
    const db = openDb(staged);
    try {
      await runSeed(db, async () => {
        await db.$disconnect();
        await assertNotInUse(target, stopped);
        replaced = await swapIn({ id, target, stagedDb: staged, check: async () => { const i = await inspectDb(target); if (i.integrity !== 'ok' || i.fk) throw new Error('post-reset check'); } });
      });
    } finally { await db.$disconnect().catch(() => {}); }
  } catch (e) { removeStaged(staged); throw e; }
  if (replaced) shelve(replaced, dir ?? path.join(backupRoot(), `${id}-replaced`));
  say('ملفات المرفقات السابقة بقيت في مجلد المرفقات، ونسختها في النسخة الاحتياطية.', 'Previous attachment files stay in the attachments folder, and a copy is in the backup.');
});
