import { flat, idOf } from '@/lib/paging';
import { cut } from '@/lib/text';
import { canSeeRent } from '@/lib/perms';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod, todayRiyadh, addDays, dayStart, dayOf } from '@/lib/time';
import { getSetting } from '@/lib/settings';
import { lbl, OWNERSHIP, OP_STATUS, CUSTODY_STATUS, READING_SOURCE, SERVICE, ISSUE_TYPE, ACCIDENT_STATUS, DOC_TYPE, DOC_STATUS, STAGE_KIND_TONE, EXP_STATUS, SETTLE_KIND, PRICING, KM_SCOPE, AUDIT_ACTION, ORDERS_STATUS } from '@/lib/labels';
import { computeCosts } from '@/server/costs';
import { custodyPhotos } from '@/server/files';
import { activeContractFor } from '@/server/views';
import { listAccidents } from '@/server/accidents';
import { vehicleDocuments } from '@/server/documents';
import { DocDate, DocumentForm, daysLeftText } from '@/components/documents';
import type { Ctx } from '@/lib/auth';
import { Badge, Change, Empty, Field, PanelHead } from '@/components/ui';
import { CostChart, Num, PendingNote, costParts, grossOf } from '@/components/CostChart';
import { ArrowLeft, Info } from 'lucide-react';
import { PLink } from '@/components/PLink';
import { Period, periodLabel } from '@/components/Period';
import { ActionForm } from '@/components/ActionForm';
import { Attachments, HandoverPhotos } from '@/components/Attachments';
import { fmtDuration } from '@/components/CostCard';
import { setStatusAction, manualReadingAction, correctReadingAction } from '@/app/actions/vehicles';

