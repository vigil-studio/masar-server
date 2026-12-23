import type { Tx } from '@/lib/db';
import { effectivePerms, type Perm } from '@/lib/perms';

/**
 * التنبيهات داخل المنصة فقط في هذه المرحلة.
 * نقطة توسع: قنوات البريد وواتساب تُضاف هنا لاحقًا (غير مفعّلة ولا تُرسل شيئًا).
 */
export interface NotificationChannel { name: string; enabled: boolean; send(n: { userId: number; title: string; body?: string }): Promise<void> }
export const externalChannels: NotificationChannel[] = [
  { name: 'email', enabled: false, async send() { /* غير مفعّل */ } },
  { name: 'whatsapp', enabled: false, async send() { /* غير مفعّل */ } },
];

export async function notifyUsers(tx: Tx, companyId: number, userIds: number[], n: { kind: string; title: string; body?: string; link?: string }) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  await tx.notification.createMany({ data: ids.map((userId) => ({ companyId, userId, kind: n.kind, title: n.title, body: n.body ?? null, link: n.link ?? null })) });
}

/** يرسل لكل مستخدم نشط يملك الصلاحية (أو للمالكين إذا ownersOnly) */
export async function notifyByPerm(tx: Tx, companyId: number, perm: Perm | 'OWNER', n: { kind: string; title: string; body?: string; link?: string }, exceptUserId?: number) {
  const users = await tx.user.findMany({ where: { companyId, active: true, role: { kind: perm === 'OWNER' ? 'OWNER' : { not: 'DRIVER' } } }, select: { id: true, role: { select: { kind: true, permissions: true } } } });
  const ids = users
    .filter((u) => u.id !== exceptUserId)
    .filter((u) => (perm === 'OWNER' ? u.role.kind === 'OWNER' : effectivePerms(u.role.kind, u.role.permissions).has(perm)))
    .map((u) => u.id);
  await notifyUsers(tx, companyId, ids, n);
}
