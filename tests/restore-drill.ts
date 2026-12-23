/**
 * تجربة النسخ الاحتياطي والاستعادة على قاعدة مؤقتة: تُنشأ، تُنسخ، تُخرَّب، ثم تُستعاد وتُقارن القاعدة والمرفقات.
 * لا تلمس قاعدة التشغيل. التشغيل: npm run test:restore
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

(async () => {
  const dir = path.resolve('.tmp/restore', new Date().toISOString().replace(/[:.]/g, '-')), storage = path.join(dir, 'storage');
  mkdirSync(storage, { recursive: true });
  const env = { ...process.env, DATABASE_URL: `file:${path.join(dir, 'app.db').replace(/\\/g, '/')}`, STORAGE_DIR: storage };
  Object.assign(process.env, env);
  const run = (...a: string[]) => execFileSync(process.execPath, a, { env, encoding: 'utf8' });
  run('node_modules/prisma/build/index.js', 'migrate', 'deploy');
  const { PrismaClient } = await import('@prisma/client');
  const { seedDemo } = await import('../src/server/seed');
  const state = async () => {
    const db = new PrismaClient();
    const n = { accidents: await db.accident.count(), documents: await db.vehicleDocument.count(), attachments: await db.attachment.count(), expenses: await db.expense.count() };
    const files = readdirSync(storage).sort().map((f) => f + createHash('sha256').update(readFileSync(path.join(storage, f))).digest('hex'));
    const missing = (await db.attachment.findMany({ select: { storageKey: true } })).filter((a) => !existsSync(path.join(storage, a.storageKey))).length;
    const check = (await db.$queryRawUnsafe<{ integrity_check: string }[]>('PRAGMA integrity_check'))[0].integrity_check;
    await db.$disconnect();
    return JSON.stringify({ n, files, missing, check });
  };
  let db = new PrismaClient(); await seedDemo(db, { fixedPasswords: true }); await db.$disconnect();
  const before = await state();
  const out = run('node_modules/tsx/dist/cli.mjs', 'scripts/backup.ts'), copy = out.split(':').slice(1).join(':').trim();
  db = new PrismaClient(); await db.accidentEvent.deleteMany(); await db.vehicleDocument.deleteMany(); await db.$disconnect();
  unlinkSync(path.join(storage, readdirSync(storage)[0]));
  if ((await state()) === before) throw new Error('the damage step changed nothing');
  run('node_modules/tsx/dist/cli.mjs', 'scripts/restore.ts', copy, '--yes');
  const after = await state(), s = JSON.parse(after);
  if (after !== before || s.missing || s.check !== 'ok') throw new Error(`restore differs\n${before}\n${after}`);
  console.log('✓ backup and restore match', JSON.stringify(s.n), `${s.files.length} files`);
})().catch((e) => { console.error(e); process.exit(1); });
