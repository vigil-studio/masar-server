/**
 * تعبئة البيانات التجريبية: npm run setup (أو tsx scripts/seed.ts --if-empty)
 * كلها أو لا شيء: القاعدة في معاملة واحدة، وملف الحسابات يُكتب قبل اعتمادها، والملفات تُجهَّز جانبًا.
 * انقطاع في أي لحظة يترك القاعدة فارغة كما كانت، فيكفي إعادة الأمر.
 */
import './_env';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { seedDemo, isEmpty } from '../src/server/seed';
import { OpsError, accountsFile, checkFlags, dbFile, failpoint, openDb, rename, run, say, storagePath, warn } from './_ops';

/** place: خطوة أخيرة بعد اعتماد القاعدة (التبديل عند إعادة التهيئة). فشلها يتراجع عن الملفات أيضًا. */
export async function runSeed(db: PrismaClient, place?: () => Promise<void>) {
  const storage = storagePath(), staging = `${storage}.seeding-${process.pid}`, accounts = accountsFile(), draft = `${accounts}.new`, added: string[] = [];
  const before = process.env.STORAGE_DIR;
  try {
    mkdirSync(staging, { recursive: true });
    process.env.STORAGE_DIR = staging; // seedDemo يكتب ملفات العينة هنا، ثم تُنقل إلى مجلد المرفقات
    // مهلة طويلة: بصمات كلمات المرور ومئات السجلات في معاملة واحدة
    await db.$transaction(async (tx) => {
      const list = await seedDemo(tx as PrismaClient);
      const lines = [
        'حسابات تجريبية لمسار (محلية فقط — لا تشاركها). كلمات المرور مولّدة عشوائيًا عند التهيئة.',
        'Demo accounts for MASAR (local only). Passwords are generated at seed time.',
        '',
        ...list.map((a) => `${a.role}\t${a.name}\t${a.phone}\t${a.password}${a.mustChange ? '\t(يُطلب تغييرها عند أول دخول)' : ''}`),
        '',
      ];
      // قبل الاعتماد: لا تبقى قاعدة معتمدة كلماتها غير محفوظة. ولا يُستبدل الملف الحالي إلا بعد النجاح
      writeFileSync(draft, lines.join('\n'), 'utf8');
      mkdirSync(storage, { recursive: true });
      for (const f of readdirSync(staging)) { const to = path.join(storage, f); rename(path.join(staging, f), to); added.push(to); }
      failpoint('seeded');
    }, { timeout: 15 * 60_000, maxWait: 30_000 });
    await place?.();
  } catch (e) {
    for (const f of [...added, draft]) rmSync(f, { force: true });
    throw e;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    if (before === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = before;
  }
  rename(draft, accounts);
  say(`تمت تهيئة البيانات التجريبية. الحسابات في: ${accounts}`, `Demo data is ready. Accounts are in: ${accounts}`);
}

if (process.argv[1]?.endsWith('seed.ts')) run(async () => {
  checkFlags(['--if-empty']);
  const file = dbFile();
  if (!existsSync(file)) throw new OpsError(`لا توجد قاعدة في ${file}. ابدأ بـ: npm run setup`, `No database at ${file}. Start with: npm run setup`);
  const db = openDb(file);
  try {
    if (!(await isEmpty(db))) {
      const draft = `${accountsFile()}.new`; // انقطاع بعد اعتماد القاعدة وقبل تسمية ملف الحسابات
      if (existsSync(draft)) warn(`ملف حسابات من تعبئة انقطعت في آخرها: ${draft}. إن لم تعمل كلمات الملف الحالي فهي فيه.`, `Accounts file from a seed interrupted at its last step: ${draft}. If the current file's passwords do not work, look there.`);
      if (!process.argv.includes('--if-empty')) throw new OpsError('قاعدة البيانات ليست فارغة. لم يتغير شيء. لإعادة التهيئة: npm run demo:reset -- --yes', 'The database is not empty. Nothing was changed. To reset the demo: npm run demo:reset -- --yes');
      return say('قاعدة البيانات تحتوي بيانات. لم تُغيَّر. لإعادة التهيئة: npm run demo:reset -- --yes', 'The database already has data. Nothing was changed. To reset the demo: npm run demo:reset -- --yes');
    }
    await runSeed(db);
  } finally { await db.$disconnect().catch(() => {}); }
});
