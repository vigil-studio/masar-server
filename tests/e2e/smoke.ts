import { BASE, accounts, launch, newPage, login, overflowX } from './lib';

const STAFF = ['/dashboard', '/vehicles', '/vehicles/new', '/custody', '/issues', '/issues/new', '/expenses', '/expenses/new', '/expenses?tab=settlements', '/approvals', '/contracts', '/contracts?tab=offices', '/contracts/new', '/fuel', '/map', '/orders', '/compare?v=1&v=2&v=4&from=2026-11-01&to=2026-11-30', '/reports', '/reports?type=contracts', '/reports?type=custody', '/reports?type=issues', '/reports?type=downtime', '/users', '/users?tab=roles', '/settings', '/activity', '/notifications'];

(async () => {
  const b = await launch();
  const acc = accounts();
  const role = process.argv[2] ?? 'owner';
  const mobile = process.argv.includes('--mobile');
  const lang = process.argv.includes('--en') ? 'en' : 'ar';
  const w = await newPage(b, { mobile, lang });
  await login(w.page, (acc as any)[role]);
  const extra = (process.env.PATHS ?? '').split(',').filter(Boolean);
  for (const p of [...STAFF, ...extra]) {
    const r = await w.page.goto(BASE + p);
    const st = r?.status();
    const ov = await overflowX(w.page);
    const title = await w.page.locator('h1').first().textContent().catch(() => '');
    console.log(`${st} ${p} ov=${ov} h1=${title?.trim().slice(0, 40)}`);
  }
  // vehicle and detail pages
  for (const sel of ['a.rowlink[href^="/vehicles/"]', 'a.rowlink[href^="/issues/"]', 'a.rowlink[href^="/expenses/"]', 'a.rowlink[href^="/contracts/"]']) {
    const listPage = sel.includes('vehicles') ? '/vehicles' : sel.includes('issues') ? '/issues?view=all' : sel.includes('expenses') ? '/expenses?from=2026-11-01&to=2026-12-31' : '/contracts';
    await w.page.goto(BASE + listPage);
    const hrefs = await w.page.locator(sel).evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href')));
    for (const h of hrefs.slice(0, 4)) {
      const r = await w.page.goto(BASE + h);
      console.log(`${r?.status()} ${h} ov=${await overflowX(w.page)}`);
    }
  }
  console.log('ERRORS', w.errors.length); w.errors.slice(0, 15).forEach((e) => console.log(' ', e));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
