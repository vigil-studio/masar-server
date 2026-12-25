export class ReadTimeout extends Error {}

/**
 * يقرأ الجسم بحد أقصى ويتوقف فور تجاوزه، بلا اعتماد على Content-Length. يرجع null عند التجاوز.
 * idleMs: أطول صمت مقبول بين جزأين. شبكة بطيئة ترسل باستمرار تكمل، واتصال ساكن يُقطع حتى لا يحجز مكان غيره.
 * totalMs: أطول مدة للجسم كله، فلا يبقى المكان محجوزًا بإرسال حرف كل بضع ثوانٍ.
 */
export async function boundedBytes(body: ReadableStream<Uint8Array> | null, max: number, idleMs = 30_000, totalMs = 5 * 60_000): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array(0);
  const r = body.getReader(), parts: Uint8Array[] = [];
  const until = Date.now() + totalMs;
  let n = 0;
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    const idle = new Promise<never>((_, no) => { timer = setTimeout(() => no(new ReadTimeout()), Math.max(0, Math.min(idleMs, until - Date.now()))); });
    let next;
    try { next = await Promise.race([r.read(), idle]); } catch (e) { r.cancel().catch(() => {}); throw e; } finally { clearTimeout(timer); }
    const { done, value } = next;
    if (done) break;
    n += value.byteLength;
    if (n > max) { await r.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}
