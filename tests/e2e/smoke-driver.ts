import { BASE, accounts, launch, newPage, login, overflowX } from './lib';
(async () => {
  const b = await launch();
  const w = await newPage(b, { mobile: true, lang: process.argv.includes('--en') ? 'en' : 'ar' });
  await login(w.page, accounts().d1012);
  for (const p of ['/driver', '/driver/issues', '/driver/issues/new', '/driver/history', '/dashboard', '/vehicles/1', '/issues/1', '/approvals', '/driver/issues/1', '/driver/issues/2', '/api/export?type=costs&format=xlsx', '/api/orders/template?format=csv', '/api/files/1']) {
    const r = await w.page.goto(BASE + p).catch((e) => null);
    console.log(`${r?.status()} ${p} -> ${new URL(w.page.url()).pathname} ov=${await overflowX(w.page).catch(() => '?')} h1=${(await w.page.locator('h1').first().textContent({ timeout: 500 }).catch(() => ''))?.trim().slice(0, 40)}`);
  }
  console.log('ERRORS', w.errors.length); w.errors.slice(0, 10).forEach((e) => console.log(' ', e));
  await b.close();
})();
