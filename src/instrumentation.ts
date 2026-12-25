/**
 * يستدعيه Next.js مرة واحدة عند بدء الخادم (next start و next dev)، ولا يُستدعى أثناء next build.
 * الفحص نفسه في src/lib/env-check.ts، ويُحمَّل في بيئة Node فقط: فيه وصول للقرص وللقاعدة لا يصلح لبيئة Edge.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { bootCheck } = await import('./lib/env-check');
    await bootCheck();
    (await import('./lib/body-guard')).installBodyGuard();
  }
}
