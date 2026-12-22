'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import 'leaflet/dist/leaflet.css';

type P = { id: number; code: string; plate: string; lat: number; lng: number; status: string; tone: string; driver: string | null };
const TONE: Record<string, string> = { ok: '#1f7a4d', hot: '#FF4A1C', bad: '#b3261e', warn: '#a86b00', info: '#5b5b66' };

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
          const icon = L.divIcon({ className: 'map-pin', html: `<span style="background:${TONE[p.tone] ?? '#0B0B0D'}">${p.code}</span>`, iconSize: [44, 26], iconAnchor: [22, 13] });
          const m = L.marker([p.lat, p.lng], { icon, title: `${p.code} ${p.plate}` }).addTo(map);
          const div = document.createElement('div');
          const b = document.createElement('b'); b.textContent = `${p.code} — ${p.plate}`; div.appendChild(b);
          const s = document.createElement('div'); s.textContent = p.status; div.appendChild(s);
          const d = document.createElement('div'); d.textContent = `${t.driver}: ${p.driver ?? t.none}`; div.appendChild(d);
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
