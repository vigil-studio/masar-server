import { setLangAction } from '@/app/actions/auth';

export function LangSwitch({ locale, back, className = 'btn small' }: { locale: 'ar' | 'en'; back: string; className?: string }) {
  return (
    <form action={setLangAction}>
      <input type="hidden" name="lang" value={locale === 'ar' ? 'en' : 'ar'} />
      <input type="hidden" name="back" value={back} />
      <button className={className} type="submit" lang={locale === 'ar' ? 'en' : 'ar'}>
        {locale === 'ar' ? 'English' : 'العربية'}
      </button>
    </form>
  );
}