export default async function VehicleFile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.view')) notFound();
  const { t, locale } = await getT();
  const id = idOf((await params).id);
  const sp = flat(await searchParams);
  const { from, to } = parsePeriod(sp);
  const alias: Record<string, string> = { money: 'expenses', downtime: 'status' };
  const tab0 = alias[sp.tab] ?? sp.tab ?? 'overview';
  const cid = ctx.user.companyId;
  const v = await prisma.vehicle.findFirst({
    where: { id: Number.isInteger(id) ? id : -1, companyId: cid },
    include: { contractLinks: { include: { contract: { include: { office: true, services: true } } } } },
  });
  if (!v) notFound();
  const N = nf(locale);
  const today = todayRiyadh();
  const custody = await prisma.custody.findFirst({ where: { vehicleId: id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { driver: true } });
  const contract = activeContractFor(v.contractLinks, today) as null | (typeof v.contractLinks)[number]['contract'];
  const link = contract ? v.contractLinks.find((l) => l.contractId === contract.id) : null;
  const readings = await prisma.odometerReading.findMany({ where: { vehicleId: id }, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 40 });
  const last = readings.find((r) => !r.supersededById);
  const staleDays = await getSetting(cid, 'odometer.staleDays');
  const stale = !last || last.at < dayStart(addDays(today, -staleDays));
  const canCost = ctx.perms.has('costs.view'), canContract = ctx.perms.has('contracts.view'), showRent = canSeeRent(ctx.perms);
  const canIssues = ctx.perms.has('issues.view');
  const canAudit = ctx.perms.has('audit.view');
  const cost = canCost ? (await computeCosts(cid, from, to, [id])).get(id)! : null;
  const openDown = await prisma.downtime.findFirst({ where: { vehicleId: id, endAt: null } });
  const openIssues = canIssues ? await prisma.issue.count({ where: { vehicleId: id, stage: { kind: { in: ['OPEN', 'WORKING'] } } } }) : 0;
  const canAcc = ctx.perms.has('accidents.view'), canDocs = ctx.perms.has('documents.view');
  const openAcc = canAcc ? await prisma.accident.count({ where: { vehicleId: id, status: { not: 'CLOSED' } } }) : 0;
  const docs = canDocs ? await vehicleDocuments(ctx, id) : null;
  const docsDue = docs?.filter((d) => d.current && ['EXPIRED', 'EXPIRING'].includes(d.current.status)) ?? [];
  const keepPeriod: Record<string, string> = sp.from || sp.to ? { from, to } : {};
  const tabHref = (k: string) => `/vehicles/${id}?${new URLSearchParams({ ...keepPeriod, tab: k })}`;
  const main: [string, string, number?][] = [
    ['overview', t('نظرة عامة', 'Overview')],
    ...(canContract ? [['contract', t('العقد', 'Contract')] as [string, string]] : []),
    ['custody', t('العهد', 'Custody')],
    ...(canIssues ? [['issues', t('البلاغات', 'Issues'), openIssues] as [string, string, number]] : []),
    ...(canAcc ? [['accidents', t('الحوادث', 'Accidents'), openAcc] as [string, string, number]] : []),
    ...(docs ? [['documents', t('الوثائق', 'Documents'), docsDue.length] as [string, string, number]] : []),
    ...(canCost ? [['expenses', t('المصاريف', 'Expenses'), cost?.pending.count] as [string, string, number?]] : []),
  ];
  const records: [string, string][] = [
    ['odometer', t('العداد', 'Odometer')], ['status', t('الحالة والتوقف', 'Status & downtime')], ['files', t('المرفقات', 'Attachments')],
    ...(canAudit ? [['activity', t('النشاط', 'Activity')] as [string, string]] : []),
  ];
  const tab = [...main, ...records].some(([k]) => k === tab0) ? tab0 : 'overview';

  const issuesOpen = canIssues && tab === 'overview' ? await prisma.issue.findMany({ where: { vehicleId: id, stage: { kind: { in: ['OPEN', 'WORKING'] } } }, include: { stage: true }, orderBy: { createdAt: 'desc' }, take: 3 }) : [];
  const issuesAll = canIssues ? await prisma.issue.count({ where: { vehicleId: id } }) : 0;
  const noContract = v.ownership === 'OWNED' ? t('سيارة مملوكة: لا عقد إيجار، ولا يُضاف إهلاك أو تمويل إلى التكلفة.', 'Owned vehicle: no rental contract; no depreciation or financing is added to cost.') : t('لا يوجد عقد ساري لهذه السيارة اليوم.', 'No active contract for this vehicle today.');
  const kmLimit = contract?.kmLimit ? `${N.format(contract.kmLimit)} ${t('كم', 'km')} · ${lbl(KM_SCOPE, contract.kmLimitScope, locale)}` : t('بلا حد مسجّل', 'No limit recorded');
  // المبلغ لمن يرى المبالغ أو يدير العقود؛ غيره يرى أساس التسعير فقط
  const rent = link && contract ? `${showRent ? `${fmtSar(link.rentAmount, locale)} · ` : ''}${lbl(PRICING, contract.pricingBasis, locale)}` : '—';
  const fact = (label: string, value: React.ReactNode, note?: React.ReactNode, cls = '') => <div className={cls}><dt>{label}</dt><dd><b>{value}</b>{note && <small>{note}</small>}</dd></div>;
  const period = cost && <Period path={`/vehicles/${id}`} from={from} to={to} t={t} extra={{ tab }} />;

  return (
    <div className="s2 s2-car">
      <div className="band">
      <Link href="/vehicles" className="back"><ArrowLeft size={15} className="flip" aria-hidden="true" />{t('الأسطول', 'Fleet')}</Link>
      <header className="vh">
        <div className="vh-top">
          <div>
            <h1 id="v-num">{t(`السيارة ${v.code}`, `Vehicle ${v.code}`)}</h1>
            <p className="vh-sub"><bdi>{v.make} {v.model} {v.year}</bdi><span className="sep" aria-hidden="true">·</span><bdi className="vh-plate">{v.plate}</bdi><span className="sep" aria-hidden="true">·</span><span>{lbl(OWNERSHIP, v.ownership, locale)}</span>{v.archived && <><span className="sep" aria-hidden="true">·</span><b>{t('مؤرشفة', 'Archived')}</b></>}</p>
          </div>
          <div className="phead-tools">
            {ctx.perms.has('vehicles.manage') && <Link className="btn small" href={`/vehicles/${id}/edit`}>{t('تعديل', 'Edit')}</Link>}
            {ctx.perms.has('issues.manage') && <Link className="btn small primary" href={`/issues/new?vehicle=${id}`}>{t('تسجيل بلاغ', 'Log issue')}</Link>}
          </div>
        </div>
        {/* أربع حقائق لحظية لا تتبع الفترة. الجاهزية التشغيلية والعهدة حقلان منفصلان. */}
        <dl className="vh-facts">
          {fact(t('الحالة التشغيلية', 'Operational status'), <><i className="dot" aria-hidden="true" />{lbl(OP_STATUS, v.opStatus, locale)}</>, openDown ? <>{t('متوقفة منذ', 'Down since')} {fmtDay(dayOf(openDown.startAt), locale)}</> : canIssues ? (openIssues ? t(`بلاغات مفتوحة: ${N.format(openIssues)}`, `Open issues: ${openIssues}`) : t('لا بلاغات مفتوحة', 'No open issues')) : null, v.opStatus === 'ACTIVE' ? 'st-working' : 'st-stopped')}
          {fact(t('المندوب والعهدة', 'Driver and custody'), custody ? custody.driver.name : t('بلا مندوب', 'No driver'), custody ? <>{lbl(CUSTODY_STATUS, custody.status, locale)}{custody.driver.driverCode && <> · <bdi>{custody.driver.driverCode}</bdi></>}</> : t('لا عهدة مفتوحة', 'No open custody'))}
          {fact(t('العداد', 'Odometer'), last ? `${last.value.toLocaleString('en-US')} ${t('كم', 'km')}` : '—', last ? <>{t('قراءة', 'Read')} {fmtDay(dayOf(last.at), locale)}{stale && t('، قديمة', ', outdated')}</> : t('لا قراءة مسجلة', 'No reading'), stale ? 'stale' : '')}
          {canContract && fact(t('نهاية العقد', 'Contract ends'), contract ? fmtDay(contract.endDate, locale) : t('لا عقد', 'No contract'), contract ? <bdi>{contract.number}</bdi> : lbl(OWNERSHIP, v.ownership, locale))}
        </dl>
      </header>
      <nav className="tabs" aria-label={t('أقسام ملف السيارة', 'Vehicle file sections')}>
        {main.map(([k, l, n]) => <PLink key={k} href={tabHref(k)} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}{n ? <em className="count">{n}</em> : null}</PLink>)}
        <span className="tabs-sep" aria-hidden="true" />
        {records.map(([k, l]) => <PLink key={k} href={tabHref(k)} scroll={false} className="minor" aria-current={tab === k ? 'page' : undefined}>{l}</PLink>)}
      </nav>
      </div>
      {docsDue.length > 0 && tab === 'overview' && <div className="notice warn">{docsDue.map((d) => `${lbl(DOC_TYPE, d.type, locale)}: ${daysLeftText(d.current!.daysLeft, t)}`).join('، ')}. <Link className="link" href={tabHref('documents')} scroll={false}>{t('الوثائق', 'Documents')}</Link></div>}
      {v.notes && <div className="notice">{v.notes}</div>}
      <div className="tabpanel" key={tab}>
        {tab === 'overview' && (
          <div className={`ov ${cost ? '' : 'solo'}`}>
            {cost && (
              <section className="panel-x" aria-labelledby="ov-c">
                <PanelHead id="ov-c" title={t('الملخص المالي', 'Financial summary')}>{period}</PanelHead>
                <div className="fin" data-testid="per-order">
                  <span className="sr-only">{t('تكلفة السيارة لكل طلب، قبل أجور المناديب، شامل الضريبة', 'Vehicle cost per order, before driver wages, incl. VAT')}</span>
                  <div><span>{t('صافي التكلفة', 'Net cost')}</span><b><Num>{fmtSar(cost.net, locale, false)}</Num><small>{t('ر.س', 'SAR')}</small></b></div>
                  <div><span>{t('الطلبات المطابقة', 'Matched orders')}</span><b>{N.format(cost.orders.matched)}</b></div>
                  <div><span>{t('التكلفة لكل طلب', 'Cost per order')}{cost.perOrder != null && cost.orders.through && <>{' '}{t(`حتى ${fmtDay(cost.orders.through, 'ar')}`, `to ${fmtDay(cost.orders.through, 'en')}`)}</>}</span>{cost.orders.status === 'OK' && cost.perOrder != null ? <b><Num>{fmtSar(cost.perOrder, locale, false)}</Num><small>{t('ر.س', 'SAR')}</small></b> : <em>{t('غير متاحة', 'Not available')}</em>}</div>
                </div>
                {cost.perOrder == null && (
                  <div className="fin-why"><Info size={15} strokeWidth={1.75} className="ic" aria-hidden="true" /><div><b>{lbl(ORDERS_STATUS, cost.orders.status, locale)}</b>
                    {cost.orders.reasons.length + cost.orders.notes.length > 0 && <ul>{[...cost.orders.reasons, ...cost.orders.notes].map((r, i) => <li key={i}>{locale === 'ar' ? r.ar : r.en}</li>)}</ul>}</div></div>
                )}
                {cost.perOrder != null && (cost.orders.through || cost.orders.notes.length > 0) && (
                  <div className="fin-why" data-testid="order-notes"><Info size={15} strokeWidth={1.75} className="ic" aria-hidden="true" /><div>
                    {cost.orders.through && <span>{t(`الفترة لم تنتهِ. حُسبت التكلفة لكل طلب من ${fmtSar(cost.orders.net, 'ar')} حتى ${fmtDay(cost.orders.through, 'ar')}، وهو آخر يوم في التقارير.`, `The period is still open. Cost per order uses ${fmtSar(cost.orders.net, 'en')} up to ${fmtDay(cost.orders.through, 'en')}, the last reported day.`)}</span>}
                    {cost.orders.notes.length > 0 && <ul>{cost.orders.notes.map((r, i) => <li key={i}>{locale === 'ar' ? r.ar : r.en}</li>)}</ul>}</div></div>
                )}
                {cost.net < 0 && <div className="fin-why"><Info size={15} strokeWidth={1.75} className="ic" aria-hidden="true" /><div>{t('صافي التكلفة سالب: التسويات المعتمدة أكبر من المصاريف المعتمدة في الفترة.', 'Net cost is negative: approved settlements exceed approved expenses in this period.')}</div></div>}
                <CostChart s={cost} net={cost.net} locale={locale} t={t} href={tabHref('expenses')} />
                <p className="px-note">{t(`المصاريف المعتمدة في ${periodLabel(from, to, 'ar')}، شامل الضريبة، قبل أجور المناديب. ليست ربحًا ولا وفرًا.`, `Approved expenses in ${periodLabel(from, to, 'en')}, VAT included, before driver pay. Not profit or savings.`)}</p>
                <PendingNote p={cost.pending} returned={cost.returned} locale={locale} t={t} href={tabHref('expenses')} />
              </section>
            )}
            <div className="ov-side">
              {canIssues && (
                <section className="panel-x" aria-labelledby="ov-i">
                  <PanelHead id="ov-i" title={t('البلاغات المفتوحة', 'Open issues')}>{issuesAll > 0 && <Link className="link" href={tabHref('issues')} scroll={false}>{t(`السجل (${N.format(issuesAll)})`, `History (${issuesAll})`)}</Link>}</PanelHead>
                  {issuesOpen.length ? (
                    <ul className="ov-iss">{issuesOpen.map((i) => (
                      <li key={i.id} className={`k-${i.stage.kind.toLowerCase()}`}><Link className="iss-link" href={`/issues/${i.id}`}>{lbl(ISSUE_TYPE, i.type, locale)} <bdi className="muted">#{i.number}</bdi></Link><p>{cut(i.description, 120)}</p><small><i className="dot" aria-hidden="true" />{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn} · {fmtDay(dayOf(i.createdAt), locale)}</small></li>
                    ))}</ul>
                  ) : <p className="px-empty">{t('لا بلاغات مفتوحة على هذه السيارة.', 'No open issues on this vehicle.')}</p>}
                </section>
              )}
              {canContract && <section className="panel-x" aria-labelledby="ov-k">
                <PanelHead id="ov-k" title={t('عقد الإيجار', 'Rental contract')}>{contract && <Link className="link" href={tabHref('contract')} scroll={false}>{t('تفاصيل العقد', 'Contract details')}</Link>}</PanelHead>
                {contract ? (
                  <dl className="fields">
                    <Field label={t('المكتب', 'Office')}>{contract.office.name}</Field>
                    <Field label={t('الإيجار', 'Rent')}>{rent}</Field>
                    <Field label={t('حد الكيلومترات', 'Km limit')}>{kmLimit}</Field>
                    <Field label={t('الصيانة الدورية', 'Periodic service')}>{contract.services.some((x) => x.type === 'PERIODIC_MAINTENANCE') ? t('مشمولة، لا تُحسب تكلفة', 'Covered, not a cost') : t('غير مشمولة', 'Not covered')}</Field>
                    {cost && <Field label={t('التوقف في الفترة', 'Downtime in period')}>{cost.downtimeMs ? fmtDuration(cost.downtimeMs, locale) : t('لا توقف', 'None')}</Field>}
                  </dl>
                ) : <p className="px-empty">{noContract}</p>}
              </section>}
            </div>
          </div>
        )}
        {tab === 'contract' && canContract && (contract ? (
          <div className="ov">
            <section className="panel-x" aria-labelledby="ct-t">
              <PanelHead id="ct-t" title={<>{t('العقد', 'Contract')} <bdi>{contract.number}</bdi></>}><Link className="link" href={`/contracts/${contract.id}`}>{t('صفحة العقد', 'Contract page')}</Link></PanelHead>
              <dl className="fields">
                <Field label={t('المكتب', 'Office')}>{contract.office.name}</Field>
                <Field label={t('المدة', 'Term')}>{t(`من ${fmtDay(contract.startDate, 'ar')} إلى ${fmtDay(contract.endDate, 'ar')}`, `${fmtDay(contract.startDate, 'en')} to ${fmtDay(contract.endDate, 'en')}`)}</Field>
                <Field label={t('الإيجار', 'Rent')}>{rent}{!contract.pricingConfirmed && <small className="warn-t">{contract.pricingNote ?? t('أساس التسعير يحتاج تأكيدًا', 'Pricing basis needs confirmation')}</small>}</Field>
                <Field label={t('حد الكيلومترات', 'Km limit')}>{kmLimit}</Field>
                <Field label={t('عداد البداية', 'Start odometer')}>{link?.startOdometer != null ? `${link.startOdometer.toLocaleString('en-US')} ${t('كم', 'km')}` : t('غير مسجّل', 'Not recorded')}</Field>
              </dl>
            </section>
            <section className="panel-x" aria-labelledby="sv-t">
              <PanelHead id="sv-t" title={t('الخدمات المشمولة', 'Included services')} />
              {contract.services.length ? <><ul className="ov-iss">{contract.services.map((sv) => <li key={sv.id}><b>{lbl(SERVICE, sv.type, locale)}{sv.label ? ` (${sv.label})` : ''}</b>{sv.terms && <p>{sv.terms}</p>}</li>)}</ul>
                <p className="px-note foot">{t('المشمول بالعقد لا يُحسب تكلفة إضافية على السيارة.', 'Covered work is not added to the vehicle cost.')}</p></>
                : <p className="px-empty">{t('لا توجد خدمات مسجلة.', 'No services recorded.')}</p>}
            </section>
          </div>
        ) : <section className="panel-x"><Empty title={noContract} /></section>)}
        {tab === 'custody' && (
          <section className="panel-x lst" aria-labelledby="cu-t">
            <PanelHead id="cu-t" title={t('سجل العهد', 'Custody history')}>{ctx.perms.has('custody.manage') && <Link className="btn small" href={`/custody?vehicle=${id}`}>{t('إدارة العهدة', 'Manage custody')}</Link>}</PanelHead>
            <CustodyTab ctx={ctx} id={id} locale={locale} t={t} />
          </section>
        )}
        {tab === 'odometer' && (
          <section className="grid g-side">
            <div className="card flush">
              <div className="table-wrap"><table>
                <thead><tr><th>{t('الوقت', 'Time')}</th><th className="num">{t('القراءة', 'Reading')}</th><th>{t('المصدر', 'Source')}</th><th>{t('ملاحظة', 'Note')}</th></tr></thead>
                <tbody>{readings.map((r) => (
                  <tr key={r.id} style={r.supersededById ? { opacity: 0.55 } : undefined}>
                    <td className="small">{fmtTime(r.at, locale)}</td>
                    <td className="num">{r.supersededById ? <s>{r.value.toLocaleString('en-US')}</s> : r.value.toLocaleString('en-US')}</td>
                    <td className="small">{lbl(READING_SOURCE, r.source, locale)}{r.supersededById && <> · <Badge tone="info">{r.supersededById === r.id ? t('ملغاة', 'Voided') : t('مصححة', 'Corrected')}</Badge></>}</td>
                    <td className="small">{r.note ?? ''} <span className="muted tiny">#{r.id}</span></td>
                  </tr>))}</tbody>
              </table></div>
            </div>
            {ctx.perms.has('odometer.manage') && (
              <div className="stack">
                <div className="card">
                  <h3>{t('إدخال قراءة', 'Enter reading')}</h3>
                  <ActionForm action={manualReadingAction} submit={t('حفظ', 'Save')}>
                    <input type="hidden" name="id" value={id} />
                    <div className="stack">
                      <label className="field"><span>{t('القراءة (كم)', 'Reading (km)')}</span><input name="value" inputMode="numeric" required /></label>
                      <label className="field"><span>{t('ملاحظة', 'Note')}</span><input name="note" /></label>
                    </div>
                  </ActionForm>
                </div>
                <div className="card">
                  <h3>{t('تصحيح قراءة خاطئة', 'Correct a wrong reading')}</h3>
                  <ActionForm action={correctReadingAction} submit={t('تصحيح', 'Correct')}>
                    <div className="stack">
                      <label className="field"><span>{t('رقم القراءة (#)', 'Reading no. (#)')}</span><input name="readingId" inputMode="numeric" required /></label>
                      <label className="field"><span>{t('القيمة الصحيحة', 'Correct value')}</span><input name="value" inputMode="numeric" required /></label>
                      <label className="field"><span>{t('السبب', 'Reason')}</span><input name="reason" required /></label>
                    </div>
                  </ActionForm>
                </div>
              </div>
            )}
          </section>
        )}
        {tab === 'issues' && canIssues && <IssuesTab id={id} locale={locale} t={t} />}
        {tab === 'accidents' && canAcc && <AccidentsTab ctx={ctx} id={id} locale={locale} t={t} />}
        {tab === 'documents' && docs && <DocumentsTab docs={docs} id={id} manage={ctx.perms.has('documents.manage')} locale={locale} t={t} />}
        {tab === 'expenses' && cost && (
          <div className="stack">
            <section className="panel-x" aria-labelledby="ex-t">
              <PanelHead id="ex-t" title={t('ملخص المصاريف', 'Expense summary')}>{period}</PanelHead>
              <table className="tbl">
                <thead><tr><th scope="col">{t('البند', 'Category')}</th><th scope="col">{t('كيف حُسب', 'How it is calculated')}</th><th scope="col" className="r">{t('الإجمالي', 'Total')} ({t('ر.س', 'SAR')})</th></tr></thead>
                <tbody>
                  {costParts(cost, t).map((p) => (
                    <tr key={p.k} className={p.v ? '' : 'zero'}><th scope="row"><i className={`sw c-${p.k}`} aria-hidden="true" />{p.l}</th>
                      <td>{!p.v ? t('لا شيء معتمد في الفترة', 'Nothing approved in the period') : p.k === 'rent' ? (contract ? <>{t('العقد', 'Contract')} <Link className="link" href={tabHref('contract')} scroll={false}><bdi>{contract.number}</bdi></Link></> : t('إيجار معتمد', 'Approved rent')) : p.k === 'fuel' ? t('مجموع الوقود المعتمد', 'Total approved fuel') : p.k === 'repair' ? t('خارج تغطية العقد فقط. المشمول لا يُحسب.', 'Outside contract cover only. Covered work is not counted.') : t('مجموع البنود المعتمدة الأخرى', 'Total of other approved items')}</td>
                      <td className="r" dir="ltr">{fmtSar(p.v, locale, false)}</td></tr>
                  ))}
                  {cost.settlements !== 0 && <>
                    <tr className="sum"><th scope="row">{t('إجمالي البنود', 'Total')}</th><td /><td className="r" dir="ltr">{fmtSar(grossOf(cost), locale, false)}</td></tr>
                    <tr className="ded"><th scope="row">{t('خصم التسويات', 'Less settlements')}</th><td>{t('يُطرح من الإجمالي', 'Subtracted from the total')}</td><td className="r" dir="ltr">−{fmtSar(cost.settlements, locale, false)}</td></tr>
                  </>}
                </tbody>
                <tfoot><tr><th scope="row" colSpan={2}>{t('الصافي المعتمد', 'Approved net')}</th><td className="r" dir="ltr">{fmtSar(cost.net, locale, false)}</td></tr></tfoot>
              </table>
              <p className="px-note foot">{t(`المعتمد في ${periodLabel(from, to, 'ar')}، شامل الضريبة. كل مصروف يُوزّع على أيام خدمته.`, `Approved in ${periodLabel(from, to, 'en')}, VAT included. Each expense is spread over its service days.`)}</p>
              <PendingNote p={cost.pending} returned={cost.returned} locale={locale} t={t} />
            </section>
            <MoneyTab id={id} locale={locale} t={t} />
          </div>
        )}
        {tab === 'status' && (
          <div className="stack">
            <div className="row between">
              <p><Badge tone={OP_STATUS[v.opStatus]?.tone}>{lbl(OP_STATUS, v.opStatus, locale)}</Badge>{openDown && <span className="muted small"> · {t('متوقفة منذ', 'down since')} {fmtTime(openDown.startAt, locale)}</span>}</p>
              {ctx.perms.has('vehicles.manage') && (
                <ActionForm action={setStatusAction} submit={t('تحديث الحالة', 'Update status')} submitClass="btn small">
                  <input type="hidden" name="id" value={id} />
                  <div className="row">
                    <select name="status" defaultValue={v.opStatus} aria-label={t('الحالة', 'Status')}>
                      {Object.keys(OP_STATUS).map((k) => <option key={k} value={k}>{lbl(OP_STATUS, k, locale)}</option>)}
                    </select>
                    <input name="reason" placeholder={t('السبب (مطلوب عند التوقف)', 'Reason (required when stopping)')} aria-label={t('السبب', 'Reason')} />
                  </div>
                </ActionForm>
              )}
            </div>
            <DowntimeTab id={id} locale={locale} t={t} />
          </div>
        )}
        {tab === 'files' && <section className="card"><Attachments ctx={ctx} entity="vehicle" entityId={id} canUpload={ctx.perms.has('vehicles.manage')} t={t} /></section>}
        {tab === 'activity' && canAudit && <ActivityTab id={id} companyId={cid} locale={locale} t={t} />}
      </div>
    </div>
  );
}

