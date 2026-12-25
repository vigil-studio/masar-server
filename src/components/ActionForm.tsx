'use client';
import { createContext, Fragment, useActionState, useContext, useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import type { ActionState } from '@/app/actions/_run';
import { MAX_FILE, MAX_FILES, MAX_TOTAL } from '@/lib/limits';

type Props = {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  submit?: string;
  pending?: string;
  className?: string;
  /** لا يُعاد بناء الحقول بعد النجاح: لقائمة اختيار يجب أن يبقى ما استبعده المستخدم مستبعدًا */
  keepOnSuccess?: boolean;
  submitClass?: string;
  confirm?: string;
  hideSubmit?: boolean;
  /** عنوان لعرض كلمة مرور مؤقتة مرة واحدة (data.temp) */
  tempLabel?: string;
};

/** النموذج يرسل الآن؟ يقرؤها زر الإرسال أينما كان داخل النموذج */
const Pending = createContext(false);

export function SubmitButton({ label, pending, className = 'btn primary' }: { label: string; pending?: string; className?: string }) {
  const { pending: native } = useFormStatus();
  const p = useContext(Pending) || native;
  return (
    <button type="submit" className={className} disabled={p} aria-busy={p}>
      <span className={p ? 'swap' : undefined} key={p ? 'p' : 'l'}>{p ? pending ?? '…' : label}</span>
    </button>
  );
}

const ar = () => document.documentElement.lang !== 'en';
const mb = (n: number) => Math.round(n / 1024 / 1024);

/** صورة الجوال 4–6 ميجابايت؛ نصغّرها في المتصفح قبل الرفع حتى لا يفشل الإرسال على الشبكة الضعيفة ولا يتجاوز حد الطلب */
async function shrink(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 900_000 || typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // JPEG بلا شفافية: بلا خلفية يصير الشفاف أسود ويختفي الحبر
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file; // صيغة لا يفتحها المتصفح: يُرفع الأصل ويفحصه الخادم
  }
}

/** يصغّر الصور ويفحص العدد والحجم قبل الإرسال. يرجع رسالة خطأ، أو null إذا كان كل شيء ضمن الحد. */
async function prepareFiles(data: FormData): Promise<string | null> {
  let total = 0;
  for (const name of new Set(data.keys())) {
    const all = data.getAll(name);
    if (!all.some((v) => v instanceof File && v.size > 0)) continue;
    const files = all.filter((v): v is File => v instanceof File && v.size > 0);
    if (files.length > MAX_FILES) return ar() ? `الحد ${MAX_FILES} ملفات في المرة الواحدة.` : `Up to ${MAX_FILES} files at a time.`;
    data.delete(name);
    for (const f of files) {
      const s = await shrink(f);
      if (s.size > MAX_FILE) return ar() ? `الملف «${f.name}» أكبر من ${mb(MAX_FILE)} ميجابايت.` : `"${f.name}" is larger than ${mb(MAX_FILE)} MB.`;
      total += s.size;
      data.append(name, s, s.name);
    }
  }
  if (total > MAX_TOTAL) return ar() ? `مجموع الملفات أكبر من ${mb(MAX_TOTAL)} ميجابايت. ارفعها على مرتين.` : `The files total more than ${mb(MAX_TOTAL)} MB. Upload them in two goes.`;
  return null;
}

export function ActionForm({ action, children, submit, pending, className, submitClass, confirm, hideSubmit, tempLabel, keepOnSuccess }: Props) {
  const [state, formAction, sending] = useActionState(action, null);
  const [, startTransition] = useTransition();
  const [working, setWorking] = useState(false); // تجهيز الملفات قبل الإرسال
  const [local, setLocal] = useState<string | null>(null);
  const lock = useRef(false);
  const busy = sending || working;

  useEffect(() => { if (!sending) lock.current = false; }, [sending, state]);
  // بعد النجاح فقط تُبنى الحقول من جديد فتأخذ القيم المحفوظة. عند الخطأ يبقى ما كتبه المستخدم وصوره كما هي ليصحّح ويعيد الإرسال.
  // form.reset() لا يكفي: يعيد كل قائمة اختيار إلى خيارها عند أول عرض، فيكتب الحفظ التالي القيمة القديمة فوق الجديدة.
  // المفتاح يتغير عند النجاح، ومرة ثانية إن وصل محتوى الصفحة المحدّث بعده ولم يبدأ المستخدم الكتابة من جديد.
  const touched = useRef(false);
  const touch = () => { touched.current = true; };
  const [fresh, setFresh] = useState<{ at: unknown; children: ReactNode; n: number }>({ at: null, children, n: 0 });
  if (!keepOnSuccess && state?.ok && fresh.at !== state) setFresh({ at: state, children, n: fresh.n + 1 });
  else if (fresh.at && fresh.at === state && fresh.children !== children && !touched.current) setFresh({ at: fresh.at, children, n: fresh.n + 1 });

  // بلا JavaScript يُرسل النموذج عبر action مباشرة. معه نرسل نحن: حتى لا يمسح React الحقول عند الخطأ، ولا يُرسل النموذج مرتين.
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (lock.current) return;
    if (confirm && !window.confirm(confirm)) return;
    lock.current = true; touched.current = false;
    setLocal(null);
    const form = e.currentTarget, by = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(form);
    if (by?.name) data.append(by.name, by.value);
    setWorking(true);
    const problem = await prepareFiles(data).catch(() => null);
    setWorking(false);
    if (problem) { lock.current = false; setLocal(problem); return; }
    startTransition(() => formAction(data));
  }

  const error = local ?? (state && !state.ok ? state.error : null);
  return (
    <form action={formAction} className={className} onSubmit={onSubmit} onInputCapture={touch} onClickCapture={touch} aria-busy={busy}>
      <Pending.Provider value={busy}>
        <Fragment key={fresh.n}>{children}</Fragment>
        {error && <div role="alert" className="notice bad mt-s" key={local ? 'local' : state?.at}>{error}</div>}
        {state?.ok && tempLabel && typeof state.data?.temp === 'string' && (
          <div className="notice warn mt-s" data-testid="temp-password">
            <div className="small">{tempLabel}</div>
            <code className="ltr" style={{ fontSize: 18, fontWeight: 700, userSelect: 'all' }}>{state.data.temp}</code>
          </div>
        )}
        {!hideSubmit && submit && (
          <div className="row mt-s">
            <SubmitButton label={submit} pending={pending} className={submitClass} />
          </div>
        )}
      </Pending.Provider>
    </form>
  );
}
