import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod, todayRiyadh, addDays, dayStart, dayOf } from '@/lib/time';
import { getSetting } from '@/lib/settings';
import { displayStatus, lbl, OWNERSHIP, OP_STATUS, CUSTODY_STATUS, READING_SOURCE, SERVICE, ISSUE_TYPE, STAGE_KIND_TONE, EXP_STATUS, SETTLE_KIND, PRICING, KM_SCOPE, AUDIT_ACTION, ORDERS_STATUS } from '@/lib/labels';
import { computeCosts } from '@/server/costs';
import { activeContractFor } from '@/server/views';
import { Badge, Empty, Tabs } from '@/components/ui';
import { CarSide } from '@/components/brand';
import { fleetState } from '@/components/fleet';
import { ArrowLeft, Check, Clock } from 'lucide-react';
import { Period } from '@/components/Period';
import { ActionForm } from '@/components/ActionForm';
import { Attachments } from '@/components/Attachments';
import { fmtDuration } from '@/components/CostCard';
import { setStatusAction, manualReadingAction, correctReadingAction } from '@/app/actions/vehicles';

export default async function VehicleFile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.view')) notFound();
  const { t, locale } = await getT();
  const id = Number((await params).id);
  const sp = await searchParams;
  const { from, to } = parsePeriod(sp);
  const tab = sp.tab ?? 'custody';
  const cid = ctx.user.companyId;
  const v = await prisma.vehicle.findFirst({
    where: { id: Number.isInteger(id) ? id : -1, companyId: cid },
    include: { contractLinks: { include: { contract: { include: { office: true, services: true } } } } },
  });
  if (!v) notFound();
  const N = nf(locale);
  const today = todayRiyadh();
  const custody = await prisma.custody.findFirst({ where: { vehicleId: id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { driver: true } });
  const s = displayStatus(v.opStatus, custody?.status);
  const contract = activeContractFor(v.contractLinks, today) as null | (typeof v.contractLinks)[number]['contract'];
  const link = contract ? v.contractLinks.find((l) => l.contractId === contract.id) : null;
  const readings = await prisma.odometerReading.findMany({ where: { vehicleId: id }, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 40 });
  const last = readings.find((r) => !r.supersededById);
  const staleDays = await getSetting(cid, 'odometer.staleDays');
  const stale = !last || last.at < dayStart(addDays(today, -staleDays));
  const canCost = ctx.perms.has('costs.view');
  const canIssues = ctx.perms.has('issues.view');
  const canAudit = ctx.perms.has('audit.view');
  const cost = canCost ? (await computeCosts(cid, from, to, [id])).get(id)! : null;
  const openDown = await prisma.downtime.findFirst({ where: { vehicleId: id, endAt: null } });
  const base = `/vehicles/${id}?${new URLSearchParams({ from, to })}`;
  const tabs = [
    ['custody', t('العهد', 'Custody')], ['odometer', t('العداد', 'Odometer')], ...(canIssues ? [['issues', t('البلاغات', 'Issues')]] : []),
    ...(canCost ? [['money', t('المصاريف والتسويات', 'Expenses & settlements')]] : []), ['downtime', t('التوقف والحالة', 'Downtime & status')], ['files', t('المرفقات', 'Attachments')], ...(canAudit ? [['activity', t('سجل النشاط', 'Activity')]] : []),
  ];

  const st = fleetState(v.opStatus, custody?.status);
  const parts = cost ? [
    { k: 'rent', l: t('الإيجار', 'Rent'), v: cost.rent }, { k: 'fuel', l: t('الوقود', 'Fuel'), v: cost.fuel },
    { k: 'repair', l: t('إصلاح غير مشمول', 'Non-covered repair'), v: cost.repair }, { k: 'other', l: t('مصاريف أخرى', 'Other'), v: cost.other },
  ] : [];
  const gross = parts.reduce((x, p) => x + p.v, 0);
  const initials = (n: string) => n.replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('');
  return (
    <>
      <section className={`v-hero st-${st}`} aria-labelledby="v-num">
        <div>
          <Link href="/vehicles" className="back"><ArrowLeft size={16} className="flip" aria-hidden="true" />{t('السيارات', 'Vehicles')}</Link>
          <div className="v-hero-row">
            <h1 className="v-bignum" id="v-num" aria-label={t(`السيارة ${v.code}`, `Vehicle ${v.code}`)}>{v.code}</h1>
            <div className="v-hero-meta">
              <span className="plate-tag">{v.plate}</span>
              <b>{v.make} {v.model} <span className="muted">· {v.year}</span></b>
              <span className="badge" style={{ ['--b' as string]: `var(--${st})` }}>{s[locale]}<span className="muted">· {lbl(OWNERSHIP, v.ownership, locale)}</span></span>
              {v.archived && <Badge tone="info" plain>{t('مؤرشفة', 'Archived')}</Badge>}
              <div className="v-hero-actions">
                {ctx.perms.has('issues.manage') && <Link className="btn small" href={`/issues/new?vehicle=${id}`}>{t('تسجيل بلاغ', 'Log issue')}</Link>}
                {ctx.perms.has('vehicles.manage') && <Link className="btn small" href={`/vehicles/${id}/edit`}>{t('تعديل', 'Edit')}</Link>}
              </div>
            </div>
          </div>
        </div>
        <figure className="v-hero-art"><CarSide label={t('رسم توضيحي لسيارة صغيرة', 'Illustration of a small car')} /><figcaption>{t('رسم توضيحي', 'Illustration')}</figcaption></figure>
      </section>
      {v.notes && <div className="notice info small" style={{ marginBottom: 14 }}>{v.notes}</div>}

      <div className="v-grid">
        <div className="v-main">
          {cost && (
            <section className="panel o-1" aria-labelledby="eq-title">
              <div className="panel-head">
                <h2 id="eq-title">{t('تكلفة السيارة لكل طلب', 'Vehicle cost per order')}</h2>
                <span className="muted">{fmtDay(from, locale)} – {fmtDay(to, locale)}</span>
              </div>
              <div data-testid="per-order">
                <span className="sr-only">{t('تكلفة السيارة لكل طلب، قبل أجور المناديب، شامل الضريبة', 'Vehicle cost per order, before driver wages, incl. VAT')}</span>
                {cost.orders.status === 'OK' && cost.perOrder != null ? (
                  <div className="eq">
                    <div className="eq-term"><b>{fmtSar(cost.net, locale, false)}</b><span>{t('ر.س صافي التكلفة', 'SAR net cost')}</span></div>
                    <span className="eq-op" aria-hidden="true">÷</span>
                    <div className="eq-term"><b>{N.format(cost.orders.matched)}</b><span>{t('طلب مطابق', 'matched orders')}</span></div>
                    <span className="eq-op" aria-hidden="true">=</span>
                    <div className="eq-term result"><b>{fmtSar(cost.perOrder, locale, false)}</b><span>{t('ر.س لكل طلب', 'SAR per order')}</span></div>
                  </div>
                ) : (
                  <div className="eq">
                    <div className="eq-term"><b>{fmtSar(cost.net, locale, false)}</b><span>{t('ر.س صافي التكلفة', 'SAR net cost')}</span></div>
                    <div className="eq-reason">
                      <b>{t('لا تُحسب تكلفة الطلب: ', 'No cost per order: ')}{lbl(ORDERS_STATUS, cost.orders.status, locale)}</b>
                      {cost.orders.reasons.length > 0 && <ul>{cost.orders.reasons.map((r, i) => <li key={i}>{locale === 'ar' ? r.ar : r.en}</li>)}</ul>}
                      {cost.orders.matched > 0 && <span className="small muted">{t(`طلبات مطابقة حتى الآن: ${N.format(cost.orders.matched)} — لا تُستخدم لمؤشر جزئي.`, `Matched so far: ${cost.orders.matched} — not used for a partial indicator.`)}</span>}
                    </div>
                  </div>
                )}
              </div>
              <p className="eq-note">{t('شامل ضريبة القيمة المضافة · قبل أجور المناديب · المعتمد فقط · ليس ربحًا ولا وفرًا', 'VAT included · before driver pay · approved only · not profit or savings')}</p>
              <div className="mt"><Period path={`/vehicles/${id}`} from={from} to={to} t={t} extra={{ tab }} /></div>
            </section>
          )}
          {cost ? (
            <section className="panel o-4" aria-labelledby="cb-title">
              <div className="panel-head"><h2 id="cb-title">{t('تفصيل التكلفة المعتمدة', 'Approved cost breakdown')}</h2><span className="muted">{t('مدة التوقف', 'Downtime')}: {fmtDuration(cost.downtimeMs, locale)}</span></div>
              <ul className="cbars">
                {parts.map((p) => (
                  <li key={p.k} className={`c-${p.k}`}>
                    <span>{p.l}</span>
                    <span className="cbar-track"><span className="cbar-fill" style={{ width: `${gross ? Math.max((p.v / gross) * 100, p.v ? 1.5 : 0) : 0}%` }} /></span>
                    <b className="cbar-val">{fmtSar(p.v, locale, false)}</b>
                    <span className="cbar-pct">{gross ? `${Math.round((p.v / gross) * 100)}%` : '—'}</span>
                  </li>
                ))}
                <li className="settle"><span>{t('تسويات مخصومة', 'Settlements deducted')}</span><span className="cbar-track" /><b className="cbar-val">{cost.settlements ? '−' + fmtSar(cost.settlements, locale, false) : fmtSar(0, locale, false)}</b><span className="cbar-pct" /></li>
              </ul>
              <div className="net-line"><span>{t('الصافي', 'Net')}</span><b>{fmtSar(cost.net, locale, false)} <small>{t('ر.س', 'SAR')}</small></b></div>
              {(cost.pending.count > 0 || cost.returned.count > 0) && (
                <p className="pending-line"><Clock size={16} aria-hidden="true" /><span>
                  {cost.pending.count > 0 && t(`${N.format(cost.pending.count)} بانتظار الاعتماد غير محسوب: ${fmtSar(cost.pending.amount, 'ar')}. `, `${cost.pending.count} pending, not counted: ${fmtSar(cost.pending.amount, 'en')}. `)}
                  {cost.returned.count > 0 && t(`${N.format(cost.returned.count)} معاد للمراجعة: ${fmtSar(cost.returned.amount, 'ar')}.`, `${cost.returned.count} returned for review: ${fmtSar(cost.returned.amount, 'en')}.`)}
                </span></p>
              )}
              <p className="tiny muted mt-s">{t('المصاريف تُنسب لفترة الخدمة وتوزّع على أيامها.', 'Expenses are attributed to their service period and spread across its days.')}</p>
            </section>
          ) : <section className="panel o-4"><p className="muted small">{t('عرض التكاليف غير متاح لدورك.', 'Costs are not available for your role.')}</p></section>}
        </div>

        <div className="v-aside">
          <section className="panel side-card o-2" aria-labelledby="cu-title">
            <h2 id="cu-title">{t('العهدة', 'Custody')}</h2>
            {custody ? (
              <div className="person">
                <span className="avatar lg" aria-hidden="true">{initials(custody.driver.name)}</span>
                <div>
                  <b>{custody.driver.name}</b><small className="ltr">{custody.driver.driverCode}</small>
                  <Badge tone={CUSTODY_STATUS[custody.status].tone}>{lbl(CUSTODY_STATUS, custody.status, locale)}</Badge>
                  <small>{t('منذ', 'Since')} {custody.startAt ? fmtTime(custody.startAt, locale) : t('لم يُوثّق الاستلام', 'pickup not documented')}{custody.shiftLabel ? ` · ${custody.shiftLabel}` : ''}</small>
                </div>
              </div>
            ) : <p className="muted small">{t('لا توجد عهدة مفتوحة.', 'No open custody.')}</p>}
            {ctx.perms.has('custody.manage') && <Link className="btn small" href={`/custody?vehicle=${id}`}>{t('إدارة العهدة', 'Manage custody')}</Link>}
          </section>
          <section className="panel side-card o-3" aria-labelledby="od-title">
            <h2 id="od-title">{t('العداد', 'Odometer')}</h2>
            {last ? (
              <>
                <div className="odo"><b>{last.value.toLocaleString('en-US')}</b><span>{t('كم', 'km')}</span></div>
                <p className="small muted" style={{ margin: 0 }}>{lbl(READING_SOURCE, last.source, locale)} · {fmtTime(last.at, locale)}</p>
                {stale && <div className="notice warn small">{t(`القراءة أقدم من ${staleDays} أيام.`, `Reading is older than ${staleDays} days.`)}</div>}
              </>
            ) : <p className="muted small">{t('لا توجد قراءة.', 'No reading yet.')}</p>}
            {contract?.kmLimit && <p className="small" style={{ margin: 0 }}>{t('حد العقد', 'Contract limit')}: <b>{N.format(contract.kmLimit)} {t('كم', 'km')}</b> · {lbl(KM_SCOPE, contract.kmLimitScope, locale)}</p>}
          </section>
          <section className="panel side-card o-5" aria-labelledby="op-title">
            <h2 id="op-title">{t('الحالة التشغيلية', 'Operational status')}</h2>
            <p className="small" style={{ margin: 0 }}><Badge tone={OP_STATUS[v.opStatus]?.tone}>{lbl(OP_STATUS, v.opStatus, locale)}</Badge>{openDown && <span className="muted tiny"> · {t('متوقفة منذ', 'down since')} {fmtTime(openDown.startAt, locale)}</span>}</p>
            {ctx.perms.has('vehicles.manage') && (
              <ActionForm action={setStatusAction} submit={t('تحديث الحالة', 'Update status')} submitClass="btn small">
                <input type="hidden" name="id" value={id} />
                <div className="stack">
                  <select name="status" defaultValue={v.opStatus} aria-label={t('الحالة', 'Status')}>
                    {Object.keys(OP_STATUS).map((k) => <option key={k} value={k}>{lbl(OP_STATUS, k, locale)}</option>)}
                  </select>
                  <input name="reason" placeholder={t('السبب (مطلوب عند التوقف)', 'Reason (required when stopping)')} aria-label={t('السبب', 'Reason')} />
                </div>
              </ActionForm>
            )}
          </section>
          <section className="panel side-card o-6" aria-labelledby="ct-title">
            <div className="row between"><h2 id="ct-title">{t('العقد', 'Contract')}</h2>{contract && <Link className="link-more" href={`/contracts/${contract.id}`}>{t('التفاصيل', 'Details')}</Link>}</div>
            {v.ownership === 'OWNED' ? <p className="muted small" style={{ margin: 0 }}>{t('سيارة مملوكة: لا عقد إيجار، ولا يُضاف إهلاك أو تمويل إلى التكلفة.', 'Owned vehicle: no rental contract; no depreciation or financing is added to cost.')}</p>
              : !contract ? <div className="notice warn small">{t('لا يوجد عقد ساري لهذه السيارة اليوم.', 'No active contract for this vehicle today.')}</div> : (
              <>
                <dl className="dl">
                  <dt>{t('الرقم', 'Number')}</dt><dd className="ltr">{contract.number}</dd>
                  <dt>{t('المكتب', 'Office')}</dt><dd>{contract.office.name}</dd>
                  <dt>{t('المدة', 'Term')}</dt><dd>{fmtDay(contract.startDate, locale)} – {fmtDay(contract.endDate, locale)}</dd>
                  <dt>{t('الإيجار', 'Rent')}</dt><dd><b>{link && fmtSar(link.rentAmount, locale)}</b> · {lbl(PRICING, contract.pricingBasis, locale)}{!contract.pricingConfirmed && <div className="tiny" style={{ color: 'var(--orange-ink)' }}>{contract.pricingNote ?? t('أساس التسعير يحتاج تأكيدًا', 'Pricing basis needs confirmation')}</div>}</dd>
                </dl>
                <h3 style={{ margin: '4px 0 0' }} className="small muted">{t('الخدمات المشمولة', 'Included services')}</h3>
                {contract.services.length ? (
                  <ul className="services">{contract.services.map((sv) => <li key={sv.id}><Check size={16} aria-hidden="true" /><div><b>{lbl(SERVICE, sv.type, locale)}{sv.label ? ` (${sv.label})` : ''}</b>{sv.terms && <small>{sv.terms}</small>}</div></li>)}</ul>
                ) : <p className="muted small" style={{ margin: 0 }}>{t('لا توجد خدمات مسجلة.', 'No services recorded.')}</p>}
              </>
            )}
          </section>
        </div>
      </div>

      <div className="mt" style={{ marginTop: 24 }}>
        <Tabs items={tabs.map(([k, l]) => ({ href: `${base}&tab=${k}`, label: l, current: tab === k }))} />
        {tab === 'custody' && <CustodyTab id={id} locale={locale} t={t} />}
        {tab === 'odometer' && (
          <section className="grid g-side">
            <div className="card flush">
              <div className="table-wrap"><table>
                <thead><tr><th>{t('الوقت', 'Time')}</th><th className="num">{t('القراءة', 'Reading')}</th><th>{t('المصدر', 'Source')}</th><th>{t('ملاحظة', 'Note')}</th></tr></thead>
                <tbody>{readings.map((r) => (
                  <tr key={r.id} style={r.supersededById ? { opacity: 0.55 } : undefined}>
                    <td className="small">{fmtTime(r.at, locale)}</td>
                    <td className="num">{r.supersededById ? <s>{r.value.toLocaleString('en-US')}</s> : r.value.toLocaleString('en-US')}</td>
                    <td className="small">{lbl(READING_SOURCE, r.source, locale)}{r.supersededById && <> · <Badge tone="info">{t('مصححة', 'Corrected')}</Badge></>}</td>
                    <td className="small">{r.note ?? ''} <span className="muted tiny">#{r.id}</span></td>
                  </tr>))}</tbody>
              </table></div>
            </div>
            {ctx.perms.has('odometer.manage') && (
              <div className="stack">
                <div className="card">
                  <h3>{t('إدخال قراءة', 'Enter reading')}</h3>
                  <ActionForm action={manualReadingAction} submit={t('حفظ', 'Save')} resetOnSuccess>
                    <input type="hidden" name="id" value={id} />
                    <div className="stack">
                      <label className="field"><span>{t('القراءة (كم)', 'Reading (km)')}</span><input name="value" inputMode="numeric" required /></label>
                      <label className="field"><span>{t('ملاحظة', 'Note')}</span><input name="note" /></label>
                    </div>
                  </ActionForm>
                </div>
                <div className="card">
                  <h3>{t('تصحيح قراءة خاطئة', 'Correct a wrong reading')}</h3>
                  <p className="tiny muted">{t('تبقى القراءة الأصلية في السجل وتُعلَّم كمصححة.', 'The original stays in the log, marked as corrected.')}</p>
                  <ActionForm action={correctReadingAction} submit={t('تصحيح', 'Correct')} resetOnSuccess>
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
        {tab === 'money' && canCost && <MoneyTab id={id} locale={locale} t={t} />}
        {tab === 'downtime' && <DowntimeTab id={id} locale={locale} t={t} />}
        {tab === 'files' && <section className="card"><Attachments ctx={ctx} entity="vehicle" entityId={id} canUpload={ctx.perms.has('vehicles.manage')} t={t} /></section>}
        {tab === 'activity' && canAudit && <ActivityTab id={id} companyId={cid} locale={locale} t={t} />}
      </div>
    </>
  );
}

type TT = (a: string, e: string) => string;

async function CustodyTab({ id, locale, t }: { id: number; locale: 'ar' | 'en'; t: TT }) {
  const list = await prisma.custody.findMany({ where: { vehicleId: id }, include: { driver: true }, orderBy: { assignedAt: 'desc' }, take: 50 });
  const users = new Map((await prisma.user.findMany({ where: { id: { in: list.flatMap((c) => [c.pickupById, c.endApprovedById].filter(Boolean) as number[]) } } })).map((u) => [u.id, u.name]));
  if (!list.length) return <section className="card"><Empty title={t('لا توجد عهد مسجلة', 'No custody records')} /></section>;
  return (
    <section className="card flush"><div className="table-wrap"><table>
      <thead><tr><th>{t('المندوب', 'Driver')}</th><th>{t('الحالة', 'Status')}</th><th>{t('الاستلام', 'Pickup')}</th><th>{t('التسليم', 'Return')}</th><th className="num">{t('العداد', 'Odometer')}</th></tr></thead>
      <tbody>{list.map((c) => (
        <tr key={c.id}>
          <td>{c.driver.name}{c.shiftLabel && <div className="muted tiny">{t('وردية', 'Shift')}: {c.shiftLabel}</div>}</td>
          <td><Badge tone={CUSTODY_STATUS[c.status].tone}>{lbl(CUSTODY_STATUS, c.status, locale)}</Badge></td>
          <td className="small">{c.startAt ? fmtTime(c.startAt, locale) : '—'}{c.pickupOnBehalf && <div className="tiny" style={{ color: 'var(--orange-ink)' }}>{t('بالنيابة عن المندوب بواسطة', 'On behalf of the driver by')} {users.get(c.pickupById!)}</div>}</td>
          <td className="small">{c.endAt ? fmtTime(c.endAt, locale) : c.returnRequestedAt ? t('طُلب ', 'Requested ') + fmtTime(c.returnRequestedAt, locale) : '—'}{c.endApprovedById && <div className="muted tiny">{t('اعتمد', 'Approved by')} {users.get(c.endApprovedById)}</div>}</td>
          <td className="num small">{c.pickupOdometer?.toLocaleString('en-US') ?? '—'} → {c.returnOdometer?.toLocaleString('en-US') ?? '—'}</td>
        </tr>))}</tbody>
    </table></div></section>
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
          <td className="small">{i.description.slice(0, 90)}</td>
          <td><Badge tone={STAGE_KIND_TONE[i.stage.kind]}>{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn}</Badge></td>
          <td className="small">{fmtTime(i.createdAt, locale)}</td>
        </tr>))}</tbody>
    </table></div></section>
  );
}

async function MoneyTab({ id, locale, t }: { id: number; locale: 'ar' | 'en'; t: TT }) {
  const exps = await prisma.expense.findMany({ where: { OR: [{ vehicleId: id }, { allocations: { some: { vehicleId: id } } }] }, include: { category: true, allocations: true }, orderBy: { serviceStart: 'desc' }, take: 80 });
  const sets = await prisma.settlement.findMany({ where: { vehicleId: id }, orderBy: { serviceStart: 'desc' } });
  return (
    <div className="stack">
      <section className="card flush"><h2>{t('المصاريف', 'Expenses')}</h2><div className="table-wrap"><table>
        <thead><tr><th>{t('النوع', 'Type')}</th><th>{t('الوصف', 'Description')}</th><th>{t('فترة الخدمة', 'Service period')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
        <tbody>{exps.map((e) => {
          const share = e.vehicleId === id ? e.total : e.allocations.find((a) => a.vehicleId === id)?.total ?? 0;
          return (
            <tr key={e.id}>
              <td className="small">{locale === 'ar' ? e.category.nameAr : e.category.nameEn}</td>
              <td className="small"><Link href={`/expenses/${e.id}`}>{e.description}</Link>{e.vehicleId == null && <div className="tiny muted">{t('حصة من مصروف مشترك', 'Share of a shared expense')} ({fmtSar(e.total, locale)})</div>}</td>
              <td className="small nowrap">{fmtDay(e.serviceStart, locale)}{e.serviceEnd !== e.serviceStart && ` – ${fmtDay(e.serviceEnd, locale)}`}</td>
              <td><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td>
              <td className="num">{fmtSar(share, locale)}</td>
            </tr>);
        })}</tbody>
      </table></div></section>
      <section className="card flush"><h2>{t('التسويات', 'Settlements')}</h2>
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
        {log.length === 0 ? <p className="muted small">{t('لا تغييرات.', 'No changes.')}</p> : <ul className="timeline">{log.map((l) => <li key={l.id}><div>{lbl(OP_STATUS, l.from, locale)} → <b>{lbl(OP_STATUS, l.to, locale)}</b></div>{l.reason && <div className="small muted">{l.reason}</div>}<div className="when">{fmtTime(l.at, locale)}</div></li>)}</ul>}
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
void dayOf;
