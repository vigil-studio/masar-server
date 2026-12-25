import { flat } from '@/lib/paging';
import { cut } from '@/lib/text';
import { canSeeRent } from '@/lib/perms';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { AUDIT_ACTION, lbl } from '@/lib/labels';
import { Change, Empty, Head } from '@/components/ui';

const ENTITIES: Record<string, [string, string]> = {
  vehicle: ['السيارات', 'Vehicles'], custody: ['العهد', 'Custody'], contract: ['العقود', 'Contracts'], issue: ['البلاغات', 'Issues'], accident: ['الحوادث', 'Accidents'], document: ['الوثائق', 'Documents'], expense: ['المصاريف', 'Expenses'], settlement: ['التسويات', 'Settlements'],
  integration: ['الربط', 'Integrations'], order_import: ['استيراد الطلبات', 'Order imports'], user: ['المستخدمون', 'Users'], role: ['الأدوار', 'Roles'], Setting: ['الإعدادات', 'Settings'], Report: ['التقارير', 'Reports'],
};

function diff(before: string | null, after: string | null) {
  try {
    const b = before ? JSON.parse(before) : {}, a = after ? JSON.parse(after) : {};
    if (typeof b !== 'object' || typeof a !== 'object') return [];
    const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])].filter((k) => !['updatedAt', 'createdAt', 'companyId', 'id'].includes(k));
    return keys.filter((k) => JSON.stringify(b?.[k]) !== JSON.stringify(a?.[k])).slice(0, 8).map((k) => ({ k, b: b?.[k], a: a?.[k] }));
  } catch { return []; }
}
const RENT = ['rentAmount'], MONEY = ['amount', 'net', 'vat', 'total', 'allocations', 'archivedNet'];
/** السجل يحفظ المبالغ كاملة، وعرضها يتبع صلاحية التكاليف والإيجار نفسها في بقية الصفحات */
const hide = (v: unknown, keys: string[]): unknown => Array.isArray(v) ? v.map((x) => hide(x, keys)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)).map(([k, x]) => [k, hide(x, keys)])) : v;
const show = (v: unknown) => (v == null ? '—' : typeof v === 'object' ? cut(JSON.stringify(v), 80) : cut(String(v), 80));

export default async function Activity({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('audit.view')) notFound();
  const hidden = [...(canSeeRent(ctx.perms) ? [] : RENT), ...(ctx.perms.has('costs.view') ? [] : MONEY)];
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId;
  const page = Math.max(1, Number(sp.page) || 1);
  const where = { companyId: cid, ...(sp.entity && Object.hasOwn(ENTITIES, sp.entity) ? { entity: sp.entity } : {}), ...(Number(sp.actor) > 0 ? { actorId: Number(sp.actor) } : {}) };
  const [list, total, users] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { at: 'desc' }, take: 50, skip: (page - 1) * 50 }),
    prisma.auditLog.count({ where }),
    prisma.user.findMany({ where: { companyId: cid } }),
  ]);
  const uname = new Map(users.map((u) => [u.id, u.name]));
  const q = (p: number) => `/activity?${new URLSearchParams({ ...(sp.entity ? { entity: sp.entity } : {}), ...(sp.actor ? { actor: sp.actor } : {}), page: String(p) })}`;
  return (
    <>
      <Head title={t('سجل النشاط', 'Activity log')} sub={t('من فعل ماذا ومتى، مع القيمة السابقة والجديدة والسبب. السجل لا يُعدّل من الواجهة.', 'Who did what and when, with before/after values and the reason. The log cannot be edited from the UI.')} />
      <form method="get" className="toolbar" style={{ justifyContent: 'flex-start' }}>
        <select name="entity" defaultValue={sp.entity ?? ''} aria-label={t('العنصر', 'Entity')}><option value="">{t('كل العناصر', 'All entities')}</option>{Object.entries(ENTITIES).map(([e, l]) => <option key={e} value={e}>{t(l[0], l[1])}</option>)}</select>
        <select name="actor" defaultValue={sp.actor ?? ''} aria-label={t('المنفّذ', 'Actor')}><option value="">{t('كل المستخدمين', 'All users')}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <button className="btn small">{t('تصفية', 'Filter')}</button>
      </form>
      <section className="card flush">
        {list.length === 0 ? <Empty title={t('لا يوجد نشاط', 'No activity')} /> : <div className="table-wrap"><table>
          <thead><tr><th>{t('الوقت', 'Time')}</th><th>{t('المنفّذ', 'Actor')}</th><th>{t('الإجراء', 'Action')}</th><th>{t('التغييرات', 'Changes')}</th><th>{t('السبب', 'Reason')}</th></tr></thead>
          <tbody>{list.map((a) => {
            const d = diff(a.before, a.after).filter((x) => !hidden.includes(x.k)).map((x) => ({ k: x.k, b: hide(x.b, hidden), a: hide(x.a, hidden) }));
            return (
              <tr key={a.id}>
                <td className="small nowrap">{fmtTime(a.at, locale)}</td>
                <td className="small">{a.actorId ? uname.get(a.actorId) : t('النظام', 'System')}</td>
                <td className="small">{lbl(AUDIT_ACTION, a.action, locale)}<div className="tiny muted ltr">{a.entity}{a.entityId ? ` #${a.entityId}` : ''}</div></td>
                <td className="tiny">{d.length ? d.map((x) => <div key={x.k}><span className="ltr">{x.k}</span>: <Change from={<span className="muted">{show(x.b)}</span>} to={<b>{show(x.a)}</b>} locale={locale} /></div>) : <span className="muted">—</span>}</td>
                <td className="small">{a.reason ?? ''}</td>
              </tr>);
          })}</tbody></table></div>}
      </section>
      <div className="row between mt-s small">
        <span className="muted">{total} {t('سجل', 'entries')}</span>
        <span className="row">{page > 1 && <a className="btn small" href={q(page - 1)}>{t('الأحدث', 'Newer')}</a>}{page * 50 < total && <a className="btn small" href={q(page + 1)}>{t('الأقدم', 'Older')}</a>}</span>
      </div>
    </>
  );
}
