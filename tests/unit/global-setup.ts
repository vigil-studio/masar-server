import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

/** يبني قاعدة اختبار جديدة من الترحيلات (migrate deploy) ويعبّئها بالبيانات التجريبية بكلمات مرور اختبار ثابتة. */
export default async function setup() {
  const url = process.env.MASAR_TEST_DB!;
  mkdirSync('.tmp/test-runs', { recursive: true });
  process.env.STORAGE_DIR = './.tmp/test-storage';
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url } });
  const { PrismaClient } = await import('@prisma/client');
  const { seedDemo } = await import('../../src/server/seed');
  const db = new PrismaClient({ datasources: { db: { url } } });
  try { await seedDemo(db, { fixedPasswords: true }); } finally { await db.$disconnect(); }
}
