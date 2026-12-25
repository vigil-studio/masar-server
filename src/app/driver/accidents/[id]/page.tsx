import { flat, idOf } from '@/lib/paging';
import { notFound } from 'next/navigation';
import { driverCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { ACCIDENT_STATUS, lbl } from '@/lib/labels';
import { NotFoundError } from '@/lib/errors';
import { getAccidentForCtx } from '@/server/accidents';
import { Badge } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Attachments } from '@/components/Attachments';
import { accidentNoteAction } from '@/app/actions/fleet';

export default async function DriverAccident({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const id = idOf((await params).id);
  const sp = flat(await searchParams);
  let a;
  try { a = await getAccidentForCtx(ctx, Number.isInteger(id) ? id : -1); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
  // المندوب يرى الحالة وما أضافه هو. ملاحظات الإدارة والمصاريف والإسناد لا تظهر له.
  const events = (await prisma.accidentEvent.findMany({ where: { accidentId: a.id, OR: [{ kind: { in: ['CREATED', 'STATUS'] } }, { kind: { in: ['NOTE', 'FILES'] }, byId: ctx.user.id }] }, orderBy: [{ at: 'asc' }, { id: 'asc' }] }));
  const closed = a.status === 'CLOSED';
  return (
    <>
      {sp.new && <div className="notice ok" role="status">{t('وصل الحادث للمسؤول. تابع حالته من هنا.', 'Your report reached the manager. Follow it here.')}</div>}
      <h1>{t('حادث', 'Accident')} <bdi className="muted">#{a.number}</bdi></h1>
      <div className="driver-wrap">
        <section className="card">
          <div className="row between"><Badge tone={ACCIDENT_STATUS[a.status].tone}>{lbl(ACCIDENT_STATUS, a.status, locale)}</Badge><span className="small muted">{t('السيارة', 'Vehicle')} {a.vehicle.code} · {fmtTime(a.occurredAt, locale)}</span></div>
          <p className="mt-s"><b><bdi>{a.place}</bdi></b></p><p style={{ whiteSpace: 'pre-wrap' }}>{a.description}</p>
          {a.externalRef && <p className="small muted">{t('المرجع الخارجي', 'External reference')}: <bdi>{a.externalRef}</bdi></p>}
          {a.unusable && <Badge tone="bad">{t('لا تصلح للاستخدام', 'Unusable')}</Badge>}
        </section>
        <section className="card"><h2>{t('المتابعة', 'Follow-up')}</h2>
          <ul className="timeline">{events.map((e) => <li key={e.id}><div>{e.kind === 'CREATED' ? t('سُجّل الحادث', 'Accident logged') : e.kind === 'STATUS' ? `${t('الحالة', 'Status')}: ${lbl(ACCIDENT_STATUS, e.toVal ?? '', locale)}` : e.kind === 'FILES' ? t(`أضفت مرفقات (${e.toVal})`, `You added files (${e.toVal})`) : <bdi>{e.note}</bdi>}</div><div className="when">{fmtTime(e.at, locale)}</div></li>)}</ul>
          {!closed && <ActionForm action={accidentNoteAction} submit={t('إضافة', 'Add')} submitClass="btn small"><input type="hidden" name="id" value={a.id} /><textarea name="note" required placeholder={t('معلومة إضافية عن الحادث', 'More information about the accident')} aria-label={t('ملاحظة', 'Note')} /></ActionForm>}
        </section>
        <section className="card"><h2>{t('الصور والمستندات', 'Photos and documents')}</h2><Attachments ctx={ctx} entity="accident" entityId={a.id} canUpload={!closed} t={t} /></section>
      </div>
    </>
  );
}
