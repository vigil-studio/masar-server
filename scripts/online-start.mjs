/**
 * تشغيل نسخة العرض المستضافة. كل تشغيل يبدأ من نسخة نظيفة من البيانات، وكل ما يكتبه الزوار مؤقت.
 * المطلوب في متغيرات البيئة: SESSION_SECRET، وثلاث كلمات مرور يحددها المالك في لوحة الاستضافة.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const ACCOUNTS = [['ONLINE_OWNER_PASSWORD', '0500000001'], ['ONLINE_OPS_PASSWORD', '0500000002'], ['ONLINE_DRIVER_PASSWORD', '0500000011']];
const fail = (m) => { console.error(`[online] ${m}`); process.exit(1); };

const src = path.resolve('.online/demo.db');
if (!existsSync(src)) fail('missing .online/demo.db: run npm run online:build');
if ((process.env.SESSION_SECRET ?? '').length < 32) fail('SESSION_SECRET must be set (32+ characters)');
const pw = ACCOUNTS.map(([key]) => process.env[key] ?? '');
ACCOUNTS.forEach(([key], i) => { if (pw[i].length < 10 || /^Test-/i.test(pw[i])) fail(`${key} must be set (10+ characters)`); });
if (new Set(pw).size !== pw.length) fail('each account needs a different password');

const dir = path.join(os.tmpdir(), 'masar-online');
rmSync(dir, { recursive: true, force: true });
mkdirSync(path.join(dir, 'storage'), { recursive: true });
const file = path.join(dir, 'demo.db');
copyFileSync(src, file);
process.env.DATABASE_URL = `file:${file.replace(/\\/g, '/')}`;
process.env.STORAGE_DIR = path.join(dir, 'storage');
process.env.NODE_ENV = 'production';
process.env.ONLINE_DEMO = '1';
process.env.PDF_EXPORT = 'off'; // لا متصفح على الخادم المستضاف
process.env.COOKIE_SECURE = 'true';

const db = new PrismaClient();
for (let i = 0; i < ACCOUNTS.length; i++) {
  await db.user.update({ where: { phone: ACCOUNTS[i][1] }, data: { passwordHash: await bcrypt.hash(pw[i], 11) } });
}
await db.$disconnect();
// لا تبقى كلمات المرور في بيئة التطبيق بعد حفظ بصماتها
for (const [key] of ACCOUNTS) delete process.env[key];

const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
process.argv = [process.argv[0], next, 'start', '-H', '0.0.0.0', '-p', process.env.PORT || '10000'];
await import(new URL(`file://${next.replace(/\\/g, '/').replace(/^([A-Za-z]:)/, '/$1')}`));
