'use client';
import Link, { useLinkStatus } from 'next/link';
import type { ComponentProps } from 'react';

function Hint() {
  const { pending } = useLinkStatus();
  return <i className="lk-hint" data-on={pending || undefined} aria-hidden="true" />;
}

/** رابط تبويب أو اختيار: يعلّم نفسه «جارٍ الفتح» حتى يصل المحتوى، والشكل كله في CSS. */
export function PLink({ children, ...p }: ComponentProps<typeof Link>) {
  return <Link {...p}>{children}<Hint /></Link>;
}
