import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod, todayRiyadh, addDays, dayStart, dayOf } from '@/lib/time';
import { getSetting } from '@/lib/settings';
import { displayStatus, lbl, OWNERSHIP, OP_STATUS, CUSTODY_STATUS, READING_SOURCE, SERVICE, ISSUE_TYPE, STAGE_KIND_TONE, EXP_STATUS, SETTLE_KIND, PRICING, KM_SCOPE, AUDIT_ACTION } from '@/lib/labels';
import { computeCosts } from '@/server/costs';
import { activeContractFor } from '@/server/views';
import { Badge, Empty, Head, Tabs, VCode } from '@/components/ui';
import { Period } from '@/components/Period';
import { ActionForm } from '@/components/ActionForm';
import { Attachments } from '@/components/Attachments';
import { CostBreakdown, PerOrderMetric, fmtDuration } from '@/components/CostCard';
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

  return (
    <>
      <Head
        title={t(`السيارة ${v.code}`, `Vehicle ${v.code}`)}
        crumbs={[{ href: '/vehicles', label: t('السيارات', 'Vehicles') }]}
        sub={<span className="row" style={{ gap: 8 }}><VCode code={v.code} plate={v.plate} /> {v.make} {v.model} {v.year} · {lbl(OWNERSHIP, v.ownership, locale)} <Badge tone={s.tone}>{s[locale]}</Badge>{v.archived && <Badge tone="info">{t('مؤرشفة', 'Archived')}</Badge>}</span>}
        actions={<>{ctx.perms.has('vehicles.manage') && <Link className="btn" href={`/vehicles/${id}/edit`}>{t('تعديل', 'Edit')}</Link>}{ctx.perms.has('issues.manage') && <Link className="btn" href={`/issues/new?vehicle=${id}`}>{t('تسجيل بلاغ', 'Log issue')}</Link>}</>}
      />
      {v.notes && <div className="notice info small" style={{ marginBottom: 14 }}>{v.notes}</div>}

      <div className="grid g3">
        <section className="card">
          <h2>{t('العهدة', 'Custody')}</h2>
          {custody ? (
            <dl className="dl">
              <dt>{t('المندوب', 'Driver')}</dt><dd>{custody.driver.name} <span className="muted tiny">{custody.driver.driverCode}</span></dd>
              <dt>{t('الحالة', 'Status')}</dt><dd><Badge tone={CUSTODY_STATUS[custody.status].tone}>{lbl(CUSTODY_STATUS, custody.status, locale)}</Badge></dd>
              <dt>{t('منذ', 'Since')}</dt><dd>{custody.startAt ? fmtTime(custody.startAt, locale) : t('لم يُوثّق الاستلام', 'Pickup not documented')}</dd>
              {custody.shiftLabel && <><dt>{t('الوردية', 'Shift')}</dt><dd>{custody.shiftLabel}</dd></>}
            </dl>
          ) : <p className="muted small">{t('لا توجد عهدة مفتوحة.', 'No open custody.')}</p>}
          {ctx.perms.has('custody.manage') && <Link className="btn small mt-s" href={`/custody?vehicle=${id}`}>{t('إدارة العهدة', 'Manage custody')}</Link>}
        </section>
        <section className="card">
          <h2>{t('الحالة التشغيلية', 'Operational status')}</h2>
          <p className="small"><Badge tone={OP_STATUS[v.opStatus]?.tone}>{lbl(OP_STATUS, v.opStatus, locale)}</Badge>{openDown && <span className="muted tiny"> · {t('متوقفة منذ', 'down since')} {fmtTime(openDown.startAt, locale)}</span>}</p>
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
        <section className="card">
          <h2>{t('العداد', 'Odometer')}</h2>
          {last ? (
            <>
              <div style={{ fontSize: 26, fontWeight: 700 }} className="num">{last.value.toLocaleString('en-US')} <span className="small muted">{t('كم', 'km')}</span></div>
              <p className="small muted" style={{ margin: 0 }}>{lbl(READING_SOURCE, last.source, locale)} · {fmtTime(last.at, locale)}</p>
              {stale && <div className="notice warn small mt-s">{t(`القراءة أقدم من ${staleDays} أيام.`, `Reading is older than ${staleDays} days.`)}</div>}
            </>
          ) : <p className="muted small">{t('لا توجد قراءة.', 'No reading yet.')}</p>}
        </section>
      </div>

      <section className="card mt">
        <div className="row between">
          <h2 style={{ margin: 0 }}>{t('العقد', 'Contract')}</h2>
          {contract && <Link className="small" href={`/contracts/${contract.id}`}>{t('تفاصيل العقد', 'Contract details')}</Link>}
        </div>
        {v.ownership === 'OWNED' ? <p className="muted small">{t('سيارة مملوكة: لا تحتاج عقد إيجار. لا يُضاف إهلاك أو تمويل أو قيمة شراء إلى تكلفة التشغيل.', 'Owned vehicle: no rental contract. No depreciation, financing or purchase value is added to operating cost.')}</p>
          : !contract ? <div className="notice warn small mt-s">{t('لا يوجد عقد ساري لهذه السيارة اليوم.', 'No active contract for this vehicle today.')}</div> : (
          <div className="grid g2 mt-s">
            <dl className="dl">
              <dt>{t('الرقم', 'Number')}</dt><dd>{contract.number}</dd>
              <dt>{t('المكتب', 'Office')}</dt><dd>{contract.office.name}</dd>
              <dt>{t('المدة', 'Term')}</dt><dd>{fmtDay(contract.startDate, locale)} – {fmtDay(contract.endDate, locale)}</dd>
              <dt>{t('الإيجار', 'Rent')}</dt><dd>{link && fmtSar(link.rentAmount, locale)} · {lbl(PRICING, contract.pricingBasis, locale)}{!contract.pricingConfirmed && <div className="tiny" style={{ color: 'var(--orange-ink)' }}>{contract.pricingNote ?? t('أساس التسعير يحتاج تأكيدًا', 'Pricing basis needs confirmation')}</div>}</dd>
              {contract.kmLimit && <><dt>{t('حد الكيلومترات', 'Km limit')}</dt><dd>{N.format(contract.kmLimit)} {t('كم', 'km')} · {lbl(KM_SCOPE, contract.kmLimitScope, locale)}</dd></>}
            </dl>
            <div>
              <h3>{t('الخدمات المشمولة', 'Included services')}</h3>
              {contract.services.length ? <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>{contract.services.map((sv) => <li key={sv.id}>{lbl(SERVICE, sv.type, locale)}{sv.label ? ` (${sv.label})` : ''}{sv.terms && <span className="muted"> — {sv.terms}</span>}</li>)}</ul> : <p className="muted small">{t('لا توجد خدمات مسجلة.', 'No services recorded.')}</p>}
            </div>
          </div>
        )}
      </section>

      {cost && (
        <section className="card mt" aria-labelledby="cost-h">
          <div className="row between" style={{ marginBottom: 12 }}>
            <h2 id="cost-h" style={{ margin: 0 }}>{t('التكلفة', 'Cost')} <span className="muted small">· {fmtDay(from, locale)} – {fmtDay(to, locale)}</span></h2>
            <Period path={`/vehicles/${id}`} from={from} to={to} t={t} extra={{ tab }} />
          </div>
          <div className="grid g2">
            <CostBreakdown c={cost} locale={locale} t={t} />
            <div className="stack">
              <PerOrderMetric c={cost} locale={locale} t={t} from={from} to={to} />
              <div className="small muted">{t('مدة التوقف في الفترة', 'Downtime in period')}: <b>{fmtDuration(cost.downtimeMs, locale)}</b></div>
            </div>
          </div>
        </section>
      )}

      <div className="mt">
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
