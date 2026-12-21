import './_env';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

export function dbFile() {
  const url = process.env.DATABASE_URL ?? 'file:./masar.db';
  return path.resolve('prisma', url.replace(/^file:/, ''));
}

/** نسخة احتياطية متسقة: VACUUM INTO للقاعدة + نسخ مجلد المرفقات */
export async function backup(label = 'manual') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.resolve('backups', `${stamp}-${label}`);
  mkdirSync(dir, { recursive: true });
  const db = new PrismaClient();
  try {
    const target = path.join(dir, 'masar.db').replace(/\\/g, '/').replace(/'/g, "''");
    await db.$executeRawUnsafe(`VACUUM INTO '${target}'`);
  } finally {
    await db.$disconnect();
  }
  const storage = path.resolve(process.env.STORAGE_DIR || './storage');
  if (existsSync(storage)) cpSync(storage, path.join(dir, 'storage'), { recursive: true });
  writeFileSync(path.join(dir, 'README.txt'), `نسخة احتياطية من مسار\nالوقت: ${new Date().toISOString()}\nللاستعادة: npm run restore -- "${dir}" --yes\n`, 'utf8');
  return dir;
}

if (process.argv[1]?.endsWith('backup.ts')) {
  backup().then((d) => console.log('تم حفظ النسخة الاحتياطية في:', d));
}
