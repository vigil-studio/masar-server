import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { getSetting } from '@/lib/settings';
import { STAGE_KIND_TONE } from '@/lib/labels';
import { externalChannels } from '@/server/notify';
import { DOC_TYPES, getAlertDays } from '@/server/documents';
import { DOC_TYPE, lbl } from '@/lib/labels';
import { Badge, Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { saveSettingAction, saveStageAction, saveCategoryAction } from '@/app/actions/admin';

export default async function Settings() {
  const ctx = await staffCtx();
  if (!ctx.perms.has('settings.manage')) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const [pickup, ret, maxKm, stale, alertDays, kmPct, vat] = await Promise.all([
    getSetting(cid, 'handover.pickup'), getSetting(cid, 'handover.return'), getSetting(cid, 'odometer.maxDailyKm'), getSetting(cid, 'odometer.staleDays'),
    getSetting(cid, 'contracts.alertDaysDefault'), getSetting(cid, 'km.alertPercent'), getSetting(cid, 'vat.defaultRateBp'),
  ]);
  const [docDays, staleMin, conflictMin] = await Promise.all([getAlertDays(cid), getSetting(cid, 'tracking.staleMinutes'), getSetting(cid, 'fuel.conflictMinutes')]);
  const stages = await prisma.issueStage.findMany({ where: { companyId: cid }, orderBy: { order: 'asc' } });
  const cats = await prisma.expenseCategory.findMany({ where: { companyId: cid }, orderBy: { id: 'asc' } });
  const kindLabel: Record<string, string> = { OPEN: t('بداية', 'Opening'), WORKING: t('قيد العمل', 'In progress'), CLOSED: t('إغلاق', 'Closing'), CANCELLED: t('إلغاء', 'Cancel') };
  const Num = ({ k, label, hint, value, kind = 'num' }: { k: string; label: string; hint: string; value: number; kind?: 'num' | 'pct' }) => (
    <ActionForm action={saveSettingAction} hideSubmit className="settings-row">
      <input type="hidden" name="key" value={k} /><input type="hidden" name="kind" value={kind} />
      <label className="field grow"><span>{label}</span><small>{hint}</small></label>
      <input name="value" defaultValue={kind === 'pct' ? value / 100 : value} inputMode="decimal" aria-label={label} style={{ width: 120 }} />
      <button className="btn small">{t('حفظ', 'Save')}</button>
    </ActionForm>
  );
  const Handover = ({ k, title, v }: { k: string; title: string; v: { odometer: boolean; fuel: boolean; photos: boolean; notes: boolean } }) => (
    <ActionForm action={saveSettingAction} submit={t('حفظ', 'Save')} submitClass="btn small">
      <input type="hidden" name="key" value={k} /><input type="hidden" name="kind" value="obj" />
      <h3>{title}</h3>
      <div className="row">
        <label className="check"><input type="checkbox" name="odometer" defaultChecked={v.odometer} /> {t('قراءة العداد', 'Odometer')}</label>
        <label className="check"><input type="checkbox" name="fuel" defaultChecked={v.fuel} /> {t('مستوى الوقود', 'Fuel level')}</label>
        <label className="check"><input type="checkbox" name="photos" defaultChecked={v.photos} /> {t('صور', 'Photos')}</label>
        <label className="check"><input type="checkbox" name="notes" defaultChecked={v.notes} /> {t('ملاحظات', 'Notes')}</label>
      </div>
    </ActionForm>
  );
  return (
    <>
      <Head title={t('الإعدادات', 'Settings')} sub={t('كل تعديل يُسجّل في سجل النشاط بالقيمة السابقة والجديدة.', 'Every change is logged with the previous and new value.')} />
      <div className="grid g2">
        <section className="card">
          <h2>{t('متطلبات الاستلام والتسليم', 'Handover requirements')}</h2>
          <div className="stack">
            <Handover k="handover.pickup" title={t('عند الاستلام', 'At pickup')} v={pickup} />
            <Handover k="handover.return" title={t('عند طلب التسليم', 'At return request')} v={ret} />
          </div>
        </section>
        <section className="card">
          <h2>{t('العداد والتنبيهات والضريبة', 'Odometer, alerts & VAT')}</h2>
          <Num k="odometer.maxDailyKm" label={t('أقصى زيادة منطقية في اليوم (كم)', 'Max plausible km per day')} hint={t('تُرفض القراءة إذا تجاوزت هذا المعدل منذ آخر قراءة.', 'Readings above this rate since the last one are rejected.')} value={maxKm} />
          <Num k="odometer.staleDays" label={t('العداد يعتبر قديمًا بعد (يوم)', 'Odometer stale after (days)')} hint={t('يظهر تنبيه ويُذكَّر المندوب بالتحديث.', 'Shows an alert and reminds the driver.')} value={stale} />
          <Num k="contracts.alertDaysDefault" label={t('تنبيه انتهاء العقد الافتراضي (يوم)', 'Default contract-end alert (days)')} hint={t('لكل عقد قيمته الخاصة أيضًا.', 'Each contract also has its own value.')} value={alertDays} />
          <Num k="km.alertPercent" label={t('تنبيه حد الكيلومترات عند (٪)', 'Km-limit alert at (%)')} hint={t('نسبة من حد العقد.', 'Share of the contract limit.')} value={kmPct} />
          <Num k="vat.defaultRateBp" kind="pct" label={t('نسبة ضريبة القيمة المضافة الافتراضية (٪)', 'Default VAT rate (%)')} hint={t('تُخزّن مع كل مصروف وقت تسجيله، ولا تغيّر المصاريف السابقة.', 'Stored with each expense at entry; past expenses do not change.')} value={vat} />
        </section>
      </div>
      <div className="grid g2 mt">
        <section className="card" id="documents">
          <h2>{t('تنبيهات الوثائق', 'Document alerts')}</h2>
          <p className="tiny muted">{t('كم يومًا قبل الانتهاء تظهر الوثيقة «قريبة الانتهاء». التنبيه داخل المنصة فقط.', 'How many days before expiry a document shows as “expiring soon”. In-app alerts only.')}</p>
          {DOC_TYPES.map((k) => <Num key={k} k={`documents.alertDays.${k}`} label={lbl(DOC_TYPE, k, locale)} hint={t('من 1 إلى 180 يومًا', '1 to 180 days')} value={docDays[k]} />)}
        </section>
        <section className="card">
          <h2>{t('الربط', 'Integrations')}</h2>
          <Num k="tracking.staleMinutes" label={t('الموقع يعتبر قديمًا بعد (دقيقة)', 'Location is stale after (minutes)')} hint={t('بعدها يظهر «آخر موقع معروف».', 'After that it shows as “last known location”.')} value={staleMin} />
          <Num k="fuel.conflictMinutes" label={t('نافذة كشف تعارض الوقود (دقيقة)', 'Fuel conflict window (minutes)')} hint={t('عمليتان من مزوّدين للسيارة نفسها ضمن هذه المدة تظهران للمراجعة.', 'Two providers’ transactions for the same vehicle within this time are flagged for review.')} value={conflictMin} />
        </section>
      </div>
      <div className="grid g2 mt">
        <section className="card">
          <h2>{t('مراحل البلاغات', 'Issue stages')}</h2>
          <p className="tiny muted">{t('يمكن تغيير الأسماء والترتيب وإضافة مراحل عمل. مرحلة البداية والإغلاق والإلغاء ثابتة المعنى.', 'Names and order can change and work stages can be added. Opening, closing and cancel keep their meaning.')}</p>
          {stages.map((s) => (
            <ActionForm key={s.id} action={saveStageAction} hideSubmit className="settings-row">
              <input type="hidden" name="id" value={s.id} />
              <input name="order" defaultValue={s.order} aria-label={t('الترتيب', 'Order')} style={{ width: 56 }} inputMode="numeric" />
              <input name="nameAr" defaultValue={s.nameAr} aria-label={t('الاسم بالعربية', 'Arabic name')} className="grow" style={{ minWidth: 120 }} />
              <input name="nameEn" defaultValue={s.nameEn} aria-label={t('الاسم بالإنجليزية', 'English name')} className="grow" style={{ minWidth: 120 }} dir="ltr" />
              <Badge tone={STAGE_KIND_TONE[s.kind]}>{kindLabel[s.kind]}</Badge>
              {s.kind === 'WORKING' && <label className="check tiny"><input type="checkbox" name="archived" defaultChecked={s.archived} /> {t('مخفية', 'Hidden')}</label>}
              <button className="btn small">{t('حفظ', 'Save')}</button>
            </ActionForm>
          ))}
          <ActionForm action={saveStageAction} hideSubmit className="settings-row">
            <input name="order" placeholder="#" aria-label={t('الترتيب', 'Order')} style={{ width: 56 }} inputMode="numeric" required />
            <input name="nameAr" placeholder={t('مرحلة جديدة', 'New stage')} aria-label={t('الاسم بالعربية', 'Arabic name')} className="grow" required />
            <input name="nameEn" placeholder="New stage" aria-label={t('الاسم بالإنجليزية', 'English name')} className="grow" dir="ltr" required />
            <button className="btn small">{t('إضافة', 'Add')}</button>
          </ActionForm>
        </section>
        <section className="card">
          <h2>{t('أنواع المصاريف', 'Expense types')}</h2>
          {cats.map((c) => (
            <ActionForm key={c.id} action={saveCategoryAction} hideSubmit className="settings-row">
              <input type="hidden" name="id" value={c.id} />
              <input name="nameAr" defaultValue={c.nameAr} aria-label={t('الاسم بالعربية', 'Arabic name')} className="grow" />
              <input name="nameEn" defaultValue={c.nameEn} aria-label={t('الاسم بالإنجليزية', 'English name')} className="grow" dir="ltr" />
              {c.key && ['rent', 'fuel', 'repair'].includes(c.key) ? <Badge tone="info">{t('أساسي', 'Core')}</Badge> : <label className="check tiny"><input type="checkbox" name="archived" defaultChecked={c.archived} /> {t('مخفي', 'Hidden')}</label>}
              <button className="btn small">{t('حفظ', 'Save')}</button>
            </ActionForm>
          ))}
          <ActionForm action={saveCategoryAction} hideSubmit className="settings-row">
            <input name="nameAr" placeholder={t('نوع جديد', 'New type')} aria-label={t('الاسم بالعربية', 'Arabic name')} className="grow" required />
            <input name="nameEn" placeholder="New type" aria-label={t('الاسم بالإنجليزية', 'English name')} className="grow" dir="ltr" required />
            <button className="btn small">{t('إضافة', 'Add')}</button>
          </ActionForm>
        </section>
      </div>
      <section className="card mt">
        <h2>{t('قنوات التنبيه', 'Notification channels')}</h2>
        <p className="small">{t('التنبيهات تعمل داخل المنصة الآن. البريد وواتساب جاهزة كنقاط ربط، وغير مفعّلة لأنها تحتاج مزوّدًا وحسابًا من الجهة.', 'In-app notifications work now. Email and WhatsApp are ready as extension points and are off until a provider and account are supplied.')}</p>
        <div className="row">{externalChannels.map((c) => <Badge key={c.name} tone="info">{c.name}: {c.enabled ? t('مفعّل', 'on') : t('غير مفعّل', 'off')}</Badge>)}<Badge tone="ok">{t('داخل المنصة: مفعّل', 'In-app: on')}</Badge></div>
      </section>
    </>
  );
}
