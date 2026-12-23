/**
 * تهيئة شركة نظيفة ومالك أول على قاعدة فارغة، بلا بيانات تجريبية.
 * التشغيل: npm run company:init
 * أو بلا أسئلة: npm run company:init -- --name="..." --name-en="..." --owner="..." --phone=05XXXXXXXX
 * كلمة المرور المؤقتة تُطبع مرة واحدة هنا ولا تُكتب في أي ملف. يغيّرها المالك عند أول دخول.
 */
import './_env';
import { createInterface } from 'node:readline/promises';
import { PrismaClient } from '@prisma/client';
import { DomainError } from '../src/lib/errors';
import { createCompany } from '../src/server/bootstrap';

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3).trim();
const FIELDS = [['name', 'اسم الشركة بالعربية'], ['name-en', 'اسم الشركة بالإنجليزية'], ['owner', 'اسم المالك'], ['phone', 'جوال المالك (05XXXXXXXX)']] as const;

(async () => {
  const db = new PrismaClient();
  try {
    if (await db.company.count()) throw new DomainError('القاعدة ليست فارغة. لم يتغير شيء. استخدم قاعدة جديدة عبر DATABASE_URL.', 'The database is not empty.');
    const v: Record<string, string> = {};
    const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
    for (const [k, label] of FIELDS) v[k] = arg(k) ?? (rl ? await rl.question(`${label}: `) : '');
    rl?.close();
    const r = await createCompany(db, { name: v.name, nameEn: v['name-en'], ownerName: v.owner, ownerPhone: v.phone });
    console.log(`\nأُنشئت الشركة والمالك الأول، بلا بيانات تجريبية.\nالجوال: ${r.ownerPhone}\nكلمة المرور المؤقتة (تظهر الآن فقط): ${r.password}\nسيُطلب تغييرها عند أول دخول. بعدها: «استيراد بيانات البداية» للسيارات ثم المناديب ثم العهد.`);
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    console.error(e.ar); process.exitCode = 1;
  } finally { await db.$disconnect(); }
})();
