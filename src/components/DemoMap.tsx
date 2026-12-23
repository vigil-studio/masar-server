'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import 'leaflet/dist/leaflet.css';

type P = { id: number; code: string; plate: string; lat: number; lng: number; status: string; tone: string; driver: string | null; note?: string | null; stale?: boolean };
const TONE: Record<string, string> = { working: '#067647', available: '#35608F', stopped: '#B42318', reserved: '#A24A07' };
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function DemoMap({ points, t, carHref }: { points: P[]; t: Record<string, string>; carHref?: string }) {
  const router = useRouter();
  const el = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'fail'>('loading');
  useEffect(() => {
    let map: import('leaflet').Map | null = null;
    let cancelled = false;
    (async () => {
      try {
        const L = (await import('leaflet')).default;
        if (cancelled || !el.current) return;
        map = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([24.7136, 46.6753], 11);
        let tileErrors = 0, tileOk = 0;
        const layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' });
        layer.on('tileerror', () => { tileErrors++; if (tileErrors >= 4 && tileOk === 0) setState('fail'); });
        layer.on('tileload', () => { tileOk++; setState('ok'); });
        layer.addTo(map);
        for (const p of points) {
          const icon = L.divIcon({ className: 'map-pin', html: `<span${p.stale ? ' style="opacity:.6"' : ''}><i style="background:${TONE[p.tone] ?? '#98A2B3'}"></i>${esc(p.code)}</span>`, iconSize: [60, 34], iconAnchor: [30, 17] });
          const m = L.marker([p.lat, p.lng], { icon, title: `${p.code} ${p.plate}` }).addTo(map);
          const div = document.createElement('div');
          const b = document.createElement('b'); b.textContent = `${p.code} — ${p.plate}`; div.appendChild(b);
          const s = document.createElement('div'); s.textContent = p.status; div.appendChild(s);
          const d = document.createElement('div'); d.textContent = `${t.driver}: ${p.driver ?? t.none}`; div.appendChild(d);
          if (p.note) { const x = document.createElement('div'); x.textContent = p.note; div.appendChild(x); }
          const n = document.createElement('div'); n.textContent = t.label; n.style.color = '#c2330e'; n.style.fontSize = '12px'; div.appendChild(n);
          if (carHref) m.on('click', () => router.push(carHref + p.id, { scroll: false }));
          else m.bindPopup(div);
        }
        setTimeout(() => { if (!cancelled && tileOk === 0) setState((s) => (s === 'loading' ? 'fail' : s)); }, 8000);
      } catch {
        setState('fail');
      }
    })();
    return () => { cancelled = true; map?.remove(); };
  }, [points, t, carHref, router]);
  return (
    <div className="map-wrap">
      <div ref={el} className="map" role="region" aria-label={t.label} />
      <div className="map-tag" aria-hidden="true">{t.label}</div>
      {state === 'loading' && <div className="map-over">{t.loading}</div>}
      {state === 'fail' && <div className="map-over" role="alert">{t.fail}</div>}
    </div>
  );
}
