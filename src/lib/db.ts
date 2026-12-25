import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaClient } from '@prisma/client';

/**
 * SQLite يسمح بكاتب واحد في اللحظة. بلا ترتيب تتنافس المعاملات المتزامنة على القفل ثم تنتهي مهلتها (ظهر في اختبار الحمل عند 30 كتابة معًا).
 * لذلك تُصفّ المعاملات داخل العملية واحدة تلو الأخرى، والقراءات خارجها لا تنتظر. الصف يخص عملية خادم واحدة، وهو وضع التشغيل الحالي.
 */
function serialTransactions(client: PrismaClient): PrismaClient {
  const inside = new AsyncLocalStorage<true>();
  let tail: Promise<unknown> = Promise.resolve();
  const run = client.$transaction.bind(client) as (a: unknown, o?: unknown) => Promise<unknown>;
  const queued = (a: unknown, o?: unknown) => {
    if (inside.getStore()) return run(a, o); // معاملة داخل معاملة لا تنتظر نفسها
    const job = tail.then(() => inside.run(true, () => run(a, o)));
    tail = job.catch(() => {});
    return job;
  };
  return new Proxy(client, {
    get(t, k) {
      if (k === '$transaction') return queued;
      const v = Reflect.get(t, k, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

// المهلة الافتراضية 5 ثوانٍ تُسقط حفظًا سليمًا إن تباطأ القرص لحظة. المعاملات في صف واحد أصلًا، فالانتظار آمن.
const g = globalThis as unknown as { __prisma?: PrismaClient };
export const prisma = g.__prisma ?? serialTransactions(new PrismaClient({ transactionOptions: { timeout: 20_000, maxWait: 20_000 } }));
// في الإنتاج أيضًا: Next يحزم instrumentation وحده، وعميل ثانٍ يعني صف معاملات ثانيًا وذاكرة مضاعفة
g.__prisma = prisma;
export type Tx = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;
