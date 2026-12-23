// يشغّل ملفات اختبارات الوحدة على مجموعات متوازية، ولكل مجموعة قاعدتها المستقلة. التشغيل: npm run test:fast أو npm run test:scenarios
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
const GROUPS = 3, dir = process.argv[2] ?? 'tests/unit';
const files = readdirSync(dir).filter((f) => f.endsWith('.test.ts')).sort();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const run = (list, i) => new Promise((ok) => {
  const p = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...list.map((f) => `${dir}/${f}`)], { env: { ...process.env, MASAR_TEST_DB: `file:../.tmp/test-runs/${stamp}-g${i}.db`, NO_COLOR: '1' } });
  let out = '';
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code) => { console.log(out); ok(code); });
});
const codes = await Promise.all(Array.from({ length: GROUPS }, (_, i) => run(files.filter((_, k) => k % GROUPS === i), i)));
process.exit(codes.some(Boolean) ? 1 : 0);
