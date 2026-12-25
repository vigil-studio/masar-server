/**
 * Next يفتح المنفذ قبل أن يكتمل الإقلاع، وما يصل في تلك الثواني يُركن ثم يُنفَّذ بلا المرور على src/lib/body-guard.ts.
 * يُحمَّل هذا الملف قبل Next (node --import) ويرد 503 على أي إرسال كبير حتى يكتمل الإقلاع، ثم يسلّم القرار للحارس الكامل.
 */
import http from 'node:http';

const proto = http.Server.prototype;
if (!proto.masarGuard) {
  proto.masarGuard = true;
  const emit = proto.emit;
  proto.emit = function (ev, ...a) {
    if (ev !== 'request') return emit.call(this, ev, ...a);
    const next = () => emit.call(this, ev, ...a), full = globalThis.__masarGuard, [req, res] = a;
    if (full) return full(req, res, next);
    if (req.method === 'GET' || req.method === 'HEAD' || (!req.headers['transfer-encoding'] && Number(req.headers['content-length'] ?? 0) <= 65536 && req.rawHeaders.length < 400)) return next();
    res.writeHead(503, { connection: 'close', 'retry-after': '5' }).end();
    return true;
  };
}
