const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
/** ترتيب السيارات برقمها كما يقرؤه الإنسان (2 قبل 10، وA2 قبل A10). الترتيب نفسه في كل قائمة وتقرير. */
export const byCode = (a: { code: string }, b: { code: string }) => natural.compare(a.code, b.code) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
