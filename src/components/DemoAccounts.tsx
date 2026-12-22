'use client';
import { useState } from 'react';

/** اختيار حساب العرض بدل كتابة رقم الجوال. الاختيار يبقى بعد كلمة مرور خاطئة. */
export function DemoAccounts({ label, items }: { label: string; items: { phone: string; name: string; sub: string }[] }) {
  const [phone, setPhone] = useState(items[0].phone);
  return (
    <fieldset className="demo-acc">
      <legend>{label}</legend>
      <input type="hidden" name="phone" value={phone} />
      <div className="roles">
        {items.map((i) => (
          <label key={i.phone} className="role" data-on={phone === i.phone || undefined}>
            <input type="radio" value={i.phone} checked={phone === i.phone} onChange={() => setPhone(i.phone)} />
            <span className="role-txt"><b>{i.name}</b><small>{i.sub}</small></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
