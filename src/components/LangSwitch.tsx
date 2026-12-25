import { setLangAction } from '@/app/actions/auth';
import { BackField } from './BackField';
import { Languages } from 'lucide-react';

export function LangSwitch({ locale, back, className = 'btn small' }: { locale: 'ar' | 'en'; back: string; className?: string }) {
  return (
    <form action={setLangAction}>
      <input type="hidden" name="lang" value={locale === 'ar' ? 'en' : 'ar'} />
      <BackField initial={back} />
      <button className={className} type="submit" lang={locale === 'ar' ? 'en' : 'ar'}>
        <Languages size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{locale === 'ar' ? 'English' : 'العربية'}</span>
      </button>
    </form>
  );
}
