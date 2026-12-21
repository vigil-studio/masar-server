import { notFound } from 'next/navigation';
import { driverCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { ISSUE_TYPE, STAGE_KIND_TONE, lbl } from '@/lib/labels';
import { getIssueForCtx } from '@/server/issues';
import { NotFoundError } from '@/lib/errors';
import { Badge } from '@/components/ui';
import { Attachments } from '@/components/Attachments';

export default async function DriverIssue({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const id = Number((await params).id);
  const sp = await searchParams;
  let issue;
  try { issue = await getIssueForCtx(ctx, Number.isInteger(id) ? id : -1); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
  // المندوب يرى المراحل والملاحظات العامة فقط، لا التكاليف ولا التقديرات
  const events = await prisma.issueEvent.findMany({ where: { issueId: issue.id, kind: { in: ['CREATED', 'STAGE'] } }, orderBy: { at: 'asc' } });
  const stages = new Map((await prisma.issueStage.findMany({ where: { companyId: ctx.user.companyId } })).map((s) => [String(s.id), s]));
  const sName = (v: string | null) => { const s = v ? stages.get(v) : null; return s ? (locale === 'ar' ? s.nameAr : s.nameEn) : v ?? ''; };
  return (
    <>
      {sp.new && <div className="notice ok" role="status" style={{ marginBottom: 12 }}>{t('وصل بلاغك للمسؤول. تابع حالته من هنا.', 'Your report reached the manager. Follow it here.')}</div>}
      <div className="drv-car">
        <div className="row between"><h1 style={{ fontSize: 18, margin: 0 }}>#{issue.number} · {issue.vehicle.code}</h1><Badge tone={STAGE_KIND_TONE[issue.stage.kind]}>{locale === 'ar' ? issue.stage.nameAr : issue.stage.nameEn}</Badge></div>
        <div className="small mt-s">{lbl(ISSUE_TYPE, issue.type, locale)}{issue.unusable && <> · <Badge tone="bad">{t('لا تصلح للاستخدام', 'Unusable')}</Badge></>}</div>
        <p style={{ whiteSpace: 'pre-wrap' }}>{issue.description}</p>
        <div className="tiny muted">{fmtTime(issue.createdAt, locale)}</div>
      </div>
      <section className="drv-card">
        <h2>{t('المتابعة', 'Follow-up')}</h2>
        <ul className="timeline">{events.map((e) => <li key={e.id}><div>{e.kind === 'CREATED' ? t('أُنشئ البلاغ', 'Issue created') : `${t('المرحلة', 'Stage')}: ${sName(e.toVal)}`}</div><div className="when">{fmtTime(e.at, locale)}</div></li>)}</ul>
      </section>
      <section className="drv-card"><h2>{t('الصور', 'Photos')}</h2><Attachments ctx={ctx} entity="issue" entityId={issue.id} canUpload={!['CLOSED', 'CANCELLED'].includes(issue.stage.kind)} t={t} /></section>
    </>
  );
}
