/**
 * بناء نسخة العرض المستضافة: قاعدة جاهزة ببيانات مصطنعة وباسم محايد داخل .online/demo.db.
 * لا تُكتب فيها أي كلمة مرور معروفة: الحسابات تبدأ بقيم عشوائية لا تُطبع، والمالك يحدد كلماته في لوحة الاستضافة.
 * التشغيل: npm run online:build
 */
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

(async () => {
  const dir = path.resolve('.online');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const url = `file:${path.join(dir, 'demo.db').replace(/\\/g, '/')}`;
  process.env.DATABASE_URL = url;
  process.env.STORAGE_DIR = path.join(dir, 'storage');
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
  const { PrismaClient } = await import('@prisma/client');
  const { seedDemo } = await import('../src/server/seed');
  const db = new PrismaClient({ datasources: { db: { url } } });
  await seedDemo(db);
  await db.company.updateMany({ data: { name: 'شركة توصيل تجريبية', nameEn: 'Demo delivery company' } });
  await db.vehicle.updateMany({ where: { code: '12' }, data: { notes: null } });
  await db.user.updateMany({ data: { mustChangePassword: false } });
  // لا اسم جهة حقيقية في أي مكان من القاعدة
  const tables = await db.$queryRawUnsafe<{ name: string }[]>("SELECT name FROM sqlite_master WHERE type='table'");
  for (const { name } of tables) {
    const rows = JSON.stringify(await db.$queryRawUnsafe(`SELECT * FROM "${name}"`), (_k, v) => (typeof v === 'bigint' ? String(v) : v));
    // بصمات كلمات المرور حروف عشوائية قد تطابق الاختصار مصادفة، فلا تدخل في الفحص
    if (/حلم السعودية|\bHLM\b/.test(rows.replace(/"passwordHash":"[^"]*"/g, ''))) throw new Error(`اسم جهة في الجدول ${name}`);
  }
  // النسخة المجانية محدودة الموارد: بيانات العرض الصغيرة فقط، ولا تصل إليها بيانات اختبار الحمل
  const size = { vehicles: await db.vehicle.count(), users: await db.user.count(), expenses: await db.expense.count(), attachments: await db.attachment.count() };
  if (size.vehicles > 20 || size.users > 30 || size.expenses > 500) throw new Error(`بيانات أكبر من نسخة العرض: ${JSON.stringify(size)}`);
  await db.$disconnect();
  const kb = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).reduce((s, f) => s + statSync(path.join(f.parentPath, f.name)).size, 0) / 1024;
  if (kb > 10 * 1024) throw new Error(`حجم نسخة العرض ${Math.round(kb)} KB`);
  console.log('online demo database ready', JSON.stringify({ ...size, totalKB: Math.round(kb) }));
})().catch((e) => { console.error(e); process.exit(1); });
