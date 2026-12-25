/**
 * تجربة النسخ والاستعادة من أولها إلى آخرها على قاعدة ومجلد نسخ مؤقتين داخل .tmp/restore. لا تلمس قاعدة التشغيل ولا نسخها.
 * تُنشأ البيانات وتُنسخ، ثم تُستعاد مرتين وتُقارن القاعدة والمرفقات في كل مرة:
 * 1) بعد حذف سجلات وملف مرفق.  2) والقاعدة الحالية تالفة لا تُقرأ وبجانبها ملفات جانبية قديمة.
 * التشغيل: npm run test:restore
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

(async () => {
  const dir = path.resolve('.tmp/restore', new Date().toISOString().replace(/[:.]/g, '-')), storage = path.join(dir, 'storage'), file = path.join(dir, 'app.db'), backups = path.join(dir, 'backups');
  mkdirSync(storage, { recursive: true });
  const env = { ...process.env, DATABASE_URL: `file:${file.replace(/\\/g, '/')}`, STORAGE_DIR: storage, BACKUP_DIR: backups };
  Object.assign(process.env, env);
  const run = (...a: string[]) => execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', ...a], { env, encoding: 'utf8' });
  run('scripts/migrate.ts');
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
  run('scripts/backup.ts');
  const copy = path.join(backups, readdirSync(backups).find((d) => d.endsWith('-manual'))!);
  const restore = async (what: string) => {
    run('scripts/restore.ts', copy, '--yes');
    const after = await state(), s = JSON.parse(after);
    if (after !== before || s.missing || s.check !== 'ok') throw new Error(`restore differs (${what})\n${before}\n${after}`);
    console.log(`✓ restore matches the backup (${what})`, JSON.stringify(s.n), `${s.files.length} files`);
  };

  db = new PrismaClient(); await db.accidentEvent.deleteMany(); await db.vehicleDocument.deleteMany(); await db.$disconnect();
  unlinkSync(path.join(storage, readdirSync(storage)[0]));
  if ((await state()) === before) throw new Error('the damage step changed nothing');
  await restore('deleted records and files');

  writeFileSync(file, Buffer.alloc(50_000, 9));
  for (const s of ['-journal', '-wal', '-shm']) writeFileSync(file + s, `old${s}`);
  await restore('unreadable current database');
  const left = readdirSync(dir).filter((f) => !['app.db', 'backups', 'storage'].includes(f));
  if (left.length) throw new Error(`left next to the database: ${left.join(', ')}`);
  const kept = readdirSync(backups).filter((d) => d.endsWith('-before-restore')).map((d) => path.join(backups, d, 'replaced'));
  if (!kept.some((d) => ['masar.db', 'masar.db-journal', 'masar.db-wal', 'masar.db-shm'].every((f) => existsSync(path.join(d, f))))) throw new Error('the damaged database was not kept with its side files');
})().catch((e) => { console.error(e); process.exit(1); });
