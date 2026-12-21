/** علامة مسار ورسم السيارة الجانبي (توضيحي، ليس صورة السيارة الفعلية). نفس رسم الواجهة العامة. */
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

export function CarSide({ label, className = '' }: { label: string; className?: string }) {
  const ink = 'var(--car-ink)';
  return (
    <svg viewBox="0 0 360 132" className={`car-side ${className}`} role="img" aria-label={label}>
      <ellipse cx="182" cy="120" rx="160" ry="6" fill="rgba(11,11,13,.08)" />
      <path d="M28 96c0-14 6-22 22-26l44-10c16-20 34-34 66-36h62c26 0 44 12 62 34l30 6c14 3 22 12 22 26v10c0 5-4 8-8 8H36c-5 0-8-3-8-8z" fill="var(--car-body)" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
      <path d="M108 60c14-17 30-28 54-29h22v29z" fill="var(--glass)" stroke={ink} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M196 31h26c20 0 34 10 48 29h-74z" fill="var(--glass)" stroke={ink} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M190 62v46M92 74h210" stroke={ink} strokeWidth="2" opacity=".35" />
      <path d="M40 84h30M300 76h22" stroke="#FF4A1C" strokeWidth="4" strokeLinecap="round" />
      {[92, 270].map((cx) => (
        <g key={cx}>
          <circle cx={cx} cy="106" r="22" fill={ink} />
          <circle cx={cx} cy="106" r="10" fill="var(--car-hub)" />
          <circle cx={cx} cy="106" r="3.5" fill={ink} />
        </g>
      ))}
    </svg>
  );
}
