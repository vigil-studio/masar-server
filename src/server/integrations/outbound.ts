import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { Agent, request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { ProviderError } from './types';

/**
 * اتصال الخادم بالمزوّدين: العنوان يكتبه المالك، فلا يكفي فحص شكله. الاسم قد يشير في DNS إلى شبكة الخادم الداخلية.
 * الفحص يتم داخل lookup الاتصال نفسه، فالعنوان المفحوص هو المتصل به، ولا يفيد تغيير DNS بعد الفحص.
 */
const private4 = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) private4.addSubnet(net, bits);
/** IPv6 العام هو 2000::/3 فقط. هذا يستبعد ‎::1 وfc00::/7 وfe80::/10 و‎::ffff:x وNAT64، ونستثني منه الأنفاق والتوثيق. */
const global6 = new BlockList(); global6.addSubnet('2000::', 3, 'ipv6');
const special6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) special6.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !private4.check(ip);
  return v === 6 && !ip.includes('%') && global6.check(ip, 'ipv6') && !special6.check(ip, 'ipv6');
}

type Resolve = (host: string, cb: (e: Error | null, a: LookupAddress[]) => void) => void;
const system: Resolve = (host, cb) => dnsLookup(host, { all: true }, cb);

/** fetch مبسّط للمزوّدين: عناوين عامة ومنفذ 443 فقط (anyPort للاختبار)، ولا يتبع التحويلات (تعود كما هي ويرفضها المستدعي). */
export function outboundFetch(resolve: Resolve = system, anyPort = false): typeof fetch {
  const guarded: LookupFunction = (host, o, cb) => resolve(host, (e, list) => {
    if (e) return cb(e, '', 0);
    // عنوان داخلي واحد يكفي للرفض: خلطه بعنوان عام علامة تلاعب
    if (!list.length || !list.every((a) => isPublicAddress(a.address))) return cb(new ProviderError('NOT_CONNECTED'), '', 0);
    if (o.all) cb(null, list); else cb(null, list[0].address, list[0].family);
  });
  const agent = new Agent({ keepAlive: false, lookup: guarded });
  return (async (input: string | URL, init: RequestInit = {}) => {
    const u = new URL(input), host = u.hostname.replace(/^\[|\]$/g, '');
    if (u.protocol !== 'https:' || (u.port && !anyPort) || (isIP(host) && !isPublicAddress(host))) throw new ProviderError('NOT_CONNECTED'); // رقم IP لا يمر على lookup
    return new Promise<Response>((ok, fail) => {
      const req = request(u, { agent, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, signal: init.signal ?? undefined }, (res) => {
        const status = res.statusCode ?? 502, headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        const empty = [204, 205, 304].includes(status); if (empty) res.resume();
        try { ok(new Response(empty ? null : (Readable.toWeb(res) as unknown as BodyInit), { status, headers })); } catch (e) { res.destroy(); fail(e); }
      });
      req.on('error', fail); req.end(init.body as string | undefined);
    });
  }) as typeof fetch;
}
export const providerFetch = outboundFetch();
