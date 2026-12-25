import { defineConfig } from 'vitest/config';
import path from 'node:path';

// قاعدة اختبار جديدة لكل تشغيل داخل .tmp/test-runs (لا تلمس قاعدة التشغيل، ولا تحذف شيئًا)
const TEST_DB = process.env.MASAR_TEST_DB ?? `file:../.tmp/test-runs/${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
process.env.MASAR_TEST_DB = TEST_DB;

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src'), 'server-only': path.resolve(__dirname, 'tests/unit/empty.ts') } },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/scenarios/**/*.test.ts'],
    globalSetup: ['tests/unit/global-setup.ts'],
    env: { DATABASE_URL: TEST_DB, STORAGE_DIR: './.tmp/test-storage', SESSION_SECRET: 'test-secret-test-secret-test-secret-123', CORS_ORIGINS: 'https://web.example.test' },
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 120000,
  },
});
