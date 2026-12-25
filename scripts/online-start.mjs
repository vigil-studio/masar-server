/**
 * تشغيل نسخة العرض المستضافة. كل تشغيل يبدأ من نسخة نظيفة من البيانات، وكل ما يكتبه الزوار مؤقت.
 * كلمة مرور واحدة سهلة لحسابات العرض الثلاثة، بطلب المالك: البيانات مصطنعة وتُمحى، والحسابات لا يمكن تعديلها.
 * لتغييرها دون تعديل الكود: أضف ONLINE_DEMO_PASSWORD في لوحة الاستضافة. المطلوب دائمًا: SESSION_SECRET.
 */
import './boot-guard.mjs';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const PHONES = ['0500000001', '0500000002', '0500000011'];
const PASSWORD = (process.env.ONLINE_DEMO_PASSWORD ?? '').trim() || '0000';
const fail = (m) => { console.error(`[online] ${m}`); process.exit(1); };

const src = path.resolve('.online/demo.db');
if (!existsSync(src)) fail('missing .online/demo.db: run npm run online:build');
if ((process.env.SESSION_SECRET ?? '').length < 32) fail('SESSION_SECRET must be set (32+ characters)');

const dir = path.join(os.tmpdir(), 'masar-online');
rmSync(dir, { recursive: true, force: true });
mkdirSync(path.join(dir, 'storage'), { recursive: true });
const file = path.join(dir, 'demo.db');
copyFileSync(src, file);
if (existsSync('.online/storage')) cpSync('.online/storage', path.join(dir, 'storage'), { recursive: true }); // ملفات العينة المصطنعة
process.env.DATABASE_URL = `file:${file.replace(/\\/g, '/')}`;
process.env.STORAGE_DIR = path.join(dir, 'storage');
process.env.NODE_ENV = 'production';
process.env.ONLINE_DEMO = '1';
process.env.PDF_EXPORT = 'off'; // لا متصفح على الخادم المستضاف
process.env.COOKIE_SECURE = 'true';

const db = new PrismaClient();
await db.user.updateMany({ where: { phone: { in: PHONES } }, data: { passwordHash: await bcrypt.hash(PASSWORD, 11) } });
await db.$disconnect();
// لا تبقى كلمات المرور في بيئة التطبيق بعد حفظ بصماتها
for (const key of ['ONLINE_DEMO_PASSWORD', 'ONLINE_OWNER_PASSWORD', 'ONLINE_OPS_PASSWORD', 'ONLINE_DRIVER_PASSWORD']) delete process.env[key];

const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
process.argv = [process.argv[0], next, 'start', '-H', '0.0.0.0', '-p', process.env.PORT || '10000'];
await import(new URL(`file://${next.replace(/\\/g, '/').replace(/^([A-Za-z]:)/, '/$1')}`));
