/**
 * ينقل إصلاح React الرسمي (facebook/react#35494، صدر في React 19.3.0) إلى نسخة React المضمّنة داخل Next 15.5.
 *
 * الخلل: صفحة وصل عنصرها قبل اكتمال بياناته تُعاد محاولة تشغيله، فيبحث React عن العنصر داخل نفسه ويرمي #418
 * ثم يعيد بناء الصفحة كلها في المتصفح، فيضيع ما بدأ المستخدم كتابته. ظهر في 67 زيارة من 672 تحت الضغط (tests/e2e/hydrate.ts).
 *
 * يعمل قبل كل بناء، وتشغيله مرتين لا يغيّر شيئًا. إن تغيّرت المكتبة ولم يجد الموضع يوقف البناء برسالة واضحة.
 * متى يُحذف: عند الانتقال إلى Next يضم React 19.3 أو أحدث (يطبع السكربت ذلك من نفسه).
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.dirname(createRequire(import.meta.url).resolve('next/package.json'));
const MARK = '/* masar: react#35494 */';
const fix = (v) => `${MARK}
      var fiber = ${v};
      fiber === hydrationParentFiber &&
        (isHydrating
          ? (popToNextHostParent(fiber),
            5 === fiber.tag &&
              null != fiber.stateNode &&
              (nextHydratableInstance = fiber.stateNode))
          : (popToNextHostParent(fiber), (isHydrating = !0)));`;
let changed = 0;
for (const name of ['react-dom-client.production.js', 'react-dom-client.development.js', 'react-dom-profiling.profiling.js']) {
  const file = path.join(root, 'dist/compiled/react-dom/cjs', name), src = readFileSync(file, 'utf8');
  if (src.includes(MARK)) continue;
  if (/nextHydratableInstance = fiber\.stateNode/.test(src)) { console.log(`[patch-react] ${name}: الإصلاح موجود في Next نفسه. احذف هذا السكربت من package.json.`); continue; }
  const hits = [...src.matchAll(/case 5:\s+resetHooksOnUnwind\((\w+)\);(?=\s+default:\s+unwindInterruptedWork\()/g)];
  if (hits.length !== 1 || !src.includes('function popToNextHostParent(')) {
    console.error(`[patch-react] لم أجد موضع الإصلاح في ${name} (${hits.length}). تغيّر إصدار Next: راجع scripts/patch-react.mjs وشغّل tests/e2e/hydrate.ts.`);
    process.exit(1);
  }
  const at = hits[0].index + hits[0][0].length;
  writeFileSync(file, `${src.slice(0, at)}\n      ${fix(hits[0][1])}${src.slice(at)}`);
  changed++;
}
// Webpack يثق بإصدار الحزمة لا بمحتواها، فذاكرته القديمة تعيد النسخة المعطوبة
const cache = path.resolve('.next/cache/webpack');
if (changed && existsSync(cache)) rmSync(cache, { recursive: true, force: true });
console.log(changed ? `[patch-react] طُبّق الإصلاح على ${changed} ملفات.` : '[patch-react] الإصلاح مطبّق.');
