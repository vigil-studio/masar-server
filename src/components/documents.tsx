import { ActionForm } from './ActionForm';
import { uploadDocumentAction } from '@/app/actions/fleet';
import { DOC_TYPES } from '@/server/documents';
import { hijriText } from '@/lib/hijri';
import { fmtDay, type Locale } from '@/lib/i18n';
import { DOC_TYPE, lbl } from '@/lib/labels';

type TT = (a: string, e: string) => string;

/** تاريخ الوثيقة: الميلادي المستخدم في الحساب، وتحته ما أدخله المستخدم إذا كان هجريًا */
export function DocDate({ day, calendar, input, locale, t }: { day: string | null; calendar: string | null; input: string | null; locale: Locale; t: TT }) {
  if (!day) return <span className="muted">{t('غير مسجّل', 'Not recorded')}</span>;
  return <><bdi>{fmtDay(day, locale)}</bdi> <small className="muted">{calendar === 'HIJRI' ? t(`أُدخل هجريًا ${input}`, `entered as Hijri ${input}`) : <>{t('يوافق', 'Hijri')} <bdi>{hijriText(day)}</bdi>{t(' هـ', '')}</>}</small></>;
}
export function daysLeftText(n: number | null, t: TT) {
  if (n == null) return '';
  if (n === 0) return t('تنتهي اليوم', 'Expires today');
  const a = Math.abs(n);
  const ar = a === 1 ? 'يوم واحد' : a === 2 ? 'يومان' : `${a} ${a >= 3 && a <= 10 ? 'أيام' : 'يومًا'}`;
  return n < 0 ? t(`انتهت منذ ${a === 2 ? 'يومين' : ar}`, `Expired ${a} day${a === 1 ? '' : 's'} ago`) : t(`باقي ${ar}`, `${a} day${a === 1 ? '' : 's'} left`);
}

const DateField = ({ name, label, t }: { name: 'issue' | 'expiry'; label: string; t: TT }) => (
  <div className="field"><span id={`${name}-l`}>{label}</span>
    <div className="date-cal"><input name={`${name}Date`} placeholder="YYYY-MM-DD" dir="ltr" inputMode="numeric" maxLength={10} aria-labelledby={`${name}-l`} />
      <select name={`${name}Calendar`} defaultValue="" aria-label={`${label}: ${t('التقويم', 'calendar')}`}><option value="">{t('التقويم', 'Calendar')}</option><option value="GREGORIAN">{t('ميلادي', 'Gregorian')}</option><option value="HIJRI">{t('هجري', 'Hijri')}</option></select></div>
  </div>
);

/** نموذج رفع وثيقة. المطلوب: السيارة والنوع والملف فقط. */
export function DocumentForm({ t, locale, vehicleId, type, vehicles, back, replacing }: { t: TT; locale: Locale; vehicleId?: number; type?: string; vehicles?: { id: number; code: string; plate: string }[]; back?: 'vehicle'; replacing?: boolean }) {
  return (
    <ActionForm action={uploadDocumentAction} submit={replacing ? t('رفع النسخة الجديدة', 'Upload new version') : t('رفع الوثيقة', 'Upload document')} pending={t('جارٍ الرفع…', 'Uploading…')} submitClass="btn small primary" resetOnSuccess>
      {back && <input type="hidden" name="back" value={back} />}
      <div className="form-grid">
        {vehicles ? <label className="field"><span>{t('السيارة', 'Vehicle')} *</span><select name="vehicleId" defaultValue={vehicleId ?? ''} required><option value="" disabled>{t('اختر', 'Choose')}</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.plate}</option>)}</select></label> : <input type="hidden" name="vehicleId" value={vehicleId} />}
        {vehicles ? <label className="field"><span>{t('نوع الوثيقة', 'Document type')} *</span><select name="type" defaultValue={type ?? ''} required><option value="" disabled>{t('اختر', 'Choose')}</option>{DOC_TYPES.map((k) => <option key={k} value={k}>{lbl(DOC_TYPE, k, locale)}</option>)}</select></label> : <input type="hidden" name="type" value={type} />}
        <label className="field full"><span>{t('الملف', 'File')} *</span><input type="file" name="files" multiple required accept="application/pdf,image/jpeg,image/png" /><small className="muted">{t('PDF أو JPG أو PNG، حتى 8 ميجابايت للملف.', 'PDF, JPG or PNG, up to 8 MB each.')}</small></label>
        <DateField name="expiry" label={t('تاريخ الانتهاء', 'Expiry date')} t={t} />
        <DateField name="issue" label={t('تاريخ الإصدار', 'Issue date')} t={t} />
        <label className="field"><span>{t('رقم الوثيقة', 'Document number')}</span><input name="number" maxLength={80} dir="ltr" autoComplete="off" /></label>
        <label className="field"><span>{t('الجهة', 'Issuer')}</span><input name="issuer" maxLength={120} /></label>
        <label className="field full"><span>{t('ملاحظات', 'Notes')}</span><input name="notes" maxLength={1000} /></label>
      </div>
      <p className="tiny muted">{t('اختر التقويم كما هو مكتوب في الوثيقة. رفع الوثيقة هنا لا يجددها لدى الجهة.', 'Pick the calendar as printed on the document. Uploading here does not renew it with the issuer.')}</p>
    </ActionForm>
  );
}
