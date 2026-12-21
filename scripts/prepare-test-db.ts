/** يجهز قاعدة اختبار جديدة ببيانات تجريبية وكلمات مرور ثابتة للاختبار فقط. لا يلمس prisma/dev.db. */
import { execSync } from 'node:child_process';
(async () => {
  const db = process.argv[2];
  if (!db || !db.startsWith('file:') || db.includes('dev.db')) throw new Error('usage: prepare-test-db.ts file:../.tmp/<name>.db');
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: db } });
  process.env.DATABASE_URL = db;
  const { prisma } = await import('../src/lib/db');
  const { seedDemo } = await import('../src/server/seed');
  await seedDemo(prisma, { fixedPasswords: true });
  await prisma.$disconnect();
  console.log('ready', db);
})().catch((e) => { console.error(e); process.exit(1); });
