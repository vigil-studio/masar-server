'use client';
import type { ComponentProps } from 'react';

/** قائمة تصفية تطبَّق فور الاختيار. بلا JavaScript يبقى زر التطبيق (noscript). */
export function AutoSelect(p: ComponentProps<'select'>) {
  return <select {...p} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}