type TT = (a: string, e: string) => string;

async function CustodyTab({ ctx, id, locale, t }: { ctx: Ctx; id: number; locale: 'ar' | 'en'; t: TT }) {
  const list = await prisma.custody.findMany({ where: { vehicleId: id }, include: { driver: true }, orderBy: { assignedAt: 'desc' }, take: 50 });
  const users = new Map((await prisma.user.findMany({ where: { id: { in: list.flatMap((c) => [c.pickupById, c.endApprovedById].filter(Boolean) as number[]) } } })).map((u) => [u.id, u.name]));
  if (!list.length) return <Empty title={t('لا توجد عهد مسجلة', 'No custody records')} />;
  const photos = await custodyPhotos(ctx, list);
  // قراءة واحدة تُذكر مناسبتها، والقراءتان بترتيبهما
  const odo = (a: number | null, b: number | null) => {
    const n = (x: number) => x.toLocaleString('en-US');
    if (a != null && b != null) return <Change from={n(a)} to={n(b)} locale={locale} />;
    return a != null ? <span>{n(a)} {t('عند الاستلام', 'at pickup')}</span> : b != null ? <span>{n(b)} {t('عند التسليم', 'at return')}</span> : '—';
  };
  return (
    <div className="table-wrap"><table className="m-rec">
      <thead><tr><th>{t('المندوب', 'Driver')}</th><th>{t('الحالة', 'Status')}</th><th>{t('الاستلام', 'Pickup')}</th><th>{t('التسليم', 'Return')}</th><th className="num">{t('العداد', 'Odometer')}</th></tr></thead>
      <tbody>{list.map((c) => (
        <tr key={c.id}>
          <td className="m-t"><b>{c.driver.name}</b>{c.shiftLabel && <div className="muted tiny">{t('وردية', 'Shift')}: {c.shiftLabel}</div>}<HandoverPhotos list={photos.get(c.id)} t={t} /></td>
          <td className="m-s"><Badge tone={CUSTODY_STATUS[c.status].tone}>{lbl(CUSTODY_STATUS, c.status, locale)}</Badge></td>
          <td className="small" data-k={t('الاستلام', 'Pickup')}>{c.startAt ? fmtTime(c.startAt, locale) : '—'}{c.pickupOnBehalf && <div className="tiny warn-t">{t('بالنيابة عن المندوب بواسطة', 'On behalf of the driver by')} {users.get(c.pickupById!)}</div>}</td>
          <td className="small" data-k={t('التسليم', 'Return')}>{c.endAt ? fmtTime(c.endAt, locale) : c.returnRequestedAt ? t('طُلب ', 'Requested ') + fmtTime(c.returnRequestedAt, locale) : '—'}{c.endApprovedById && <div className="muted tiny">{t('اعتمد', 'Approved by')} {users.get(c.endApprovedById)}</div>}</td>
          <td className="num small" data-k={t('العداد', 'Odometer')}>{odo(c.pickupOdometer, c.returnOdometer)}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

async function IssuesTab({ id, locale, t }: { id: number; locale: 'ar' | 'en'; t: TT }) {
  const list = await prisma.issue.findMany({ where: { vehicleId: id }, include: { stage: true }, orderBy: { createdAt: 'desc' } });
  if (!list.length) return <section className="card"><Empty title={t('لا توجد بلاغات', 'No issues')} /></section>;
  return (
    <section className="card flush"><div className="table-wrap"><table>
      <thead><tr><th>#</th><th>{t('النوع', 'Type')}</th><th>{t('الوصف', 'Description')}</th><th>{t('المرحلة', 'Stage')}</th><th>{t('التاريخ', 'Date')}</th></tr></thead>
      <tbody>{list.map((i) => (
        <tr key={i.id}>
          <td><Link className="rowlink" href={`/issues/${i.id}`}>#{i.number}</Link></td>
          <td>{lbl(ISSUE_TYPE, i.type, locale)}</td>
          <td className="small">{cut(i.description, 90)}</td>
          <td><Badge tone={STAGE_KIND_TONE[i.stage.kind]}>{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn}</Badge></td>
          <td className="small">{fmtTime(i.createdAt, locale)}</td>
        </tr>))}</tbody>
    </table></div></section>
  );
}

async function AccidentsTab({ ctx, id, locale, t }: { ctx: Ctx; id: number; locale: 'ar' | 'en'; t: TT }) {
  const list = await listAccidents(ctx, { vehicleId: id }, { skip: 0, take: 50 });
  return (
    <section className="card flush"><h2>{t('حوادث السيارة', 'Vehicle accidents')} {ctx.perms.has('accidents.manage') && <Link className="btn small" style={{ float: 'inline-end' }} href={`/accidents/new?vehicle=${id}`}>{t('تسجيل حادث', 'Log accident')}</Link>}</h2>
      {!list.length ? <Empty title={t('لا حوادث مسجلة', 'No accidents recorded')} /> : <div className="table-wrap"><table className="m-rec">
        <thead><tr><th>#</th><th>{t('الوقت', 'Time')}</th><th>{t('المكان', 'Place')}</th><th>{t('المندوب وقت الحادث', 'Driver at the time')}</th><th>{t('الحالة', 'Status')}</th></tr></thead>
        <tbody>{list.map((a) => <tr key={a.id}><td className="m-t"><Link className="rowlink" href={`/accidents/${a.id}`}>#{a.number}</Link></td><td className="small nowrap" data-k={t('الوقت', 'Time')}>{fmtTime(a.occurredAt, locale)}</td><td className="small" data-k={t('المكان', 'Place')}><bdi>{a.place}</bdi></td><td className="small" data-k={t('المندوب', 'Driver')}>{a.driver?.name ?? '—'}</td><td className="m-s"><Badge tone={ACCIDENT_STATUS[a.status].tone}>{lbl(ACCIDENT_STATUS, a.status, locale)}</Badge></td></tr>)}</tbody>
      </table></div>}
      {list.length === 50 && <p className="px-note foot"><Link className="link" href={`/accidents?status=ALL&vehicle=${id}`}>{t('كل حوادث السيارة', 'All accidents of this vehicle')}</Link></p>}
    </section>
  );
}

function DocumentsTab({ docs, id, manage, locale, t }: { docs: Awaited<ReturnType<typeof vehicleDocuments>>; id: number; manage: boolean; locale: 'ar' | 'en'; t: TT }) {
  type D = NonNullable<(typeof docs)[number]['current']>;
  const files = (d: D) => d.files.length ? d.files.map((f) => <a key={f.id} className="link" href={`/api/files/${f.id}`} target="_blank" rel="noopener">{f.fileName}</a>) : <span className="muted">—</span>;
  return (
    <div className="stack">
      <p className="small muted">{t('الحالة من التاريخ المسجّل هنا، وليست تحققًا رسميًا. رفع نسخة جديدة لا يجدد الوثيقة لدى الجهة.', 'Status comes from the date recorded here; it is not an official verification. Uploading a new version does not renew the document with the issuer.')}</p>
      <div className="grid g2">{docs.map(({ type, current: d, history }) => (
        <section className="card doc" key={type} data-doc={type}>
          <div className="row between"><h2>{lbl(DOC_TYPE, type, locale)}</h2><Badge tone={DOC_STATUS[d?.status ?? 'MISSING'].tone}>{lbl(DOC_STATUS, d?.status ?? 'MISSING', locale)}</Badge></div>
          {d ? (
            <dl className="dl small">
              <dt>{t('الانتهاء', 'Expiry')}</dt><dd><DocDate day={d.expiryDate} calendar={d.expiryCalendar} input={d.expiryInput} locale={locale} t={t} />{d.daysLeft != null && <div>{daysLeftText(d.daysLeft, t)}</div>}</dd>
              {d.issueDate && <><dt>{t('الإصدار', 'Issued')}</dt><dd><DocDate day={d.issueDate} calendar={d.issueCalendar} input={d.issueInput} locale={locale} t={t} /></dd></>}
              {d.number && <><dt>{t('الرقم', 'Number')}</dt><dd><bdi>{d.number}</bdi></dd></>}
              {d.issuer && <><dt>{t('الجهة', 'Issuer')}</dt><dd>{d.issuer}</dd></>}
              {d.notes && <><dt>{t('ملاحظات', 'Notes')}</dt><dd>{d.notes}</dd></>}
              <dt>{t('الملف', 'File')}</dt><dd className="files">{files(d)}</dd>
              <dt>{t('رفعها', 'Uploaded by')}</dt><dd><bdi>{d.uploader}</bdi> · {fmtTime(d.createdAt, locale)}</dd>
            </dl>
          ) : <p className="small muted">{t('لم تُرفع بعد.', 'Not uploaded yet.')}</p>}
          {history.length > 0 && <details className="mt-s"><summary className="link small">{t(`النسخ السابقة (${history.length})`, `Previous versions (${history.length})`)}</summary><ul className="timeline mt-s">{history.map((h) => <li key={h.id}><div>{t(`نسخة ${h.version}`, `Version ${h.version}`)} · {t('الانتهاء', 'Expiry')}: <DocDate day={h.expiryDate} calendar={h.expiryCalendar} input={h.expiryInput} locale={locale} t={t} /></div><div className="small files">{files(h)}</div><div className="when">{h.uploader} · {fmtTime(h.createdAt, locale)}</div></li>)}</ul></details>}
          {manage && <details className="mt-s"><summary className="btn small">{d ? t('رفع نسخة جديدة', 'Upload new version') : t('رفع الوثيقة', 'Upload document')}</summary><div className="mt-s"><DocumentForm t={t} locale={locale} vehicleId={id} type={type} replacing={!!d} /></div></details>}
        </section>
      ))}</div>
    </div>
  );
}

async function MoneyTab({ id, locale, t }: { id: number; locale: 'ar' | 'en'; t: TT }) {
  const exps = await prisma.expense.findMany({ where: { OR: [{ vehicleId: id }, { allocations: { some: { vehicleId: id } } }] }, include: { category: true, allocations: true }, orderBy: { serviceStart: 'desc' }, take: 80 });
  const sets = await prisma.settlement.findMany({ where: { vehicleId: id }, orderBy: { serviceStart: 'desc' } });
  return (
    <div className="stack">
      <section className="card flush"><h2>{t('سجل المصاريف', 'Expense records')} <span className="px-sub">{t('كل الفترات', 'All periods')}</span></h2><div className="table-wrap"><table className="m-rows">
        <thead><tr><th>{t('النوع', 'Type')}</th><th>{t('الوصف', 'Description')}</th><th>{t('فترة الخدمة', 'Service period')}</th><th className="hide-m">{t('المستند', 'Document')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
        <tbody>{exps.map((e) => {
          const share = e.vehicleId === id ? e.total : e.allocations.find((a) => a.vehicleId === id)?.total ?? 0;
          return (
            <tr key={e.id}>
              <td className="m-b solo">{locale === 'ar' ? e.category.nameAr : e.category.nameEn}</td>
              <td className="m-c"><Link href={`/expenses/${e.id}`}>{e.description}</Link>{e.vehicleId == null && <div className="tiny muted">{t('حصة من مصروف مشترك', 'Share of a shared expense')} ({fmtSar(e.total, locale)})</div>}</td>
              <td className="small nowrap m-d">{fmtDay(e.serviceStart, locale)}{e.serviceEnd !== e.serviceStart && ` – ${fmtDay(e.serviceEnd, locale)}`}</td>
              <td className="small hide-m">{e.docAttachmentId != null ? t('مرفق', 'Attached') : <span className="muted">{t('بلا مستند', 'No document')}</span>}</td>
              <td className="m-e"><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td>
              <td className="num m-amt">{fmtSar(share, locale)}</td>
            </tr>);
        })}</tbody>
      </table></div></section>
      <section className="card flush"><h2>{t('التسويات', 'Settlements')} <span className="px-sub">{t('كل الفترات', 'All periods')}</span></h2>
        {sets.length === 0 ? <Empty title={t('لا توجد تسويات', 'No settlements')} /> : <div className="table-wrap"><table>
          <thead><tr><th>{t('النوع', 'Type')}</th><th>{t('المصدر والسبب', 'Source & reason')}</th><th>{t('الفترة', 'Period')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
          <tbody>{sets.map((s) => (
            <tr key={s.id}><td>{lbl(SETTLE_KIND, s.kind, locale)}</td><td className="small">{s.source} — {s.reason}</td><td className="small">{fmtDay(s.serviceStart, locale)} – {fmtDay(s.serviceEnd, locale)}</td><td><Badge tone={EXP_STATUS[s.status]?.tone}>{lbl(EXP_STATUS, s.status, locale)}</Badge></td><td className="num">− {fmtSar(s.amount, locale)}</td></tr>
          ))}</tbody></table></div>}
      </section>
    </div>
  );
}

async function DowntimeTab({ id, locale, t }: { id: number; locale: 'ar' | 'en'; t: TT }) {
  const downs = await prisma.downtime.findMany({ where: { vehicleId: id }, orderBy: { startAt: 'desc' } });
  const log = await prisma.vehicleStatusLog.findMany({ where: { vehicleId: id }, orderBy: { at: 'desc' }, take: 40 });
  return (
    <div className="grid g2">
      <section className="card flush"><h2>{t('فترات التوقف', 'Downtime periods')}</h2>
        {downs.length === 0 ? <Empty title={t('لا توجد فترات توقف', 'No downtime')} /> : <div className="table-wrap"><table>
          <thead><tr><th>{t('من', 'From')}</th><th>{t('إلى', 'To')}</th><th>{t('السبب', 'Reason')}</th></tr></thead>
          <tbody>{downs.map((d) => <tr key={d.id}><td className="small">{fmtTime(d.startAt, locale)}</td><td className="small">{d.endAt ? fmtTime(d.endAt, locale) : <Badge tone="bad">{t('مستمرة', 'Ongoing')}</Badge>}</td><td className="small">{d.reason}</td></tr>)}</tbody></table></div>}
      </section>
      <section className="card"><h2>{t('سجل الحالة', 'Status log')}</h2>
        {log.length === 0 ? <p className="muted small">{t('لا تغييرات.', 'No changes.')}</p> : <ul className="timeline">{log.map((l) => <li key={l.id}><div><Change from={lbl(OP_STATUS, l.from, locale)} to={<b>{lbl(OP_STATUS, l.to, locale)}</b>} locale={locale} /></div>{l.reason && <div className="small muted">{l.reason}</div>}<div className="when">{fmtTime(l.at, locale)}</div></li>)}</ul>}
      </section>
    </div>
  );
}

async function ActivityTab({ id, companyId, locale, t }: { id: number; companyId: number; locale: 'ar' | 'en'; t: TT }) {
  const custodyIds = (await prisma.custody.findMany({ where: { vehicleId: id }, select: { id: true } })).map((c) => c.id);
  const logs = await prisma.auditLog.findMany({ where: { companyId, OR: [{ entity: 'vehicle', entityId: id }, { entity: 'custody', entityId: { in: custodyIds } }] }, orderBy: { at: 'desc' }, take: 60 });
  const users = new Map((await prisma.user.findMany({ where: { companyId } })).map((u) => [u.id, u.name]));
  if (!logs.length) return <section className="card"><Empty title={t('لا يوجد نشاط مسجل', 'No activity')} /></section>;
  return (
    <section className="card"><ul className="timeline">{logs.map((l) => (
      <li key={l.id}><div><b>{lbl(AUDIT_ACTION, l.action, locale)}</b> — {l.actorId ? users.get(l.actorId) : t('النظام', 'System')}</div>{l.reason && <div className="small muted">{l.reason}</div>}<div className="when">{fmtTime(l.at, locale)}</div></li>
    ))}</ul></section>
  );
}
