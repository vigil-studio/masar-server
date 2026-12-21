import type { Tx } from './db';

const SECRET_KEYS = /password|hash|secret|token/i;
function clean(v: unknown): string | null {
  if (v == null) return null;
  return JSON.stringify(v, (k, val) => (SECRET_KEYS.test(k) ? undefined : val));
}
export async function audit(
  tx: Tx,
  a: { companyId: number; actorId: number | null; action: string; entity: string; entityId?: number | null; before?: unknown; after?: unknown; reason?: string | null },
) {
  await tx.auditLog.create({
    data: {
      companyId: a.companyId, actorId: a.actorId, action: a.action, entity: a.entity, entityId: a.entityId ?? null,
      before: clean(a.before), after: clean(a.after), reason: a.reason ?? null,
    },
  });
}
