/* Wuld — map-first live public transport for Luxembourg.
   Talks directly to the HAFAS "mgate" endpoint that the mobiliteit.lu web app uses (cdt.hafas.de/gate, CORS-enabled).
   Unofficial: it may change or stop working at any time. Keep polling gentle.
   Everything personal (saved places, location history) stays in this browser's localStorage. */
'use strict';
/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const load = (k, d) => { try { const v = localStorage.getItem('wuld.' + k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('wuld.' + k, JSON.stringify(v)); } catch {} };
const pad = n => String(n).padStart(2, '0');
const hhmm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const uid = () => Math.random().toString(36).slice(2, 9);
function dist(a, b) {
  const R = 6371e3, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const walkMin = m => Math.max(1, Math.ceil(m * 1.3 / 80));
const minsTo = d => Math.round((d - Date.now()) / 60000);
let busyN = 0;
function setBusy(d) { busyN = Math.max(0, busyN + d); const el = document.getElementById('busy'); if (el) el.hidden = busyN === 0; }
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }
