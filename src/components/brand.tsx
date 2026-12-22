/** علامة مسار. نفس علامة الواجهة العامة. */
export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className="mark" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#FF4A1C" />
      <path d="M9 25c0-6 14-5 14-11.5S16 7 16 7" fill="none" stroke="#F2EEE3" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="16" cy="7" r="2.6" fill="#0B0B0D" />
      <circle cx="9" cy="25" r="2.2" fill="#F2EEE3" />
    </svg>
  );
}

export function Brand({ t }: { t: (a: string, e: string) => string }) {
  return (
    <span className="brand">
      <Mark />
      <span className="brand-words"><b>{t('مسار', 'MASAR')}</b><span>by VIGIL</span></span>
    </span>
  );
}
