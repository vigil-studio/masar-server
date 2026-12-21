import './_env';
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { seedDemo, isEmpty } from '../src/server/seed';

export async function runSeed(db: PrismaClient) {
  const accounts = await seedDemo(db);
  const lines = [
    'حسابات تجريبية لمسار (محلية فقط — لا تشاركها). كلمات المرور مولّدة عشوائيًا عند التهيئة.',
    'Demo accounts for MASAR (local only). Passwords are generated at seed time.',
    '',
    ...accounts.map((a) => `${a.role}\t${a.name}\t${a.phone}\t${a.password}${a.mustChange ? '\t(يُطلب تغييرها عند أول دخول)' : ''}`),
    '',
  ];
  writeFileSync('demo-accounts.local.txt', lines.join('\n'), 'utf8');
  console.log('تمت تهيئة البيانات التجريبية. الحسابات في: demo-accounts.local.txt');
}

if (process.argv[1]?.endsWith('seed.ts')) {
  const db = new PrismaClient();
  (async () => {
    if (process.argv.includes('--if-empty') && !(await isEmpty(db))) {
      console.log('قاعدة البيانات تحتوي بيانات. لم تُغيَّر. لإعادة التهيئة: npm run demo:reset -- --yes');
      return;
    }
    if (!(await isEmpty(db))) {
      console.error('قاعدة البيانات ليست فارغة. استخدم npm run demo:reset -- --yes');
      process.exitCode = 1;
      return;
    }
    await runSeed(db);
  })().finally(() => db.$disconnect());
}
