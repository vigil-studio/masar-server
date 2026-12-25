import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { paging, type SP, flat } from '@/lib/paging';
import { byCode } from '@/lib/sort';
import { EXP_STATUS, PROVIDER, SYNC_ERROR, SYNC_RESULT, lbl } from '@/lib/labels';
import { integrationOverview, type LinkState } from '@/server/integrations/runner';
import { credentialViews } from '@/server/integrations/credentials';
import { keepRecordLabel } from '@/server/integrations/conflict-label';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Pager } from '@/components/Pager';
import { clearCredentialsAction, mapVehicleAction, resolveConflictAction, saveCredentialsAction, syncIntegrationAction, toggleIntegrationAction, unmapVehicleAction } from '@/app/actions/fleet';

export default async function Integrations({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('integrations.view')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId, manage = ctx.perms.has('integrations.manage'), owner = ctx.kind === 'OWNER', canCost = ctx.perms.has('costs.view');
  const { providers, runs } = await integrationOverview(ctx);
  const keys = owner ? await credentialViews(ctx) : null;
  const real = providers.filter((p) => !p.simulated);
  const [mapCount, unmatched, openConflicts, resolved] = await Promise.all([
    prisma.providerVehicle.count({ where: { companyId: cid } }),
    prisma.fuelTransaction.groupBy({ by: ['provider', 'externalVehicleId', 'externalPlate'], where: { companyId: cid, vehicleId: null }, _count: true, orderBy: { externalVehicleId: 'asc' }, take: 50 }),
    prisma.fuelTransaction.findMany({ where: { companyId: cid, conflictState: 'OPEN' }, include: { vehicle: true, expense: { select: { id: true, status: true } } }, orderBy: { at: 'desc' }, take: 60 }),
    prisma.fuelTransaction.count({ where: { companyId: cid, conflictState: { in: ['SAME', 'DIFFERENT'] } } }),
  ]);
  const pg = paging(sp, mapCount, 25);
  const maps = await prisma.providerVehicle.findMany({ where: { companyId: cid }, include: { vehicle: true }, orderBy: { id: 'desc' }, skip: pg.skip, take: pg.take });
  const vehicles = manage ? (await prisma.vehicle.findMany({ where: { companyId: cid, archived: false }, select: { id: true, code: true, plate: true } })).sort(byCode) : [];
  const other = new Map((await prisma.fuelTransaction.findMany({ where: { companyId: cid, id: { in: openConflicts.map((c) => c.conflictWithId).filter((x): x is number => x != null) } }, include: { expense: { select: { id: true, status: true } } } })).map((x) => [x.id, x]));
  const shown = new Set<number>();
  const pairs = openConflicts.flatMap((a) => { const b = a.conflictWithId ? other.get(a.conflictWithId) : null; if (!b || shown.has(a.id)) return []; shown.add(a.id).add(b.id); return [[a, b] as const]; });
  const STATE: Record<LinkState, [string, string]> = {
    NOT_READY: [t('غير مربوط', 'Not connected'), 'info'], STOPPED: [t('متوقف', 'Stopped'), 'info'], NEVER: [t('جاهز، لم يُزامن بعد', 'Ready, not synced yet'), 'warn'], OK: [t('يعمل', 'Working'), 'ok'], FAILING: [t('تعذّر الاتصال', 'Failing'), 'bad'],
  };
  return (
    <>
      <Head title={t('الربط مع المزوّدين', 'Provider integrations')} sub={t('الوقود والتتبّع. كل مصروف وقود ينتظر اعتماد المالك، والموقع لا يغيّر العهدة أبدًا.', 'Fuel and tracking. Every fuel expense awaits owner approval, and location never changes custody.')} />
      {real.every((p) => p.state === 'NOT_READY') && <div className="notice warn"><b>{t('لا يوجد ربط فعلي حتى الآن.', 'No real integration is active yet.')}</b> {t('كل بطاقة توضّح ما ينقص من المزوّد أو من حساب الشركة.', 'Each card lists what is still needed from the provider or the company account.')}</div>}
      <div className="int-grid">
        {providers.map((p) => (
          <section className="card int" key={p.provider} data-provider={p.provider}>
            <div className="row between"><h2>{lbl(PROVIDER, p.provider, locale)}</h2><Badge tone={STATE[p.state][1]}>{STATE[p.state][0]}</Badge></div>
            <p className="small muted">{p.kind === 'FUEL' ? t('عمليات الوقود', 'Fuel transactions') : t('مواقع السيارات', 'Vehicle locations')}{p.simulated && <> · <b className="warn-t">{t('محاكاة للعرض، بيانات مصطنعة', 'Demo simulation, synthetic data')}</b></>}</p>
            {p.state === 'NOT_READY' ? (<><h3>{t('المطلوب للتفعيل', 'Needed to activate')}</h3><ul className="bul small">{p.missing.map((m, i) => <li key={i}>{locale === 'ar' ? m.ar : m.en}</li>)}</ul></>) : (
              <dl className="dl small">
                <dt>{t('آخر تحديث ناجح', 'Last success')}</dt><dd>{p.lastSuccessAt ? fmtTime(p.lastSuccessAt, locale) : t('لم يتم', 'Never')}</dd>
                {p.lastErrorCode && <><dt>{t('آخر خطأ', 'Last error')}</dt><dd>{lbl(SYNC_ERROR, p.lastErrorCode, locale)} <small className="muted">{fmtTime(p.lastErrorAt, locale)}</small></dd></>}
                {p.nextRetryAt && p.nextRetryAt > new Date() && <><dt>{t('المحاولة القادمة بعد', 'Next attempt after')}</dt><dd>{fmtTime(p.nextRetryAt, locale)}</dd></>}
                {!p.simulated && <><dt>{t('سيارات مربوطة', 'Mapped vehicles')}</dt><dd>{p.mapped}</dd></>}
              </dl>
            )}
            {p.state !== 'NOT_READY' && <div className="row mt-s">
              {p.enabled && ctx.perms.has(p.kind === 'FUEL' ? 'fuel.sync' : 'integrations.manage') && <ActionForm action={syncIntegrationAction} submit={t('مزامنة الآن', 'Sync now')} submitClass="btn small primary" pending={t('جارٍ…', 'Running…')}><input type="hidden" name="provider" value={p.provider} /></ActionForm>}
              {manage && <ActionForm action={toggleIntegrationAction} submit={p.enabled ? t('إيقاف المزامنة', 'Stop sync') : t('تشغيل المزامنة', 'Start sync')} submitClass="btn small"><input type="hidden" name="provider" value={p.provider} /><input type="hidden" name="on" value={p.enabled ? '0' : '1'} /></ActionForm>}
            </div>}
            {keys?.items.filter((k) => k.provider === p.provider).map((k) => { const saved = k.fields.some((f) => f.secret && f.saved); return (
              <details className="mt-s keys" key={k.provider}>
                <summary className="btn small">{t('مفاتيح الربط', 'API keys')} · {saved ? t('محفوظة', 'saved') : t('غير مدخلة', 'not entered')}</summary>
                {keys.locked && <p className="notice small mt-s">{t('الحفظ مقفل في نسخة العرض لأن دخولها متاح لأكثر من شخص. يعمل في مساحة الشركة الفعلية.', 'Saving is locked in the demo because several people can sign in. It works in the real company workspace.')}</p>}
                {k.unreadable && <p className="notice warn small mt-s">{t('تعذّرت قراءة المفاتيح المحفوظة. أدخلها من جديد.', 'Saved keys could not be read. Enter them again.')}</p>}
                <ActionForm action={saveCredentialsAction} submit={keys.locked ? undefined : t('حفظ المفاتيح', 'Save keys')} submitClass="btn small primary" className="mt-s">
                  <input type="hidden" name="provider" value={k.provider} />
                  <fieldset className="stack" disabled={keys.locked}>
                    {k.fields.map((f) => <label className="field" key={f.key}><span className="small">{locale === 'ar' ? f.ar : f.en}</span>
                      <input key={`${f.key}-${k.updatedAt?.getTime() ?? 0}`} name={f.key} dir="ltr" type={f.secret ? 'password' : f.url ? 'url' : 'text'} autoComplete={f.secret ? 'new-password' : 'off'} spellCheck={false} maxLength={2000} defaultValue={f.value} required={f.required && !(f.secret && f.saved)} placeholder={f.secret && f.saved ? t('محفوظ. اتركه فارغًا لإبقائه', 'Saved. Leave blank to keep') : f.url ? 'https://' : undefined} /></label>)}
                  </fieldset>
                </ActionForm>
                <p className="small muted mt-s">{p.state === 'NOT_READY' && saved ? t('المفاتيح محفوظة. لا يبدأ الربط حتى يكتمل المطلوب أعلاه.', 'Keys are saved. The connection starts only after the items above are complete.') : t('تُحفظ مشفّرة ولا تُعرض بعد الحفظ.', 'Stored encrypted and never shown after saving.')}</p>
                {(saved || k.unreadable) && !keys.locked && <ActionForm action={clearCredentialsAction} submit={t('إزالة المفاتيح', 'Remove keys')} submitClass="btn small" confirm={t('إزالة المفاتيح المحفوظة وإيقاف المزامنة؟', 'Remove the saved keys and stop sync?')}><input type="hidden" name="provider" value={k.provider} /></ActionForm>}
              </details>); })}
          </section>
        ))}
      </div>
      <section className="card mt" id="conflicts">
        <h2>{t('تعارضات محتملة في عمليات الوقود', 'Possible fuel transaction conflicts')} <span className="px-sub">{pairs.length}</span></h2>
        <p className="small muted">{t('سجلان للسيارة نفسها: من مصدرين بوقت ومبلغ متقاربين، أو من المصدر نفسه بالوقت نفسه وقيم مختلفة (تعديل محتمل لدى المزوّد). لا يُحذف شيء تلقائيًا، ولا يُعتمد أي منهما قبل قرار المالك.', 'Two records for the same vehicle: from two sources, close in time and amount, or from the same source at the same time with different values (a possible edit at the provider). Nothing is deleted automatically and neither can be approved before the owner decides.')}</p>
        {pairs.length === 0 ? <p className="small">{t('لا تعارضات مفتوحة.', 'No open conflicts.')}{resolved > 0 && <span className="muted"> {t('السابقة محسومة ومحفوظة.', 'Earlier ones are resolved and kept.')}</span>}</p> : pairs.map(([a, b]) => (
          <div className="item conflict" key={a.id}>
            <div className="table-wrap"><table><thead><tr><th>{t('السجل', 'Record')}</th><th>{t('المصدر', 'Source')}</th><th>{t('الوقت', 'Time')}</th><th>{t('المحطة', 'Station')}</th><th className="num">{t('لتر', 'Litres')}</th>{canCost && <th className="num">{t('المبلغ', 'Amount')}</th>}<th>{t('المصروف', 'Expense')}</th></tr></thead>
              <tbody>{[a, b].map((x, i) => <tr key={x.id}><td className="small nowrap">{i === 0 ? t('الأول', 'First') : t('الثاني', 'Second')}</td><td className="small">{lbl(PROVIDER, x.provider, locale)}</td><td className="small nowrap">{fmtTime(x.at, locale)}</td><td className="small">{x.station ?? '—'}</td><td className="num">{x.quantityMl == null ? '—' : +(x.quantityMl / 1000).toFixed(2)}</td>{canCost && <td className="num">{fmtSar(x.amount, locale)}</td>}<td className="small">{x.expense ? <Badge tone={EXP_STATUS[x.expense.status].tone}>{lbl(EXP_STATUS, x.expense.status, locale)}</Badge> : '—'}</td></tr>)}</tbody></table></div>
            <div><VCode code={a.vehicle?.code ?? '—'} plate={a.vehicle?.plate} />
              {owner ? <ActionForm action={resolveConflictAction} submit={t('حسم', 'Resolve')} submitClass="btn small primary" className="mt-s"><input type="hidden" name="id" value={a.id} />
                <div className="stack"><select name="decision" required defaultValue="" aria-label={t('القرار', 'Decision')}><option value="" disabled>{t('اختر القرار', 'Choose')}</option><option value="DIFFERENT">{t('عمليتان مختلفتان، أبقِ الاثنتين', 'Two different transactions, keep both')}</option>{[a, b].map((x, i) => <option key={x.id} value={`SAME:${x.id}`}>{keepRecordLabel(x, i, locale)}</option>)}</select><input name="note" placeholder={t('ملاحظة (اختياري)', 'Note (optional)')} aria-label={t('ملاحظة', 'Note')} /></div></ActionForm> : <p className="small muted">{t('بانتظار قرار المالك.', 'Awaiting the owner.')}</p>}</div>
          </div>
        ))}
      </section>
      <section className="card mt" id="mapping">
        <h2>{t('مطابقة السيارات بأرقام المزوّد', 'Vehicle to provider ID mapping')} <span className="px-sub">{mapCount}</span></h2>
        <p className="small muted">{t('المزوّد الحقيقي لا يُطابق بالتخمين: كل سيارة تُربط برقمها لديه. العملية غير المطابقة لا تتحول لمصروف حتى تُربط.', 'Real providers are never matched by guessing: each vehicle is linked to its ID there. An unmatched transaction becomes an expense only after mapping.')}</p>
        {unmatched.length > 0 && <div className="notice warn"><b>{t('أرقام وصلت بلا سيارة مربوطة:', 'IDs received with no mapped vehicle:')}</b> {unmatched.map((u) => <span key={`${u.provider}-${u.externalVehicleId}-${u.externalPlate}`} className="chip"><bdi>{u.externalVehicleId}</bdi>{u.externalPlate && u.externalPlate !== u.externalVehicleId && <> (<bdi>{u.externalPlate}</bdi>)</>} · {lbl(PROVIDER, u.provider, locale)} · {u._count}</span>)}</div>}
        {manage && <ActionForm action={mapVehicleAction} submit={t('ربط', 'Map')} submitClass="btn small"><div className="row">
          <select name="provider" required aria-label={t('المزوّد', 'Provider')}>{real.map((p) => <option key={p.provider} value={p.provider}>{lbl(PROVIDER, p.provider, locale)}</option>)}</select>
          <select name="vehicleId" required defaultValue="" aria-label={t('السيارة', 'Vehicle')}><option value="" disabled>{t('السيارة', 'Vehicle')}</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.plate}</option>)}</select>
          <input name="externalId" required dir="ltr" placeholder={t('رقم السيارة لدى المزوّد', 'Vehicle ID at provider')} aria-label={t('رقم السيارة لدى المزوّد', 'Vehicle ID at provider')} />
        </div></ActionForm>}
        {maps.length > 0 && <div className="table-wrap mt-s"><table><thead><tr><th>{t('المزوّد', 'Provider')}</th><th>{t('السيارة', 'Vehicle')}</th><th>{t('رقمها لدى المزوّد', 'Provider ID')}</th><th /></tr></thead><tbody>{maps.map((m) => <tr key={m.id}><td className="small">{lbl(PROVIDER, m.provider, locale)}</td><td><VCode code={m.vehicle.code} plate={m.vehicle.plate} /></td><td className="ltr small">{m.externalId}</td><td>{manage && <ActionForm action={unmapVehicleAction} submit={t('إلغاء', 'Unmap')} submitClass="btn small" confirm={t('إلغاء الربط للعمليات القادمة؟', 'Unmap for future transactions?')}><input type="hidden" name="id" value={m.id} /></ActionForm>}</td></tr>)}</tbody></table></div>}
        <Pager p={pg} path="/integrations" sp={sp} t={t} />
      </section>
      <section className="card flush mt">
        <h2>{t('سجل المزامنة', 'Sync log')}</h2>
        {runs.some((r) => r.invalid > 0) && <p className="small muted pad">{t('«غير صالح»: سجلات وصلت من المزوّد ولم تُحفظ لأن تاريخها أو مبلغها غير مقروء، أو مبلغها صفر أو سالب (مثل عملية معكوسة) أو أعلى من حد السجل الواحد. راجعها في حساب المزوّد، فهي لا تغيّر ما سُجّل هنا.', '“Invalid”: records received from the provider and not saved because the date or amount was unreadable, or the amount was zero, negative (such as a reversed fill) or above the limit for one record. Check them in the provider account; they do not change what is recorded here.')}</p>}
        {runs.length === 0 ? <Empty title={t('لا مزامنات بعد', 'No syncs yet')} /> : <div className="table-wrap"><table className="m-rec"><thead><tr><th>{t('الوقت', 'Time')}</th><th>{t('المزوّد', 'Provider')}</th><th>{t('النتيجة', 'Result')}</th><th className="num">{t('جديد', 'New')}</th><th className="num">{t('مكرر', 'Duplicate')}</th><th className="num">{t('غير مطابق', 'Unmatched')}</th><th className="num">{t('تعارض', 'Conflicts')}</th><th className="num">{t('غير صالح', 'Invalid')}</th><th className="num">{t('محاولات', 'Attempts')}</th></tr></thead>
          <tbody>{runs.map((r) => <tr key={r.id}><td className="small nowrap m-t">{fmtTime(r.startedAt, locale)}</td><td className="small" data-k={t('المزوّد', 'Provider')}>{lbl(PROVIDER, r.provider, locale)}</td><td className="m-s"><Badge tone={SYNC_RESULT[r.result]?.tone}>{lbl(SYNC_RESULT, r.result, locale)}</Badge>{r.errorCode && <div className="tiny">{lbl(SYNC_ERROR, r.errorCode, locale)}</div>}</td><td className="num" data-k={t('جديد', 'New')}>{r.added}</td><td className="num" data-k={t('مكرر', 'Duplicate')}>{r.duplicates}</td><td className="num" data-k={t('غير مطابق', 'Unmatched')}>{r.unmatched}</td><td className="num" data-k={t('تعارض', 'Conflicts')}>{r.conflicts}</td><td className="num" data-k={t('غير صالح', 'Invalid')}>{r.invalid > 0 ? <b className="warn-t">{r.invalid}</b> : 0}</td><td className="num" data-k={t('محاولات', 'Attempts')}>{r.attempts}</td></tr>)}</tbody></table></div>}
      </section>
      {ctx.perms.has('fuel.view') && <p className="small mt-s"><Link className="link" href="/fuel">{t('سجلات الوقود', 'Fuel records')}</Link></p>}
    </>
  );
}
