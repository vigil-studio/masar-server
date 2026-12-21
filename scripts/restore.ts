import './_env';
import { cpSync, existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { backup, dbFile } from './backup';

(async () => {
  const dir = process.argv[2];
  if (!dir || !existsSync(path.join(dir, 'masar.db'))) {
    console.error('حدد مجلد نسخة احتياطية صحيح: npm run restore -- "backups/<المجلد>" --yes');
    process.exit(1);
  }
  if (!process.argv.includes('--yes')) {
    console.error('الاستعادة تستبدل البيانات الحالية. أوقف الخادم أولًا ثم أعد التشغيل مع --yes. ستُحفظ نسخة من الحالية قبل الاستبدال.');
    process.exit(1);
  }
  const safety = await backup('before-restore');
  console.log('حُفظت نسخة من البيانات الحالية في:', safety);
  const target = dbFile();
  if (existsSync(target)) renameSync(target, target + '.replaced-' + Date.now());
  cpSync(path.join(dir, 'masar.db'), target);
  const storage = path.resolve(process.env.STORAGE_DIR || './storage');
  if (existsSync(path.join(dir, 'storage'))) {
    if (existsSync(storage)) renameSync(storage, storage + '.replaced-' + Date.now());
    cpSync(path.join(dir, 'storage'), storage, { recursive: true });
  }
  console.log('تمت الاستعادة. شغّل الخادم من جديد.');
})();
