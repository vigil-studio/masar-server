'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import 'leaflet/dist/leaflet.css';

type P = { id: number; code: string; plate: string; lat: number; lng: number; status: string; tone: string; driver: string | null; note?: string | null; stale?: boolean };
type Leaflet = typeof import('leaflet');
const TONE: Record<string, string> = { working: '#067647', available: '#35608F', stopped: '#B42318', reserved: '#A24A07' };
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** العرض الافتراضي قبل وصول أي نقطة: الرياض */
const HOME: [number, number] = [24.7136, 46.6753];

/**
 * الخريطة تُنشأ مرة واحدة عند ظهور المكوّن وتبقى: الصفحة تعيد التصيير مع كل نقرة على سيارة وكل تحديث،
 * وتمرّر كائنات جديدة في كل مرة، فلا يصح أن يُهدم بسببها تكبير المستخدم وموضعه ولا أن تُطلب البلاطات من جديد.
 * العلامات في طبقة مستقلة تتحدّث عند تغيّر بيانات النقاط فعلًا (مقارنة بالقيمة)، ولا تغيّر العرض.
 * العرض يُضبط على النقاط مرة واحدة فقط عند أول ظهور لها، فالمواقع خارج الرياض لا تبدأ خارج الشاشة.
 */
export function DemoMap({ points, t, carHref }: { points: P[]; t: Record<string, string>; carHref?: string }) {
  const router = useRouter();
  const el = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'fail'>('loading');
  const [ready, setReady] = useState(0);
  const inst = useRef<{ L: Leaflet; map: import('leaflet').Map; pins: import('leaflet').LayerGroup } | null>(null);
  const fitted = useRef(false);
  // آخر قيم الخصائص تُقرأ من مرجع، فتغيّر هويتها لا يعيد إنشاء شيء
  const live = useRef({ points, t, carHref, router });
  useEffect(() => { live.current = { points, t, carHref, router }; });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const L = (await import('leaflet')).default;
        if (cancelled || !el.current) return;
        const map = L.map(el.current, { zoomControl: true, attributionControl: true }).setView(HOME, 11);
        let tileErrors = 0, tileOk = 0;
        const layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' });
        layer.on('tileerror', () => { tileErrors++; if (tileErrors >= 4 && tileOk === 0) setState('fail'); });
        layer.on('tileload', () => { tileOk++; setState('ok'); });
        layer.addTo(map);
        inst.current = { L, map, pins: L.layerGroup().addTo(map) };
        setReady((n) => n + 1);
        timer = setTimeout(() => { if (!cancelled && tileOk === 0) setState((s) => (s === 'loading' ? 'fail' : s)); }, 8000);
      } catch {
        if (!cancelled) setState('fail');
      }
    })();
    return () => { cancelled = true; if (timer) clearTimeout(timer); inst.current?.map.remove(); inst.current = null; fitted.current = false; };
  }, []);

  // مفتاح بالقيمة: يتغيّر فقط إذا تغيّر ما يُرسم فعلًا (موقع، حالة، نص)، لا مع كل تصيير من الخادم
  const drawn = JSON.stringify([points.map((p) => [p.id, p.code, p.plate, p.lat, p.lng, p.status, p.tone, p.driver, p.note ?? null, !!p.stale]), t.driver, t.none, t.label, !!carHref]);
  useEffect(() => {
    const m = inst.current;
    if (!m) return;
    const { L, map, pins } = m, { points: list, t: tx } = live.current;
    pins.clearLayers();
    const at: [number, number][] = [];
    for (const p of list) {
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
      at.push([p.lat, p.lng]);
      const icon = L.divIcon({ className: 'map-pin', html: `<span${p.stale ? ' style="opacity:.6"' : ''}><i style="background:${TONE[p.tone] ?? '#98A2B3'}"></i>${esc(p.code)}</span>`, iconSize: [60, 34], iconAnchor: [30, 17] });
      const mk = L.marker([p.lat, p.lng], { icon, title: `${p.code} ${p.plate}` }).addTo(pins);
      if (live.current.carHref) { mk.on('click', () => { const c = live.current; if (c.carHref) c.router.push(c.carHref + p.id, { scroll: false }); }); continue; }
      const div = document.createElement('div');
      const b = document.createElement('b'); b.textContent = `${p.code} — ${p.plate}`; div.appendChild(b);
      const s = document.createElement('div'); s.textContent = p.status; div.appendChild(s);
      const d = document.createElement('div'); d.textContent = `${tx.driver}: ${p.driver ?? tx.none}`; div.appendChild(d);
      if (p.note) { const x = document.createElement('div'); x.textContent = p.note; div.appendChild(x); }
      const n = document.createElement('div'); n.textContent = tx.label; n.style.color = '#c2330e'; n.style.fontSize = '12px'; div.appendChild(n);
      mk.bindPopup(div);
    }
    // مرة واحدة فقط: تحديث المواقع لاحقًا (كل 10 دقائق في العرض) لا يحرّك ما اختاره المستخدم
    if (!fitted.current && at.length) { fitted.current = true; map.fitBounds(L.latLngBounds(at), { padding: [36, 36], maxZoom: 13, animate: false }); }
  }, [drawn, ready]);

  return (
    <div className="map-wrap">
      <div ref={el} className="map" role="region" aria-label={t.label} />
      <div className="map-tag" aria-hidden="true">{t.label}</div>
      {state === 'loading' && <div className="map-over">{t.loading}</div>}
      {state === 'fail' && <div className="map-over" role="alert">{t.fail}</div>}
    </div>
  );
}
