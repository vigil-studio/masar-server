export type SP = Record<string, string | string[] | undefined>;
export const one = (sp: SP, k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');

/** ترقيم الصفحات على الخادم. الصفحة خارج المدى تُعاد لأقرب صفحة صحيحة. */
export function paging(sp: SP, total: number, size: number, key = 'page') {
  const pages = Math.max(1, Math.ceil(total / size));
  const n = Number(one(sp, key));
  const page = Math.min(pages, Math.max(1, Number.isInteger(n) ? n : 1));
  return { page, pages, total, size, skip: (page - 1) * size, take: size };
}
export type Paging = ReturnType<typeof paging>;
/** يبني رابطًا يحافظ على المرشحات الحالية */
export function withParams(path: string, sp: SP, set: Record<string, string | number | null | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === 'string' && v && !(k in set)) q.set(k, v);
  for (const [k, v] of Object.entries(set)) if (v != null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
