import './_env';
import { execSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { backup } from './backup';
import { runSeed } from './seed';

(async () => {
  if (!process.argv.includes('--yes')) {
    console.error('إعادة التهيئة تستبدل كل البيانات الحالية بالبيانات التجريبية.');
    console.error('ستُحفظ نسخة احتياطية أولًا. للتأكيد: npm run demo:reset -- --yes');
    process.exit(1);
  }
  const dir = await backup('before-demo-reset');
  console.log('نسخة احتياطية قبل إعادة التهيئة:', dir);
  execSync('npx prisma migrate reset --force --skip-seed --skip-generate', { stdio: 'inherit' });
  const db = new PrismaClient();
  await runSeed(db).finally(() => db.$disconnect());
  console.log('ملاحظة: ملفات المرفقات السابقة بقيت في مجلد storage ونسختها في النسخة الاحتياطية.');
})();
