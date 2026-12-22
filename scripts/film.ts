/**
 * خادم تصوير الفيلم: كل تشغيل يبني قاعدة جديدة ببيانات مصطنعة، يضبطها على لوحة المشاهد،
 * يتحقق من أرقام المشاهد، ثم يشغّل نسخة الإنتاج على http://localhost:3110 (هذا الجهاز فقط).
 * لإعادة الحالة بين اللقطات: أوقفه وشغّله من جديد. لا يلمس prisma/dev.db.
 * التشغيل: npm run build مرة واحدة، ثم npm run film   (للتحقق دون تشغيل: npm run film -- --check)
 */
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.FILM_PORT ?? 3110);

(async () => {
  if (!existsSync('.next/BUILD_ID')) throw new Error('شغّل npm run build أولًا.');
  mkdirSync('.tmp/film', { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const DB = `file:${path.resolve('.tmp/film', `${stamp}.db`).replace(/\\/g, '/')}`; // مطلق: لا يعتمد على مكان مخطط Prisma
  const env = { ...process.env, DATABASE_URL: DB, STORAGE_DIR: `./.tmp/film/storage-${stamp}`, SESSION_SECRET: 'film-only-secret-film-only-secret-film-only' };
  Object.assign(process.env, { DATABASE_URL: DB, SESSION_SECRET: env.SESSION_SECRET });
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env });
  const { prisma } = await import('../src/lib/db');
  const { seedDemo } = await import('../src/server/seed');
  await seedDemo(prisma, { fixedPasswords: true });

  // ---- ما يخص التصوير فقط (بيانات مصطنعة، لا منطق)
  const company = await prisma.company.findFirstOrThrow();
  await prisma.company.update({ where: { id: company.id }, data: { name: 'شركة توصيل تجريبية', nameEn: 'Demo delivery company' } }); // بلا اسم جهة
  await prisma.vehicle.updateMany({ data: { notes: null } });
  await prisma.contract.updateMany({ data: { pricingConfirmed: true, pricingNote: null } }); // بلا شريط «التسعير يحتاج تأكيدًا»
  await prisma.setting.upsert({ // عداد السيارة 12 لا يصير «قديمًا» إذا تأخر التصوير أيامًا
    where: { companyId_key: { companyId: company.id, key: 'odometer.staleDays' } },
    create: { companyId: company.id, key: 'odometer.staleDays', value: '60' }, update: { value: '60' },
  });

  // ---- التحقق من أرقام لوحة المشاهد من منطق الخادم نفسه
  const { loadCtx } = await import('../src/lib/auth');
  const api = await import('../src/server/api/data');
  const { todayRiyadh } = await import('../src/lib/time');
  const ctx = (await loadCtx((await prisma.user.findUniqueOrThrow({ where: { phone: '0500000001' } })).id))!;
  const nov = new URL('http://x/?from=2026-11-01&to=2026-11-30');
  const dash = await api.dashboard(ctx, nov);
  const v12 = dash.vehicles.find((v) => v.code === '12')!;
  const car = await api.vehicle(ctx, v12.id, nov);
  const c = car.cost!;
  const checks: [string, unknown, unknown][] = [
    ['مشهد 2: عاملة/متاحة/متوقفة/بانتظار الاستلام/المجموع', [dash.fleet.working, dash.fleet.available, dash.fleet.stopped, dash.fleet.reserved, dash.fleet.total].join('/'), '4/1/2/1/8'],
    ['مشهد 3: السيارة 12 صالحة وبعهدة مندوب ولها عقد', `${car.vehicle.opStatus}/${car.custody?.status}/${car.contract?.number}`, 'ACTIVE/ACTIVE/DEMO-A-2026'],
    ['مشهد 4: لا بلاغ مفتوح على السيارة 12 قبل التصوير', car.issues!.filter((i) => ['OPEN', 'WORKING'].includes(i.stage.kind)).length, 0],
    ['مشهد 5: الصيانة الدورية ضمن العقد', car.contract!.services.some((s) => s.type === 'PERIODIC_MAINTENANCE'), true],
    ['مشهد 5: العقد لم ينتهِ بعد اليوم', car.contract!.endDate >= todayRiyadh(), true],
    ['مشهد 6: إيجار/وقود/إصلاح/أخرى/تسويات/الصافي', [c.rent, c.fuel, c.repair, c.other, c.settlements, c.net].map((x) => x / 100).join('/'), '900/200/100/0/0/1200'],
    ['مشهد 6: الطلبات المطابقة ولكل طلب', `${c.orders.status}/${c.orders.matched}/${c.perOrder! / 100}`, 'OK/400/3'],
  ];
  let bad = 0;
  for (const [n, got, want] of checks) { const ok = got === want; if (!ok) bad++; console.log(`${ok ? '✓' : '✗'} ${n}: ${String(got)}${ok ? '' : ` (المتوقع ${String(want)})`}`); }
  await prisma.$disconnect();
  if (bad) throw new Error('البيانات لا تطابق لوحة المشاهد.');
  if (process.argv.includes('--check')) return;

  console.log(`\nجاهز للتصوير: http://localhost:${PORT}  (الحسابات: كلمات الاختبار الثابتة في src/server/seed.ts، خيار fixedPasswords)`);
  const s = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', 'localhost', '-p', String(PORT)], { stdio: 'inherit', env: { ...env, NODE_ENV: 'production' } });
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => s.kill());
  s.on('exit', (code) => process.exit(code ?? 0));
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
