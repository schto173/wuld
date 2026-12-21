/* Wuld — map-first live public transport for Luxembourg.
   Talks directly to the HAFAS "mgate" endpoint that the mobiliteit.lu web app uses (cdt.hafas.de/gate, CORS-enabled).
   Unofficial: it may change or stop working at any time. Keep polling gentle.
   Everything personal (saved places, location history) stays in this browser's localStorage. */
{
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

/* ---------- HAFAS mgate client ---------- */
const HCI = {
  url: 'https://cdt.hafas.de/gate',
  base: { lang: 'en', client: { type: 'WEB', id: 'MMILUX', name: 'webapp' }, ver: '1.43', auth: { type: 'AID', aid: 'SkC81GuwuzL4e0' } },
};
async function hci(meth, req, poly = true) {
  const svc = { meth, req }; if (poly) svc.cfg = { polyEnc: 'GPA' };
  const r = await fetch(HCI.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...HCI.base, svcReqL: [svc] }) });
  const j = await r.json().catch(() => null);
  if (!j) throw new Error('HTTP ' + r.status);
  if (j.err && j.err !== 'OK') throw new Error(j.errTxt || j.err);
  const s = j.svcResL?.[0];
  if (!s || s.err !== 'OK') throw Object.assign(new Error(s?.errTxt || s?.err || 'no data'), { code: s?.err });
  return s.res;
}
const crd = c => ({ lat: c.y / 1e6, lon: c.x / 1e6 });
const toCrd = p => ({ x: Math.round(p.lon * 1e6), y: Math.round(p.lat * 1e6) });
const ymd = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const hms = d => pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
function hTime(date, t) { // date "YYYYMMDD", t "HHMMSS" or "DDHHMMSS" (day offset)
  if (!date || !t) return null;
  let off = 0; if (t.length > 6) { off = +t.slice(0, t.length - 6); t = t.slice(-6); }
  return new Date(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + off, +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6));
}
function cleanGeo(ll) { // drop near-duplicate points and back-and-forth spikes (they draw as loops when offset)
  const P = ([a, b]) => ({ lat: a, lon: b });
  let out = [];
  for (const p of ll) if (!out.length || dist(P(out[out.length - 1]), P(p)) > 6) out.push(p);
  for (let pass = 0; pass < 3; pass++) {
    const res = [out[0]];
    for (let k = 1; k < out.length - 1; k++) {
      const a = res[res.length - 1], b = out[k], c = out[k + 1];
      const v1 = [b[0] - a[0], (b[1] - a[1]) * .65], v2 = [c[0] - b[0], (c[1] - b[1]) * .65];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
      if (cos < -.5 && dist(P(a), P(b)) < 80) continue; // sharp reversal over a short stub: skip it
      res.push(b);
    }
    if (out.length > 1) res.push(out[out.length - 1]);
    out = res;
  }
  return out;
}
function decodePoly(str) { // Google polyline algorithm, precision 1e5, lat first
  const out = []; let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let shift = 0, res = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
      const v = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += v; else lon += v;
    }
    out.push([lat / 1e5, lon / 1e5]);
  }
  return out;
}
const rgb = c => c && 'r' in c ? `rgb(${c.r},${c.g},${c.b})` : null;
const PALETTE = ['#00897b', '#3949ab', '#d81b60', '#6d4c41', '#00838f', '#7b1fa2', '#c62828', '#2e7d32', '#ef6c00', '#455a64'];
function product(common, prodX) {
  const p = common.prodL?.[prodX] || {}, ctx = p.prodCtx || {};
  const cls = p.cls || 0;
  const kind = cls && cls <= 16 ? 'train' : cls === 256 ? 'tram' : 'bus';
  let line = String(ctx.line || p.nameS || p.name || '?').trim();
  if (line.length > 6) line = line.slice(0, 6);
  const ico = common.icoL?.[p.icoX] || {};
  let h = 0; for (const c of line) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { line, kind, color: rgb(ico.bg) || (kind === 'train' ? '#b5121b' : PALETTE[h % PALETTE.length]), fg: rgb(ico.fg) || '#fff', name: String(p.name || '').trim() };
}
function parseLoc(l) { return { id: String(l.extId || l.lid), lid: l.lid, name: String(l.name || '').trim(), ...crd(l.crd), dist: l.dist, isStop: l.type === 'S', pCls: l.pCls || 0, lines: (l.pRefL || []).length }; }

const API = {
  async nearby(p, maxDist = 800, maxLoc = 10) {
    const r = await hci('LocGeoPos', { ring: { cCrd: toCrd(p), maxDist, minDist: 0 }, getPOIs: false, getStops: true, maxLoc });
    return (r.locL || []).map(parseLoc).map(s => { S.stopCache.set(s.id, s); return s; });
  },
  async board(stop, dur = 120, max = 30) {
    const now = new Date();
    const r = await hci('StationBoard', { type: 'DEP', date: ymd(now), time: hms(now), stbLoc: { type: 'S', lid: stop.lid || `A=1@L=${stop.id}@` }, dur, maxJny: max }, false);
    return (r.jnyL || []).map(j => {
      const st = j.stbStop || {};
      const sched = hTime(j.date, st.dTimeS), rt = hTime(j.date, st.dTimeR);
      return {
        jid: j.jid, ...product(r.common, j.prodX ?? st.dProdX), direction: String(j.dirTxt || '').trim(), stop,
        sched, rt, when: rt || sched, delay: rt && sched ? Math.round((rt - sched) / 60000) : null,
        cancelled: !!(st.dCncl || j.isCncl), pos: j.pos ? crd(j.pos) : null, platform: st.dPltfR?.txt || st.dPltfS?.txt || '',
      };
    }).filter(d => d.when);
  },
  async trip(jid) {
    const r = await hci('JourneyDetails', { jid, getPolyline: true });
    const j = r.journey, c = r.common;
    const stops = (j.stopL || []).map(s => {
      const l = c.locL[s.locX] || {};
      return { ...parseLoc(l), arr: hTime(j.date, s.aTimeR || s.aTimeS), dep: hTime(j.date, s.dTimeR || s.dTimeS), late: s.aTimeR && s.aTimeS ? (hTime(j.date, s.aTimeR) - hTime(j.date, s.aTimeS)) / 60000 : s.dTimeR && s.dTimeS ? (hTime(j.date, s.dTimeR) - hTime(j.date, s.dTimeS)) / 60000 : null };
    });
    const geo = cleanGeo((j.polyG?.polyXL || []).flatMap(i => decodePoly(c.polyL[i].crdEncYX)));
    return { jid, ...product(c, j.prodX ?? j.prodL?.[0]?.prodX), direction: String(j.dirTxt || '').trim(), stops, geo, pos: j.pos ? crd(j.pos) : null };
  },
  async radar(b, max = 200) {
    const now = new Date();
    const r = await hci('JourneyGeoPos', { maxJny: max, onlyRT: false, date: ymd(now), time: hms(now), rect: { llCrd: toCrd({ lat: b.getSouth(), lon: b.getWest() }), urCrd: toCrd({ lat: b.getNorth(), lon: b.getEast() }) }, perSize: 30000, perStep: 10000, ageOfReport: true, trainPosMode: 'CALC' }, false);
    return (r.jnyL || []).filter(j => j.pos).map(j => ({ jid: j.jid, ...product(r.common, j.prodX), direction: String(j.dirTxt || '').trim(), pos: crd(j.pos) }));
  },
  async search(q) {
    const r = await hci('LocMatch', { input: { loc: { type: 'ALL', name: q + '?' }, maxLoc: 8, field: 'S' } });
    return (r.match?.locL || []).map(parseLoc);
  },
  async route(from, to, n = 4, opt = {}) {
    const when = opt.when || new Date(), frwd = !opt.arrive;
    const loc = p => p.lid ? { type: 'S', lid: p.lid } : { type: 'C', crd: toCrd(p), name: p.name || 'Location' };
    const r = await hci('TripSearch', { getPasslist: false, maxChg: -1, minChgTime: 0, depLocL: [loc(from)], arrLocL: [loc(to)], getPolyline: true, outDate: ymd(when), outTime: hms(when), numF: n, outFrwd: frwd, getPT: true, getIV: false, ushrp: true });
    const c = r.common;
    return (r.outConL || []).map(con => {
      const legs = (con.secL || []).map(s => {
        const a = c.locL[s.dep.locX] || {}, b = c.locL[s.arr.locX] || {};
        const dep = hTime(con.date, s.dep.dTimeR || s.dep.dTimeS), arr = hTime(con.date, s.arr.aTimeR || s.arr.aTimeS);
        const depS = hTime(con.date, s.dep.dTimeS);
        const leg = { type: s.type, from: parseLoc(a), to: parseLoc(b), dep, arr, delay: dep && depS ? Math.round((dep - depS) / 60000) : null };
        if (s.type === 'JNY' && s.jny) {
          Object.assign(leg, product(c, s.jny.prodX ?? s.jny.prodL?.[0]?.prodX), { jid: s.jny.jid, direction: String(s.jny.dirTxt || '').trim(), platform: s.dep.dPltfR?.txt || s.dep.dPltfS?.txt || '' });
          leg.line_ = (s.jny.polyG?.polyXL || []).flatMap(i => decodePoly(c.polyL[i].crdEncYX));
        } else {
          leg.walk = s.gis?.dist || (leg.from.lat ? Math.round(dist(leg.from, leg.to)) : 0);
          if (s.gis?.polyG?.polyXL?.length) leg.line_ = s.gis.polyG.polyXL.flatMap(i => decodePoly(c.polyL[i].crdEncYX));
        }
        return leg;
      }).filter(l => l.dep && l.arr);
      const pt = legs.filter(l => l.type === 'JNY');
      return { legs, dep: legs[0]?.dep, arr: legs[legs.length - 1]?.arr, chg: con.chg ?? Math.max(0, pt.length - 1), firstJid: pt[0]?.jid, firstPT: pt[0] };
    }).filter(c => c.dep && c.arr && c.legs.some(l => l.type === 'JNY'));
  },
};

/* ---------- state ---------- */
const LUX = { lat: 49.6116, lon: 6.1319 };
const S = {
  me: null, follow: true, nearAt: null, nearStops: [], deps: [], depsAt: 0, err: null,
  view: { type: 'near' }, stopCache: new Map(),
  guess: null, guessRoutes: null, // smart routing to the place you're probably heading to
  places: load('places', []), log: load('log', []), dismissed: load('dismissed', []),
  favs: load('favs', []), hist: load('hist', []),
  settings: Object.assign({ learn: true, live: true }, load('settings', {})),
};

/* ---------- learning ---------- */
const cell = p => Math.round(p.lat * 500) + ':' + Math.round(p.lon * 330);
function logPosition(p) {
  if (!S.settings.learn) return;
  const last = S.log[S.log.length - 1];
  if (last && Date.now() - last.t < 10 * 60000 && dist(last, p) < 300) return;
  S.log.push({ lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5), t: Date.now() });
  if (S.log.length > 3000) S.log.splice(0, S.log.length - 3000);
  save('log', S.log);
}
function frequentCells() {
  const m = new Map();
  for (const e of S.log) {
    const k = cell(e); let c = m.get(k);
    if (!c) m.set(k, c = { k, days: new Set(), n: 0, lat: 0, lon: 0, night: 0, work: 0 });
    const d = new Date(e.t); c.days.add(d.toDateString()); c.n++; c.lat += e.lat; c.lon += e.lon;
    const h = d.getHours(), wd = d.getDay() % 6 !== 0;
    if (h >= 21 || h < 7) c.night++; else if (wd && h >= 8 && h < 18) c.work++;
  }
  return [...m.values()].map(c => ({ ...c, lat: c.lat / c.n, lon: c.lon / c.n, dayCount: c.days.size }))
    .filter(c => c.dayCount >= 3 && !S.dismissed.includes(c.k) && !S.places.some(p => dist(p, c) < 300))
    .sort((a, b) => b.dayCount - a.dayCount);
}
function suggestName(c) {
  const used = new Set(S.places.map(p => p.name.toLowerCase()));
  if (c.night / c.n > .45 && !used.has('home')) return 'Home';
  if (c.work / c.n > .45 && !used.has('work')) return 'Work';
  return '';
}
function guessPlace() {
  if (!S.places.length) return null;
  const now = new Date(), wd = now.getDay() % 6 !== 0, nowMin = now.getHours() * 60 + now.getMinutes();
  let best = null;
  for (const p of S.places) {
    if (S.me && dist(S.me, p) < 400) continue;
    const days = new Set();
    for (const e of S.log) {
      const d = new Date(e.t); if ((d.getDay() % 6 !== 0) !== wd) continue;
      const diff = d.getHours() * 60 + d.getMinutes() - nowMin;
      if (diff >= 10 && diff <= 150 && dist(e, p) < 300) days.add(d.toDateString());
    }
    if (days.size >= 2 && (!best || days.size > best.n)) best = { p, n: days.size };
  }
  return best?.p || null;
}

/* ---------- map ---------- */
const dark = matchMedia('(prefers-color-scheme: dark)');
const map = L.map('map', { zoomControl: false, tapHold: true }).setView([LUX.lat, LUX.lon], 14);
let tiles;
function setTiles() {
  if (tiles) map.removeLayer(tiles);
  tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, className: isDark() ? 'darktiles' : '',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · data mobiliteit.lu (unofficial)',
  }).addTo(map);
}
function isDark() { const t = S.settings.theme; return t === 'dark' || (t !== 'light' && dark.matches); }
function applyTheme() {
  const t = S.settings.theme, root = document.documentElement;
  if (t === 'light' || t === 'dark') root.dataset.theme = t; else delete root.dataset.theme;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', isDark() ? '#121816' : '#00463c');
  setTiles();
}
applyTheme(); dark.addEventListener?.('change', applyTheme);
map.attributionControl.setPrefix(false);
map.createPane('vehicles').style.zIndex = 640;

const stopLayer = L.layerGroup().addTo(map);
const placeLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const vehLayer = L.layerGroup().addTo(map);
let meMarker = null;

const icon = (cls, html = '', size = 14) => L.divIcon({ className: '', html: `<div class="${cls}">${html}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
const vehIcon = v => L.divIcon({ className: '', html: `<div class="veh ${v.kind}${v.sel ? ' sel' : ''}${v.mine ? ' mine' : ''}${v.dim ? ' dim' : ''}" style="background:${esc(v.color)};color:${esc(v.fg)}">${esc(v.line)}${v.eta ? `<em>${esc(v.eta)}</em>` : ''}</div>`, iconSize: [34, 22], iconAnchor: [17, 11] });

function drawMe() {
  if (!S.me) return;
  if (!meMarker) meMarker = L.marker([S.me.lat, S.me.lon], { icon: icon('me', '', 20), interactive: false, zIndexOffset: 1000 }).addTo(map);
  else meMarker.setLatLng([S.me.lat, S.me.lon]);
}
function drawPlaces() {
  placeLayer.clearLayers();
  for (const p of S.places) L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="placem"><span>${esc(p.sym)}</span></div>`, iconSize: [34, 34], iconAnchor: [4, 34] }), zIndexOffset: 500 }).on('click', () => openPlace(p)).addTo(placeLayer);
}
/* stops: icon per transport type, size by how busy the stop is */
const MODES = {
  train: { c: '#b5121b', i: '<rect x="6" y="3" width="12" height="13" rx="4"/><path d="M6 10h12M9 20l2-4M15 20l-2-4"/><circle cx="9" cy="13" r=".6"/><circle cx="15" cy="13" r=".6"/>' },
  tram:  { c: '#c55302', i: '<rect x="6" y="7" width="12" height="11" rx="3"/><path d="M9 3h6M12 3v4M6 12h12M9 21l1.5-3M15 21l-1.5-3"/>' },
  bus:   { c: '#0a7d5e', i: '<rect x="5" y="3" width="14" height="15" rx="3"/><path d="M5 11h14M8 21v-3M16 21v-3"/><circle cx="8.5" cy="14.5" r=".6"/><circle cx="15.5" cy="14.5" r=".6"/>' },
};
S.upcoming = new Map(); // stop id -> departures in the next hour (known for stops whose board we loaded)
function stopModes(s) {
  const m = [];
  if (s.pCls & 31) m.push('train');
  if (s.pCls & 256) m.push('tram');
  if (s.pCls & ~(31 | 256) || !m.length) m.push('bus');
  return m;
}
function stopScore(s) {
  const up = S.upcoming.get(s.id);
  let sc = up != null ? up / 3 : (s.lines || 1);
  if (s.pCls & 31) sc += 10; // train stations matter
  if (s.pCls & 256) sc += 5; // trams run every few minutes
  return sc;
}
const stopSize = sc => sc < 2 ? 20 : sc < 5 ? 24 : sc < 10 ? 28 : sc < 18 ? 32 : 38;
function stopIcon(s, sel) {
  const modes = stopModes(s), size = stopSize(stopScore(s)) + (sel ? 6 : 0);
  const parts = modes.map(m => `<span style="background:${MODES[m].c}"><svg viewBox="0 0 24 24">${MODES[m].i}</svg></span>`).join('');
  const w = size + (modes.length - 1) * size * .72;
  return L.divIcon({ className: '', html: `<div class="st${sel ? ' sel' : ''}" style="--s:${size}px">${parts}</div>`, iconSize: [w, size], iconAnchor: [w / 2, size / 2] });
}
function drawStops() {
  stopLayer.clearLayers();
  const z = map.getZoom();
  if (S.view.type === 'trip' || S.view.type === 'conn' || S.view.type === 'place' || S.view.type === 'active' || z < 13) return;
  const routeOnly = S.view.type === 'stop'; // the stop's lines are drawn: only show the chosen stop
  const b = map.getBounds().pad(.1), sel = S.view.type === 'stop' ? S.view.stop.id : null;
  const minScore = z >= 15 ? 0 : z === 14 ? 6 : 10; // zoomed out: only the busy ones
  const list = [...S.stopCache.values()].filter(s => s.id === sel || (!routeOnly && b.contains([s.lat, s.lon]) && stopScore(s) >= minScore))
    .sort((a, b) => stopScore(a) - stopScore(b)); // busy stops drawn on top
  for (const s of list) {
    const sc = stopScore(s), isSel = s.id === sel;
    const m = L.marker([s.lat, s.lon], { icon: stopIcon(s, isSel), zIndexOffset: isSel ? 600 : Math.round(sc * 10), title: s.name }).on('click', () => openStop(s)).addTo(stopLayer);
    if (isSel || (z >= 16 && sc >= 10) || z >= 18) m.bindTooltip(esc(s.name.replace(/^Luxembourg,\s*/, '')), { permanent: true, direction: 'bottom', offset: [0, stopSize(sc) / 2], className: 'stlbl' });
  }
}

/* live vehicles: refreshed every 10 s, markers glide to their new position */
const vehicles = new Map(); // jid -> {marker, from, to, t0, data}
function setVehicles(list) {
  const seen = new Set(), now = performance.now();
  const selJid = S.view.type === 'trip' ? S.view.jid : S.view.type === 'active' ? list[0]?.jid : null;
  for (const v of list) {
    seen.add(v.jid); v.sel = v.sel || v.jid === selJid;
    let e = vehicles.get(v.jid);
    if (!e) {
      const m = L.marker([v.pos.lat, v.pos.lon], { icon: vehIcon(v), pane: 'vehicles', zIndexOffset: v.sel ? 1000 : 0 }).on('click', () => openTrip({ jid: v.jid, line: v.line, color: v.color, fg: v.fg, kind: v.kind, direction: v.direction }));
      m.addTo(vehLayer);
      vehicles.set(v.jid, e = { marker: m, from: v.pos, to: v.pos, t0: now, data: v }); ensureTick();
    } else {
      const cur = e.marker.getLatLng();
      e.from = { lat: cur.lat, lon: cur.lng }; e.to = v.pos; e.t0 = now; e.done = false; ensureTick();
      if (e.data.sel !== v.sel || e.data.mine !== v.mine || e.data.dim !== v.dim || e.data.color !== v.color || e.data.line !== v.line || e.data.eta !== v.eta) e.marker.setIcon(vehIcon(v));
      e.data = v;
    }
  }
  for (const [jid, e] of vehicles) if (!seen.has(jid)) { vehLayer.removeLayer(e.marker); vehicles.delete(jid); }
}
let ticking = false;
function tick() {
  const now = performance.now();
  let active = false;
  for (const e of vehicles.values()) {
    const f = Math.min(1, (now - e.t0) / 9500);
    if (f >= 1 && e.done) continue;
    active = true; e.done = f >= 1;
    e.marker.setLatLng([e.from.lat + (e.to.lat - e.from.lat) * f, e.from.lon + (e.to.lon - e.from.lon) * f]);
  }
  if (active || vehicles.size) requestAnimationFrame(tick); else ticking = false; // stop spinning rAF when nothing moves
}
function ensureTick() { if (!ticking) { ticking = true; requestAnimationFrame(tick); } }
let radarBusy = false;
async function refreshVehicles() {
  if (document.hidden || radarBusy) return;
  if (sheetIdx === 2 && S.view.type !== 'trip' && S.view.type !== 'active') { setVehicles([]); return; } // map hidden behind full sheet
  if (S.view.type === 'active') { // the vehicles of your trip: the one you're on and the ones still coming to pick you up
    const st = S.active && tripState(S.active);
    const legs = st && !st.done ? S.active.legs.slice(st.i).filter(x => x.type === 'JNY' && x.pos && x.arr > Date.now()).slice(0, 2) : [];
    setVehicles(legs.map(l => ({ jid: l.jid, line: l.line, color: l.color, fg: l.fg, kind: l.kind, direction: l.direction, pos: l.pos, sel: true })));
    return;
  }
  if (S.view.type === 'trip') { // only the selected vehicle
    const t = S.view.trip; if (t?.pos) setVehicles([{ jid: t.jid, line: t.line, color: t.color, fg: t.fg, kind: t.kind, direction: t.direction, pos: t.pos }]);
    else setVehicles([]);
    return;
  }
  if (S.view.type === 'stop' && S.view.mode === 'route') { setVehicles([]); return; }
  if (S.view.type === 'stop' && S.view.lines?.length && map.getZoom() < 13) { // zoomed out to see whole lines: just this stop's vehicles
    setVehicles(S.view.lines.filter(l => l.pos).map(l => ({ jid: l.jid, line: l.line, kind: l.kind, direction: l.direction, color: l.color, fg: '#fff', pos: l.pos, mine: true, eta: etaTxt(l) })));
    return;
  }
  if (!S.settings.live || map.getZoom() < 13 || S.view.type === 'conn' || S.view.type === 'place') { setVehicles([]); return; }
  radarBusy = true;
  try {
    let list = await API.radar(map.getBounds().pad(.15), map.getZoom() >= 15 ? 120 : 250);
    const v = S.view;
    if (v.type === 'stop' && v.lines?.length) { // the stop's own vehicles in their colours, the rest greyed out
      const used = new Set();
      const match = x => v.lines.find(l => !used.has(l) && (l.jid === x.jid || (l.line === x.line && l.direction === x.direction && (!l.pos || dist(l.pos, x.pos) < 1500))));
      list = list.map(x => { const l = match(x); if (!l) return { ...x, dim: true }; used.add(l); return { ...x, color: l.color, fg: '#fff', mine: true, eta: etaTxt(l) }; });
      for (const l of v.lines) if (l.pos && !used.has(l)) list.push({ jid: l.jid, line: l.line, kind: l.kind, direction: l.direction, color: l.color, fg: '#fff', pos: l.pos, mine: true, eta: etaTxt(l) });
    }
    setVehicles(list);
  } catch {}
  radarBusy = false;
}

let moveT;
map.on('moveend', () => {
  clearTimeout(moveT);
  moveT = setTimeout(async () => {
    drawStops(); refreshVehicles();
    if (map.getZoom() < 13 || S.view.type === 'trip' || S.view.type === 'conn') return;
    const c = map.getCenter(), ne = map.getBounds().getNorthEast();
    const r = Math.min(4000, Math.round(dist({ lat: c.lat, lon: c.lng }, { lat: ne.lat, lon: ne.lng })));
    try { await API.nearby({ lat: c.lat, lon: c.lng }, r, map.getZoom() >= 15 ? 80 : 200); drawStops(); } catch {}
  }, 400);
});
map.on('zoomend', () => $('#map').classList.toggle('zlo', map.getZoom() < 15));
map.on('dragstart', () => { S.follow = false; $('#locateBtn').classList.add('off'); });
function mapPoint(e) {
  const pt = { lat: e.latlng.lat, lon: e.latlng.lng };
  if (S.pick) { const d = S.pick; S.pick = null; $('#map').classList.remove('picking'); Object.assign(d, pt, { addr: 'Point picked on the map' }); placeDialog(d, 'name'); return true; }
  return false;
}
// tap anywhere on the map = how do I get there (waits briefly so a double-tap zoom doesn't count)
let tapT = null;
function routeToPoint(lat, lon) {
  const p = { id: 'tmp', temp: true, name: 'Dropped pin', lat, lon, sym: '•' };
  openPlace(p);
  // give the pin a readable name (street + number) from OpenStreetMap
  fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lon}`)
    .then(r => r.json()).then(j => {
      const a = j.address || {};
      const name = a.road ? a.road + (a.house_number ? ' ' + a.house_number : '') + (a.city || a.town || a.village ? ', ' + (a.city || a.town || a.village) : '') : j.name || String(j.display_name || '').split(',').slice(0, 2).join(',');
      if (!name || S.view.place !== p) return;
      p.name = name; render(); S.destMarker?.setTooltipContent(esc(name));
    }).catch(() => {});
}
map.on('click', e => {
  if (mapPoint(e)) return;
  if (!$('#results').hidden) { $('#results').hidden = true; return; } // first tap just closes the search list
  clearTimeout(tapT);
  tapT = setTimeout(() => routeToPoint(e.latlng.lat, e.latlng.lng), 280);
});
map.on('dblclick zoomstart', () => clearTimeout(tapT));
map.on('contextmenu', e => { if (!mapPoint(e)) routeToPoint(e.latlng.lat, e.latlng.lng); });
function fit(points, maxZoom = 17) {
  if (!points.length) return;
  map.fitBounds(L.latLngBounds(points.map(p => Array.isArray(p) ? p : [p.lat, p.lon])), { paddingTopLeft: [30, 140], paddingBottomRight: [30, sheetHeight() + 30], maxZoom });
}

/* ---------- geolocation ---------- */
let geoWatch = null, geoFirst = true;
function startGeo() {
  if (!window.isSecureContext) { S.geoErr = { code: 'insecure' }; loadNear(); return; }
  if (!navigator.geolocation) { S.geoErr = { code: 'unsupported' }; loadNear(); return; }
  if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch);
  geoWatch = navigator.geolocation.watchPosition(pos => {
    const firstFix = !S.me;
    S.me = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
    S.geoErr = null; drawMe(); logPosition(S.me);
    if (geoFirst || firstFix) { geoFirst = false; map.setView([S.me.lat, S.me.lon], 16); render(); }
    else if (S.follow && S.view.type === 'near') map.panTo([S.me.lat, S.me.lon]);
    if (!S.nearAt || dist(S.nearAt, S.me) > 150) loadNear();
  }, err => {
    if (S.me && err.code !== 1) return; // brief GPS hiccup: keep the last fix
    S.geoErr = { code: err.code, msg: err.message };
    if (geoFirst) { geoFirst = false; loadNear(); } else render();
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
  setTimeout(() => { if (!S.nearAt && !S.me) { S.geoErr = S.geoErr || { code: 'slow' }; loadNear(); } }, 8000);
}
function geoHelp() {
  const e = S.geoErr || {}, ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua), inApp = /FBAN|FBAV|Instagram|WhatsApp|Discord|Snapchat|Line\/|; wv\)|Claude/i.test(ua);
  if (e.code === 'insecure') return 'Location only works over https://. Open the https address of this page.';
  if (e.code === 'unsupported') return 'This browser has no location support.';
  if (e.code === 1) {
    if (inApp) return 'You opened this inside another app, which blocks location. Open it in ' + (ios ? 'Safari' : 'Chrome') + ' instead.';
    return ios
      ? 'Location is blocked. In Safari tap “aA” → Website Settings → Location → Allow. Also check Settings → Privacy & Security → Location Services → Safari Websites → While Using.'
      : 'Location is blocked. Tap the icon left of the address → Permissions → Location → Allow. Also check Settings → Apps → Chrome → Permissions → Location.';
  }
  if (e.code === 2) return 'Your phone can’t find its position. Is location (GPS) switched on?';
  if (e.code === 3 || e.code === 'slow') return 'Still waiting for a GPS fix…';
  return 'Location unavailable.';
}

/* ---------- loading ---------- */
let loading = false;
const here = () => S.me || S.nearAt || (() => { const m = map.getCenter(); return { lat: m.lat, lon: m.lng }; })();
async function loadNear() {
  if (loading) return; loading = true;
  const c = S.me || here();
  try {
    const stops = await API.nearby(c, 1000, 15);
    stops.forEach(s => s.dist = dist(c, s)); stops.sort((a, b) => a.dist - b.dist);
    let pick = stops.filter(s => s.dist <= 600).slice(0, 4);
    if (pick.length < 2) pick = stops.slice(0, 2);
    const boards = await Promise.allSettled(pick.map(s => API.board(s)));
    const ok = boards.filter(b => b.status === 'fulfilled');
    if (!ok.length && boards.length) throw boards[0].reason;
    const hour = Date.now() + 3600000;
    pick.forEach((s, i) => { if (boards[i].status === 'fulfilled') S.upcoming.set(s.id, boards[i].value.filter(d => d.when < hour).length); });
    S.nearStops = pick; S.deps = ok.flatMap(b => b.value); S.depsAt = Date.now(); S.nearAt = c; S.err = null;
    drawStops();
    loadGuess();
  } catch (e) { S.err = e.message || String(e); }
  loading = false; render();
}
async function loadGuess() { // route to the place you're probably heading to, to tag matching departures
  const g = guessPlace();
  if (!g) { S.guess = null; S.guessRoutes = null; return; }
  if (S.guess === g && S.guessRoutes && Date.now() - S.guessRoutes.at < 60000) return;
  try { const cons = await API.route(here(), g, 4); S.guess = g; S.guessRoutes = { at: Date.now(), cons }; render(); } catch { }
}
async function loadStop(stop) {
  try {
    const deps = await API.board(stop, 180, 40);
    S.upcoming.set(stop.id, deps.filter(d => d.when < Date.now() + 3600000).length);
    if (S.view.type === 'stop' && S.view.stop.id === stop.id) { S.view.deps = deps; S.view.err = null; render(); drawStops(); loadStopLines(S.view); }
  } catch (e) { if (S.view.type === 'stop') { S.view.err = e.message; render(); } }
}
/* stop view: every line leaving here soon, colour-coded, with where its next vehicle is and where it goes */
function etaTxt(l) { const m = minsTo(l.when); return m <= 0 ? 'now' : m + '′'; } // minutes until it's at the stop
const LINE_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#0fa3b1', '#f032e6', '#9a6324', '#2f7d32', '#800000', '#1a237e', '#827717'];
async function loadStopLines(v, fitIt) {
  if (v.linesBusy || (v.linesAt && Date.now() - v.linesAt < 20000)) return;
  v.linesBusy = true;
  const soon = Date.now() + 90 * 60000, seen = new Map();
  for (const d of [...v.deps].sort((a, b) => a.when - b.when)) {
    if (d.when > soon || d.when < Date.now() - 60000 || d.cancelled) continue;
    const k = d.line + '|' + d.direction; if (!seen.has(k)) seen.set(k, d);
    if (seen.size >= 10) break;
  }
  // one colour per line number, kept stable while you look at this stop
  v.colorOf = v.colorOf || new Map();
  for (const d of seen.values()) if (!v.colorOf.has(d.line)) v.colorOf.set(d.line, LINE_COLORS[v.colorOf.size % LINE_COLORS.length]);
  const lines = await Promise.all([...seen.values()].map(async d => {
    try {
      const t = await API.trip(d.jid);
      const geo = t.geo.length ? t.geo : t.stops.map(s => [s.lat, s.lon]);
      const near = (p, from = 0, to = geo.length - 1) => { let bi = from, bd = Infinity; for (let k = from; k <= to; k++) { const dd = (geo[k][0] - p.lat) ** 2 + ((geo[k][1] - p.lon) * .65) ** 2; if (dd < bd) { bd = dd; bi = k; } } return bi; };
      const si = t.stops.findIndex(s => s.id === v.stop.id || s.name === v.stop.name);
      const at = near(si >= 0 ? t.stops[si] : v.stop);
      const vi = t.pos ? near(t.pos, 0, d.when > Date.now() ? at : geo.length - 1) : null;
      return { jid: d.jid, line: d.line, kind: d.kind, direction: d.direction, when: d.when, color: v.colorOf.get(d.line), pos: t.pos, origin: t.stops[0]?.name, atStop: si,
        passed: vi != null ? geo.slice(0, vi + 1) : geo.slice(0, at + 1), coming: vi != null && vi < at ? geo.slice(vi, at + 1) : [], going: geo.slice(Math.max(at, vi ?? 0)) };
    } catch { return null; }
  }));
  v.linesBusy = false;
  if (S.view !== v) return;
  v.lines = lines.filter(Boolean); v.linesAt = Date.now();
  drawStopLines(v, fitIt ?? !v.linesFitted); v.linesFitted = true;
  render(); refreshVehicles();
}
/* side-by-side lines: where several lines (or two directions of one line) share a street, each gets its own lane */
const LANE_PX = 7;
function laneOffsets(parts) { // parts: [{id, ll}] → per-part array of pixel offsets, one per vertex
  const cellOf = (la, lo) => Math.round(la / .00025) + ':' + Math.round(lo / .00036); // ~28 m cells
  const occ = new Map(), order = new Map(parts.map((p, k) => [p.id, k]));
  for (const p of parts) for (let k = 0; k < p.ll.length; k++) { // densify every ~20 m so every street cell is marked
    const a = p.ll[k], b = p.ll[k + 1] || a, n = Math.max(1, Math.ceil(dist({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] }) / 20));
    for (let q = 0; q < n; q++) { const key = cellOf(a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n); (occ.get(key) || occ.set(key, new Set()).get(key)).add(p.id); }
  }
  return parts.map(p => {
    const raw = p.ll.map(([la, lo]) => {
      const r = Math.round(la / .00025), c = Math.round(lo / .00036), set = new Set();
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) occ.get((r + dr) + ':' + (c + dc))?.forEach(x => set.add(x));
      if (set.size < 2) return 0;
      const ids = [...set].sort((x, y) => order.get(x) - order.get(y));
      return -(ids.indexOf(p.id) + .5) * LANE_PX; // negative = right of travel direction (traffic drives on the right)
    });
    for (let k = 1; k < raw.length - 1; k++) if (raw[k - 1] === raw[k + 1] && raw[k] !== raw[k - 1]) raw[k] = raw[k - 1]; // smooth one-point blips
    return raw;
  });
}
function drawLanes(ll, offs, style) { // splits a line into runs of equal offset and draws each run shifted
  let start = 0;
  for (let k = 1; k <= ll.length; k++) {
    if (k === ll.length || offs[k] !== offs[start]) {
      const run = ll.slice(start, Math.min(k + 1, ll.length));
      if (run.length > 1) L.polyline(run, { ...style, offset: offs[start], interactive: false }).addTo(routeLayer);
      start = k;
    }
  }
}
function drawStopLines(v, fitIt) {
  routeLayer.clearLayers();
  const pts = [[v.stop.lat, v.stop.lon]];
  const grey = isDark() ? '#7d8a86' : '#8e9a96';
  const parts = [];
  v.show = v.show || new Set();
  const shown = l => v.show.has(l.line + '|' + l.direction);
  v.lines = v.lines; // (all lines keep their live vehicle on the map; routes only for the chosen ones)
  const pick = v.lines.map((l, k) => [l, k]).filter(([l]) => shown(l));
  pick.forEach(([l, k]) => { // going first: it gets the inner lanes
    if (l.going.length > 1) parts.push({ id: k + 'g', l, kind: 'going', ll: l.going });
  });
  pick.forEach(([l, k]) => { if (l.coming.length > 1) parts.push({ id: k + 'c', l, kind: 'coming', ll: l.coming }); });
  pick.forEach(([l, k]) => { if (l.passed.length > 1) parts.push({ id: k + 'p', l, kind: 'passed', ll: l.passed }); });
  const offs = laneOffsets(parts);
  const draw = kind => parts.forEach((p, k) => p.kind === kind && fn[kind](p, offs[k]));
  const fn = {
    passed: (p, o) => { // where it has been: grey, with its origin
      drawLanes(p.ll, o, { color: grey, weight: 4, opacity: .6 });
      if (p.l.origin) L.marker(p.ll[0], { icon: L.divIcon({ className: '', html: `<div class="originlbl">${esc(p.l.line)} from ${esc(short(p.l.origin))}</div>`, iconSize: [0, 0] }), interactive: false }).addTo(routeLayer);
    },
    coming: (p, o) => { // still coming to this stop: full line colour, slimmer
      drawLanes(p.ll, o, { color: p.l.color, weight: 4, opacity: .95 });
      arrowsAlong(p.ll, p.l.color, { first: 150, every: 700, max: 6, offs: o }); pts.push(p.ll[0]);
    },
    going: (p, o) => { // where it goes from here: bold
      drawLanes(p.ll, o, { color: '#fff', weight: 8, opacity: .9 });
      drawLanes(p.ll, o, { color: p.l.color, weight: 5 });
      arrowsAlong(p.ll, p.l.color, { first: 90, every: 800, max: 8, offs: o }); // first arrow right after the stop: which way it leaves
      const end = p.ll[p.ll.length - 1];
      L.marker(end, { icon: L.divIcon({ className: '', html: `<div class="linelbl" style="background:${esc(p.l.color)}">${esc(p.l.line)} → ${esc(short(p.l.direction))}</div>`, iconSize: [0, 0] }), interactive: false }).addTo(routeLayer);
      pts.push(...p.ll.slice(0, Math.max(2, Math.round(p.ll.length * .35))));
    },
  };
  draw('passed'); draw('coming'); draw('going');
  // no auto-zoom: the map stays where the user left it
}

/* ---------- rows ---------- */
function rows(deps, dedupe = true) {
  const now = Date.now();
  const live = deps.filter(d => d.when.getTime() > now - 60000).sort((a, b) => a.when - b.when);
  if (!dedupe) return live.map(d => ({ d, next: [] }));
  const g = new Map();
  for (const d of live) { const k = d.line + '|' + d.direction; (g.get(k) || g.set(k, []).get(k)).push(d); }
  return [...g.values()].map(list => {
    const nearest = list.reduce((a, b) => (b.stop.dist ?? 0) < (a.stop.dist ?? 0) ? b : a).stop.id;
    const mine = list.filter(d => d.stop.id === nearest);
    return { d: mine[0], next: mine.slice(1, 3) };
  }).sort((a, b) => a.d.when - b.d.when);
}
function whenHTML(d) {
  const m = minsTo(d.when);
  const big = d.cancelled ? '<b class="now">×</b>' : m <= 0 ? '<b class="now">now</b>' : m < 60 ? `<b>${m}<small> min</small></b>` : `<b>${hhmm(d.when)}</b>`;
  let sub;
  if (d.cancelled) sub = '<small class="late">cancelled</small>';
  else if (d.delay == null) sub = `<small>${hhmm(d.when)}</small>`;
  else if (d.delay > 0) sub = `<small class="rt late">+${d.delay} · ${hhmm(d.when)}</small>`;
  else sub = `<small class="rt">${d.delay < 0 ? d.delay + ' · ' : ''}${hhmm(d.when)}</small>`;
  return big + sub;
}
const badge = d => { // in a stop view, a line keeps the same colour as on the map
  const c = S.view.type === 'stop' && S.view.colorOf?.get(d.line);
  return `<span class="badge ${d.kind}" style="background:${esc(c || d.color)};color:${esc(c ? '#fff' : d.fg)}">${esc(d.line)}</span>`;
};
let rowData = [];
function depRow({ d, next }, opts = {}) {
  const i = rowData.push({ t: 'dep', d }) - 1;
  const wm = !opts.noWalk && d.stop.dist != null ? walkMin(d.stop.dist) : null;
  const tooLate = wm && minsTo(d.when) < wm - 1;
  const g = S.guessRoutes?.cons.find(c => c.firstJid === d.jid);
  const mine = S.active?.legs.find(l => l.jid === d.jid);
  const tag = mine ? `Your trip · get off ${esc(short(mine.to.name))}` : g ? `→ ${esc(S.guess.name)} · ${hhmm(g.arr)}` : '';
  const nextTxt = next.length ? ' · then ' + next.map(n => minsTo(n.when) < 60 ? minsTo(n.when) + "'" : hhmm(n.when)).join(', ') : '';
  const where = opts.noWalk ? (d.platform ? 'Platform ' + esc(d.platform) : '') : `${esc(d.stop.name)}${wm ? ' · ' + wm + ' min walk' : ''}`;
  return `<li><button class="dep${tooLate ? ' gone' : ''}" data-row="${i}">${badge(d)}
    <span><div class="dir">${esc(d.direction)}</div><div class="sub">${where}${nextTxt}</div>${tag ? `<span class="to">${tag}</span>` : ''}</span>
    <span class="when">${whenHTML(d)}</span></button></li>`;
}
function connRow(c) {
  const i = rowData.push({ t: 'conn', c }) - 1;
  const shown = S.view.shown === c;
  const leave = c.legs[0].type === 'JNY' ? c.legs[0].dep : c.dep;
  const m = minsTo(leave);
  const chips = c.legs.map(l => l.type === 'JNY' ? badge(l) : l.walk > 30 ? `<span class="walk">${walkMin(l.walk)}′</span>` : '').filter(Boolean).join('<span class="arr">›</span>');
  const pt = c.firstPT;
  return `<li><button class="dep conn${shown ? ' shown' : ''}" data-row="${i}">
    <span><div class="chips">${chips}</div>
    <div class="sub">${hhmm(c.dep)} → ${hhmm(c.arr)} · ${Math.round((c.arr - c.dep) / 60000)} min${c.chg ? ' · ' + c.chg + ' change' + (c.chg > 1 ? 's' : '') : ' · direct'}</div>
    ${pt ? `<div class="sub">${esc(pt.line)} from ${esc(pt.from.name)} ${hhmm(pt.dep)}${pt.delay > 0 ? ` <span class="lateTxt">+${pt.delay}</span>` : ''}</div>` : ''}</span>
    <span class="when">${m <= 0 ? '<b class="now">now</b>' : m < 60 ? `<b>${m}<small> min</small></b>` : `<b>${hhmm(leave)}</b>`}<small>leave</small></span></button></li>`
    + (shown && (S.view.type === 'place' || S.view.type === 'stop') ? '<li class="golive"><button class="btn pri wide" data-act="startshown">Start this trip</button></li>' : '');
}
function walkOpt(to) { // walking beats the bus for short hops
  const m = dist(here(), to), w = walkMin(m);
  if (w > 20) return '';
  return `<li><div class="dep walkopt"><span class="walk big">${w}′</span><span><div class="dir">Walk</div><div class="sub">${m < 1000 ? Math.round(m * 1.3 / 10) * 10 + ' m' : (m * 1.3 / 1000).toFixed(1) + ' km'} · there ${hhmm(new Date(Date.now() + w * 60000))}</div></span></div></li>`;
}
function errBanner(msg) {
  return `<div class="banner"><b>Can't load live data.</b> ${esc(msg)}<br>The mobiliteit.lu endpoint may be down or may have changed.</div>`;
}
const back = '<button class="back" data-act="back" aria-label="Back"><svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg></button>';

/* ---------- rendering ---------- */
let lastScroll = 0, lastViewKey = '';
function render() {
  rowData = [];
  const v = S.view, body = $('#sheetBody'), top = body.scrollTop;
  const key = v.type + ':' + (v.stop?.id || v.place?.lat || v.jid || v.conn?.firstJid || '');
  body.innerHTML = v.type === 'near' ? renderNear() : v.type === 'stop' ? renderStop(v) : v.type === 'trip' ? renderTrip(v) : v.type === 'place' ? renderPlace(v) : v.type === 'conn' ? renderConn(v) : v.type === 'active' ? renderActive() : '';
  body.scrollTop = key === lastViewKey ? top : 0; // keep the reader's place on a refresh; start at top on a new view
  lastViewKey = key;
  renderChips(); renderActiveCard();
}
function renderNear() {
  const first = S.nearStops[0];
  let h = `<div class="sh"><div class="grow"><h2>${S.me ? 'Near you' : 'Near map centre'}</h2>
    <p>${first ? esc(first.name) + ' · ' + walkMin(first.dist) + ' min walk · ' : ''}${S.depsAt ? 'live · ' + hhmm(new Date(S.depsAt)) : 'loading…'}</p></div></div>`;
  if (S.geoErr && !S.me) h += `<div class="banner"><b>No location.</b> ${esc(geoHelp())}<br>Meanwhile: showing the map centre.<div class="acts" style="justify-content:flex-start;margin-top:8px"><button class="btn" data-act="geo">Try again</button></div></div>`;
  if (S.err) return h + errBanner(S.err);
  const sug = S.me && frequentCells().find(c => dist(c, S.me) < 250);
  if (sug) {
    const nm = suggestName(sug);
    h += `<div class="suggest"><p>You've been here on ${sug.dayCount} different days. Save it as a place?</p><div class="row">
      ${nm ? `<button data-act="savecell" data-k="${sug.k}" data-n="${nm}">Save as ${nm}</button>` : ''}
      <button data-act="savecell" data-k="${sug.k}" data-n="">${nm ? 'Other name…' : 'Save…'}</button>
      <button class="ghost" data-act="nocell" data-k="${sug.k}">Not now</button></div></div>`;
  }
  if (!S.depsAt) return h + '<p class="empty">Finding stops near you…</p>';
  if (S.guess && S.guessRoutes?.cons.length) {
    h += `<div class="sec">Heading to ${esc(S.guess.name)}?</div><ul class="deps">${S.guessRoutes.cons.filter(c => c.arr > Date.now()).slice(0, 2).map(connRow).join('')}</ul><div class="sec">Everything nearby</div>`;
  }
  const all = rows(S.deps);
  h += all.length ? `<ul class="deps">${all.map(r => depRow(r)).join('')}</ul>` : '<p class="empty">No departures in the next two hours.</p>';
  if (!S.places.length) h += '<p class="hint">Tap “+ Place” to save Home, Work and other spots by address. Tap a stop, a search result or anywhere on the map to see how to get there.</p>';
  return h;
}
function stopRouteDraw(v) {
  const best = v.shown && (v.cons || []).includes(v.shown) ? v.shown : (v.cons || []).find(c => c.arr > Date.now());
  routeLayer.clearLayers();
  if (best) { v.shown = best; fit(drawConn(best, v.stop).concat(S.me ? [[S.me.lat, S.me.lon]] : []), 16); }
  else { destPin(v.stop).addTo(routeLayer); fit(S.me ? [S.me, v.stop] : [v.stop], 15); }
}
function setStopMode(mode) {
  const v = S.view; if (v.type !== 'stop') return;
  v.mode = mode; render();
  if (mode === 'route') stopRouteDraw(v);
  else { drawStopLines(v); refreshVehicles(); }
}
function renderStop(v) {
  const saved = S.places.find(p => p.stopId === v.stop.id);
  const mode = v.far ? (v.mode || 'board') : 'board';
  let h = `<div class="sh">${back}<div class="grow"><h2>${esc(v.stop.name)}</h2><p>${S.me ? (v.far ? (dist(S.me, v.stop) / 1000).toFixed(1) + ' km away' : "You're here · " + walkMin(dist(S.me, v.stop)) + ' min walk') : 'Stop'}</p></div>
    ${favBtn(v)}${saved ? '' : '<button class="star" data-act="savestop">+ Save</button>'}</div>`;
  if (v.far) h += `<div class="seg wide2"><button class="${mode === 'board' ? 'on' : ''}" data-stopmode="board">Coming up</button><button class="${mode === 'route' ? 'on' : ''}" data-stopmode="route">Route here</button></div>`;

  if (mode === 'route') { // how to get TO this stop
    h += planBar({ origin: v.origin, when: v.when, arrive: v.arrive });
    const cons = (v.cons || []).filter(c => c.arr > Date.now());
    const w = walkOpt(v.stop);
    h += (w ? `<ul class="deps">${w}</ul>` : '') + (!v.cons ? '<p class="empty">Finding connections…</p>' : cons.length ? `<ul class="deps">${cons.map(connRow).join('')}</ul>` : (w ? '<p class="hint">Close enough to walk.</p>' : '<p class="empty">No connection found.</p>'));
    if (v.shown && (v.cons || []).includes(v.shown)) h += '<div class="acts"><button class="btn pri wide" data-act="startshown">Start this trip</button></div>';
    return h;
  }

  // board: what is coming up and where it goes
  if (v.lines?.length) {
    v.show = v.show || new Set();
    h += `<div class="sec">Lines here — tap to trace one on the map</div><div class="linechips">${v.lines.map(l => {
      const k = l.line + '|' + l.direction, on = v.show.has(k);
      return `<button class="lchip${on ? ' on' : ''}" data-showline="${esc(k)}" style="--c:${esc(l.color)}"><b>${esc(l.line)}</b>${esc(short(l.direction))}<small>${etaTxt(l)}</small></button>`;
    }).join('')}</div>`;
  }
  h += '<div class="sec">Next departures</div>';
  if (v.err) return h + errBanner(v.err);
  if (!v.deps) return h + '<p class="empty">Loading departures…</p>';
  const rs = rows(v.deps, false).map(r => v.colorOf?.has(r.d.line) ? { ...r, d: { ...r.d, color: v.colorOf.get(r.d.line), fg: '#fff' } } : r); // same colours as on the map
  return h + (rs.length ? `<ul class="deps">${rs.map(r => depRow(r, { noWalk: true })).join('')}</ul>` : '<p class="empty">No departures in the next three hours.</p>');
}
const favBtn = v => `<button class="favbtn${isFav(v) ? ' on' : ''}" data-act="favroute" aria-label="Favourite this route">${isFav(v) ? '★' : '☆'}</button>`;
function planBar(v) {
  return `<button class="planbar" data-act="plan"><svg viewBox="0 0 24 24"><path d="M12 2v6M12 2l3 3M12 2 9 5"/><circle cx="12" cy="15" r="6"/><path d="M12 12v3l2 1"/></svg><span><b>${planLabel(v)}</b><small>tap to change start or time</small></span><span class="chev">›</span></button>`;
}
function renderPlace(v) {
  const p = v.place;
  let h = `<div class="sh">${back}<div class="grow"><h2>${p.temp ? '' : 'To '}${esc(p.name)}</h2><p>${S.me ? (dist(originPt(v), p) / 1000).toFixed(1) + ' km · ' : ''}${v.arrive ? 'arrive by ' + hhmm(v.when) : v.when ? 'leave ' + hhmm(v.when) : 'leaving now'}</p></div>
    ${favBtn(v)}<button class="star" data-act="${p.temp ? 'saveplace' : 'editplace'}">${p.temp ? '+ Save' : 'Edit'}</button></div>` + planBar(v);
  if (v.err || v.cons?.length === 0) { // routing failed or found nothing (often: it's too close) → walking is the answer
    const w = walkOpt(p);
    if (w) return h + `<ul class="deps">${w}</ul><p class="hint">${v.walkOnly ? 'Close enough to walk. The route is on the map.' : "It's close: walking is the way."}</p>`;
    return h + (v.offline ? errBanner(v.err) : '<p class="empty">No public transport connection found right now.</p>');
  }
  if (!v.cons) return h + '<p class="empty">Finding the best connections…</p>';
  const cons = v.cons.filter(c => c.arr > Date.now());
  h += `<ul class="deps">${walkOpt(p)}</ul>` + (cons.length ? `<ul class="deps">${cons.map(connRow).join('')}</ul>` : '<p class="empty">No connection found right now.</p>');
  if (p.isStop) h += `<div class="acts" style="justify-content:flex-start"><button class="btn" data-act="placedeps">Departures from ${esc(p.name)}</button></div>`;
  return h;
}
function renderConn(v) {
  const c = v.conn;
  let h = `<div class="sh">${back}<div class="grow"><h2>${hhmm(c.dep)} → ${hhmm(c.arr)}</h2><p>${Math.round((c.arr - c.dep) / 60000)} min · ${c.chg ? c.chg + ' change' + (c.chg > 1 ? 's' : '') : 'direct'}</p></div></div><ul class="legs">`;
  for (const l of c.legs) {
    if (l.type === 'JNY') {
      const i = rowData.push({ t: 'leg', l }) - 1;
      h += `<li class="jny"><button class="dep" data-row="${i}">${badge(l)}<span><div class="dir">${esc(l.direction)}</div>
        <div class="sub">${hhmm(l.dep)} ${esc(l.from.name)}${l.platform ? ' · Pl. ' + esc(l.platform) : ''}${l.delay > 0 ? ` <span class="lateTxt">+${l.delay}</span>` : ''}</div>
        <div class="sub">${hhmm(l.arr)} ${esc(l.to.name)}</div></span><span class="when"><small>live ›</small></span></button></li>`;
    } else if (l.walk > 30) {
      h += `<li class="walkleg">Walk ${walkMin(l.walk)} min · ${l.walk} m${l.to.name ? ' to ' + esc(l.to.name) : ''}</li>`;
    }
  }
  return h + '</ul><div class="acts"><button class="btn pri wide" data-act="startconn">Start this trip</button></div>';
}
function renderTrip(v) {
  const t = v.trip, d = v.dep || {};
  const head = t || d;
  let h = `<div class="sh">${back}${head.line ? badge(head) : ''}<div class="grow"><h2 style="font-size:20px">${esc(head.direction || '')}</h2>
    <p>${d.when ? `from ${esc(d.stop?.name || '')} · ${minsTo(d.when) <= 0 ? 'now' : 'in ' + minsTo(d.when) + ' min'} · ${hhmm(d.when)}${d.delay ? ` (${d.delay > 0 ? '+' : ''}${d.delay})` : ''}` : t?.pos ? 'live position on the map' : ''}</p></div></div>`;
  if (v.err) return h + errBanner(v.err);
  if (!t) return h + '<p class="empty">Loading route…</p>';
  const now = Date.now();
  const hereId = d.stop?.id;
  const placeAt = new Map();
  for (const p of S.places) { if (S.me && dist(S.me, p) < 400) continue; let best = null; t.stops.forEach((s, i) => { const m = dist(s, p); if (m < 600 && (!best || m < best.m)) best = { i, m }; }); if (best) placeAt.set(best.i, p); }
  h += `<ul class="stops" style="--c:${esc(t.color)}">` + t.stops.map((s, i) => {
    const tm = s.dep || s.arr, past = tm && tm.getTime() < now - 30000, p = placeAt.get(i);
    const cls = s.id === hereId ? 'here' : past ? 'past' : p ? 'dest' : '';
    return `<li class="${cls}"><span class="dot"></span><span>${esc(s.name)}${p ? `<span class="tag">${esc(p.name)}</span>` : ''}</span><span class="t">${tm ? hhmm(tm) : ''}${s.late > 0 ? `<span class="lateTxt"> +${Math.round(s.late)}</span>` : ''}</span></li>`;
  }).join('') + '</ul>';
  h += `<p class="hint">${t.pos ? 'Vehicle position updates every 10 s.' : 'No live position for this vehicle right now.'}</p>`;
  return h;
}
function renderChips() {
  const guess = S.view.type === 'near' ? S.guess : null;
  const cur = S.view.type === 'place' ? S.view.place.id : null;
  $('#places').innerHTML = S.places.map(p => `<button class="chip${p.id === cur ? ' on' : ''}${p === guess ? ' guess' : ''}" data-place="${esc(p.id)}"><span class="em">${esc(p.sym)}</span>${esc(p.name)}</button>`).join('')
    + '<button class="chip add" data-act="addplace">+ Place</button>';
}

/* ---------- views ---------- */
function setView(v) { S.view = v; routeLayer.clearLayers(); render(); drawStops(); refreshVehicles(); }
function goNear() {
  setView({ type: 'near' });
  if (S.me) { S.follow = true; $('#locateBtn').classList.remove('off'); map.setView([S.me.lat, S.me.lon], Math.max(map.getZoom(), 16)); }
}
function openStop(stop) {
  const far = dist(here(), stop) > 250;
  setView({ type: 'stop', stop, deps: null, cons: far ? null : [], far, mode: 'board' });
  if (sheetIdx === 0) setSheet(1);
  map.panTo([stop.lat, stop.lon]);
  loadStop(stop);
  if (far) { setBusy(1); API.route(here(), stop, 3).then(c => { if (S.view.stop === stop) { S.view.cons = c; S.view.shown = c.find(x => x.arr > Date.now()); recordHistory(S.view); render(); } }).catch(() => { if (S.view.stop === stop) { S.view.cons = []; render(); } }).finally(() => setBusy(-1)); }
}
async function openPlace(p, cons, plan = {}) {
  setView({ type: 'place', place: p, cons: cons?.length ? cons : null, origin: plan.origin || null, when: plan.when || null, arrive: !!plan.arrive });
  routePlace();
}
const originPt = v => v.origin || here();
async function routePlace() {
  const v = S.view; if (v.type !== 'place') return;
  const p = v.place, from = originPt(v), planned = !!(v.origin || v.when);
  v.cons = null; v.err = null; v.walkOnly = false; render(); showBest();
  if (!planned && walkMin(dist(from, p)) <= 10) { // walkable right now: just show the walk
    v.cons = []; v.walkOnly = true; render();
    const leg = { type: 'WALK', from: { name: '', lat: from.lat, lon: from.lon }, to: { name: p.name, lat: p.lat, lon: p.lon }, walk: Math.round(dist(from, p) * 1.3) };
    fit(drawConn({ legs: [leg] }, p).concat([[from.lat, from.lon]]), 17);
    return;
  }
  setBusy(1);
  try {
    const cons = await API.route(from, p, 6, { when: v.when, arrive: v.arrive });
    if (S.view === v) { v.cons = cons; v.shown = cons.find(c => c.arr > Date.now()) || cons[0]; recordHistory(v); render(); showBest(); }
  } catch (e) { if (S.view === v) { v.err = e.message; v.offline = !navigator.onLine || /HTTP|fetch|network/i.test(e.message); render(); } }
  finally { setBusy(-1); }
}
// walking paths along real streets (OpenStreetMap foot router), cached
const walkCache = new Map();
function midOf(ll) { // point halfway along a polyline
  let tot = 0; const seg = [];
  for (let k = 1; k < ll.length; k++) { const d = Math.hypot(ll[k][0] - ll[k - 1][0], (ll[k][1] - ll[k - 1][1]) * .65); seg.push(d); tot += d; }
  let acc = 0; for (let k = 0; k < seg.length; k++) { if (acc + seg[k] >= tot / 2) { const f = seg[k] ? (tot / 2 - acc) / seg[k] : 0; return [ll[k][0] + (ll[k + 1][0] - ll[k][0]) * f, ll[k][1] + (ll[k + 1][1] - ll[k][1]) * f]; } acc += seg[k]; }
  return ll[0];
}
async function walkPath(l) {
  if (dist(l.from, l.to) < 25) return null;
  const k = [l.from.lat, l.from.lon, l.to.lat, l.to.lon].map(x => (+x).toFixed(5)).join(',');
  if (!walkCache.has(k)) walkCache.set(k, fetch(`https://routing.openstreetmap.de/routed-foot/route/v1/foot/${l.from.lon},${l.from.lat};${l.to.lon},${l.to.lat}?overview=full&geometries=geojson`)
    .then(r => r.json()).then(j => { const c = j.routes?.[0]?.geometry?.coordinates; return c?.length > 1 ? c.map(([lo, la]) => [la, lo]) : null; }).catch(() => null));
  const w = await walkCache.get(k);
  if (w) l.line_ = w;
  return w;
}
// direction arrows along a line: first one shortly after the start, then every ~`every` metres
function arrowsAlong(ll, color, { first = 120, every = 650, max = 12, faded = false, offs = null } = {}) {
  if (!ll || ll.length < 2) return;
  let next = first, acc = 0, n = 0;
  for (let k = 1; k < ll.length && n < max; k++) {
    const a = { lat: ll[k - 1][0], lon: ll[k - 1][1] }, b = { lat: ll[k][0], lon: ll[k][1] }, d = dist(a, b);
    while (d > 0 && acc + d >= next && n < max) {
      const f = (next - acc) / d, lat = a.lat + (b.lat - a.lat) * f, lon = a.lon + (b.lon - a.lon) * f;
      const ang = Math.atan2((b.lon - a.lon) * Math.cos(lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI;
      const o = offs ? offs[k - 1] || 0 : 0, br = ang * Math.PI / 180; // shift onto the line's lane (left of travel direction)
      const shift = o ? `translate(${(-Math.cos(br) * o).toFixed(1)}px,${(-Math.sin(br) * o).toFixed(1)}px) ` : '';
      L.marker([lat, lon], { icon: L.divIcon({ className: '', html: `<div class="arw${faded ? ' faded' : ''}" style="--c:${esc(color)};transform:${shift}rotate(${ang.toFixed(0)}deg)"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false, zIndexOffset: 300 }).addTo(routeLayer);
      next += every; n++;
    }
    acc += d;
  }
}
function destPin(p) {
  return S.destMarker = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="destm"><span></span></div>', iconSize: [30, 40], iconAnchor: [15, 38] }), zIndexOffset: 900, interactive: false })
    .bindTooltip(esc(p.name), { permanent: true, direction: 'top', offset: [0, -38], className: 'lbl' });
}
function drawConn(c, dest, keep) { // draws a connection (+ destination pin) and returns the points to frame
  if (!keep) routeLayer.clearLayers();
  const pts = [];
  for (const l of c.legs) {
    if (l.type === 'JNY') {
      const ll = l.line_?.length ? l.line_ : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
      L.polyline(ll, { color: '#fff', weight: 10, opacity: .9 }).addTo(routeLayer);
      L.polyline(ll, { color: l.color, weight: 6 }).addTo(routeLayer);
      arrowsAlong(ll, l.color, { first: 80, every: 500 });
      pts.push(...ll);
      for (const [st, t] of [[l.from, l.dep], [l.to, l.arr]]) L.circleMarker([st.lat, st.lon], { radius: 6, color: '#fff', weight: 3, fillColor: l.color, fillOpacity: 1 }).bindTooltip(`${esc(l.line)} · ${esc(st.name.replace(/^Luxembourg,\s*/, ''))} · ${hhmm(t)}`, { className: 'lbl', direction: 'top', offset: [0, -6], permanent: true }).addTo(routeLayer);
    } else if (l.from.lat && l.to.lat) {
      const ll = l.line_?.length > 1 ? l.line_ : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
      const casing = L.polyline(ll, { color: '#fff', weight: 8, opacity: .85, interactive: false }).addTo(routeLayer);
      const dots = L.polyline(ll, { color: '#2f3d39', weight: 5, dashArray: '1 9', lineCap: 'round', interactive: false }).addTo(routeLayer);
      const mins = walkMin(l.walk || dist(l.from, l.to));
      const lbl = L.marker(midOf(ll), { icon: L.divIcon({ className: '', html: `<div class="walklbl">Walk ${mins} min</div>`, iconSize: [0, 0] }), interactive: false, zIndexOffset: 700 });
      if (mins >= 1 && (l.walk || 0) > 40) lbl.addTo(routeLayer);
      pts.push(...ll);
      if (!(l.line_?.length > 1)) walkPath(l).then(w => { if (w && routeLayer.hasLayer(dots)) { casing.setLatLngs(w); dots.setLatLngs(w); lbl.setLatLng(midOf(w)); } });
    }
  }
  if (dest) { destPin(dest).addTo(routeLayer); pts.push([dest.lat, dest.lon]); }
  return pts;
}
// place / stop view: always show the destination, and the best upcoming connection right on the map
function showBest() {
  const v = S.view; if (v.type !== 'place') return; // a stop shows its lines instead (drawStopLines)
  const dest = v.place, o = originPt(v);
  const best = v.shown && (v.cons || []).includes(v.shown) ? v.shown : (v.cons || []).find(c => c.arr > Date.now());
  routeLayer.clearLayers();
  if (best) { v.shown = best; if (v.origin) originPin(o).addTo(routeLayer); fit(drawConn(best, dest).concat([[o.lat, o.lon]]), 16); }
  else { destPin(dest).addTo(routeLayer); if (v.origin) originPin(o).addTo(routeLayer); fit([o, dest], 15); }
}
function originPin(p) {
  return L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="originm"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 880, interactive: false })
    .bindTooltip('Start' + (p.name ? ': ' + esc(short(p.name)) : ''), { permanent: true, direction: 'top', offset: [0, -8], className: 'lbl' });
}
function openConn(c, from) {
  setView({ type: 'conn', conn: c, from });
  fit(drawConn(c, from?.type === 'place' ? from.place : null), 16);
}
async function openTrip(dep, from) {
  const jid = dep.jid;
  setView({ type: 'trip', jid, dep: dep.when ? dep : null, trip: null, from: from || (S.view.type === 'stop' || S.view.type === 'conn' ? S.view : null) });
  await loadTrip(true);
}
async function loadTrip(first) {
  const v = S.view; if (v.type !== 'trip') return;
  try {
    const t = await API.trip(v.jid);
    if (S.view !== v) return;
    v.trip = t; v.err = null;
    if (first) drawTrip(t, v.dep?.stop?.id);
    render(); refreshVehicles();
    if (first) { const n = document.querySelector('.stops .here') || [...document.querySelectorAll('.stops li:not(.past)')][0]; n?.scrollIntoView({ block: 'start' }); }
  } catch (e) { if (S.view === v) { v.err = e.message; render(); } }
}
function drawTrip(t, hereId) {
  routeLayer.clearLayers();
  const ll = t.geo.length ? t.geo : t.stops.map(s => [s.lat, s.lon]);
  L.polyline(ll, { color: '#fff', weight: 10, opacity: .9 }).addTo(routeLayer);
  L.polyline(ll, { color: t.color, weight: 6 }).addTo(routeLayer);
  arrowsAlong(ll, t.color, { first: 150, every: 700, max: 20 });
  const now = Date.now();
  t.stops.forEach(s => {
    const isHere = s.id === hereId, tm = s.dep || s.arr, past = tm && tm < now;
    const m = L.circleMarker([s.lat, s.lon], { radius: isHere ? 8 : 4.5, color: isHere ? '#fff' : t.color, weight: isHere ? 3 : 2, fillColor: isHere ? t.color : '#fff', fillOpacity: 1, opacity: past ? .5 : 1 }).addTo(routeLayer);
    m.bindTooltip(`${esc(s.name)}${tm ? ' · ' + hhmm(tm) : ''}`, { className: 'lbl', direction: 'top', offset: [0, -6], permanent: isHere });
  });
  // frame: vehicle + upcoming part of the route
  const pts = t.stops.filter(s => !(s.dep || s.arr) || (s.dep || s.arr) > now - 120000).map(s => [s.lat, s.lon]);
  if (t.pos) pts.push([t.pos.lat, t.pos.lon]);
  fit(pts.length > 1 ? pts : ll, 16);
}

/* ---------- places ---------- */
const SYMS = ['⌂', '★', '♥', '⚑', '✚', '♪', '☕', '✎', 'A', 'B'];
const symFor = name => /^home|^heem|^maison|^zuhause/i.test(name) ? '⌂' : (name.trim()[0] || '★').toUpperCase();
// Add / edit a saved place. Step "where": live search, current location or pick on the map. Step "name": name + marker.
function fmtWhen(v) {
  if (!v.when) return 'Leave now';
  const d = v.when, today = new Date(), sameDay = d.toDateString() === today.toDateString();
  return (v.arrive ? 'Arrive ' : 'Leave ') + (sameDay ? '' : pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' ') + hhmm(d);
}
function planLabel(v) { return `${esc(v.origin ? short(v.origin.name) : 'My location')} · ${esc(fmtWhen(v))}`; }
const localDT = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
// trip planner: pick a start (not just your location), a destination, and when to leave or arrive
function openPlanner(seed) {
  const st = { origin: seed.origin || null, dest: seed.dest || null, when: seed.when || null, arrive: !!seed.arrive };
  const dlg = $('#dialog'), c = $('#dlgContent');
  let focusField = !st.dest ? 'dest' : null, results = [], searchT2;
  const close = () => { dlg.hidden = true; c.onclick = null; };
  function draw() {
    const mode = !st.when ? 'now' : st.arrive ? 'arr' : 'dep';
    c.innerHTML = `<h3 id="dlgTitle">Plan a trip</h3>
      <div class="ff"><span class="ff-l">From</span><button type="button" class="ff-v${focusField === 'orig' ? ' act' : ''}" data-f="orig">${st.origin ? esc(short(st.origin.name)) : 'My location'}</button></div>
      <div class="ff"><span class="ff-l">To</span><button type="button" class="ff-v${focusField === 'dest' ? ' act' : ''}" data-f="dest">${st.dest ? esc(short(st.dest.name)) : 'Choose a destination'}</button>
        <button type="button" class="ff-swap" data-swap title="Swap">⇅</button></div>
      ${focusField ? `<input id="ffq" type="text" autocomplete="off" enterkeyhint="search" placeholder="${focusField === 'orig' ? 'Start address, stop or place' : 'Destination address, stop or place'}">
        ${focusField === 'orig' && S.me ? '<div class="acts" style="justify-content:flex-start;margin:6px 0 0"><button type="button" class="btn" data-myloc>Use my location</button></div>' : ''}
        <ul id="ffres" class="pres"></ul>` : ''}
      <label>When</label>
      <div class="seg">${[['now', 'Leave now'], ['dep', 'Depart at'], ['arr', 'Arrive by']].map(([k, n]) => `<button type="button" class="${k === mode ? 'on' : ''}" data-mode="${k}">${n}</button>`).join('')}</div>
      ${mode !== 'now' ? `<input id="ffdt" type="datetime-local" value="${localDT(st.when || new Date(Date.now() + 300000))}">` : ''}
      <div class="acts"><button class="btn" data-d="cancel">Cancel</button><button class="btn pri" data-d="go">Show connections</button></div>`;
    const q = $('#ffq');
    if (q) {
      setTimeout(() => q.focus(), 50);
      q.addEventListener('input', () => {
        clearTimeout(searchT2); const v = q.value.trim(); const ul = $('#ffres');
        if (v.length < 2) { ul.innerHTML = ''; return; }
        searchT2 = setTimeout(async () => {
          try { results = await API.search(v); if ($('#ffq')?.value.trim() !== v) return; const o = here();
            results.sort((a, b) => dist(o, a) - dist(o, b));
            ul.innerHTML = results.length ? results.map((x, i) => `<li><button type="button" data-res="${i}">${esc(x.name)}<small>${x.isStop ? 'Stop' : 'Address / place'}${S.me ? ' · ' + (dist(S.me, x) / 1000).toFixed(1) + ' km' : ''}</small></button></li>`).join('') : '<li class="empty">Nothing found</li>';
          } catch { ul.innerHTML = '<li class="empty">Search unavailable</li>'; }
        }, 300);
      });
    }
  }
  dlg.hidden = false; draw();
  c.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.f) { focusField = focusField === b.dataset.f ? null : b.dataset.f; draw(); return; }
    if (b.hasAttribute('data-swap')) { const o = st.origin; st.origin = st.dest; st.dest = o; focusField = null; draw(); return; }
    if (b.hasAttribute('data-myloc')) { st.origin = null; focusField = null; draw(); return; }
    if (b.dataset.res != null) { const x = results[+b.dataset.res], pt = { name: x.name, lat: x.lat, lon: x.lon, lid: x.lid, isStop: x.isStop, stopRef: x }; if (focusField === 'orig') st.origin = pt; else st.dest = pt; focusField = null; draw(); return; }
    if (b.dataset.mode) { st.when = b.dataset.mode === 'now' ? null : (st.when || new Date(Date.now() + 300000)); st.arrive = b.dataset.mode === 'arr'; draw(); return; }
    if (b.dataset.d === 'cancel') return close();
    if (b.dataset.d === 'go') {
      const dt = $('#ffdt'); if (dt && dt.value) st.when = new Date(dt.value);
      if (!st.dest) { focusField = 'dest'; draw(); toast('Choose where you want to go'); return; }
      close();
      openPlace({ id: 'tmp', temp: true, name: st.dest.name, lat: st.dest.lat, lon: st.dest.lon, lid: st.dest.lid, sym: '•', isStop: st.dest.isStop, stopRef: st.dest.stopRef }, null, { origin: st.origin, when: st.when, arrive: st.arrive });
    }
  };
}
function placeDialog(p, step) {
  const existing = p && p.id && S.places.includes(p) ? p : null;
  const d = existing ? { ...existing, addr: existing.addr || '' } : { name: '', sym: '', ...(p || {}) };
  d.existing = existing;
  step = step || (d.lat == null ? 'where' : 'name');
  const dlg = $('#dialog'), c = $('#dlgContent');
  const close = () => { dlg.hidden = true; c.onclick = null; };
  dlg.hidden = false;
  if (step === 'where') {
    c.innerHTML = `<h3 id="dlgTitle">${existing ? 'Change location' : 'Add a place'}</h3>
      <label for="pwhere">Where is it?</label>
      <input id="pwhere" type="text" placeholder="Address, stop or place" autocomplete="off" enterkeyhint="search">
      <ul id="pres" class="pres"></ul>
      <div class="acts" style="justify-content:flex-start">${S.me ? '<button class="btn" data-d="here">Use my location</button>' : ''}<button class="btn" data-d="pick">Pick on map</button></div>
      <div class="acts"><button class="btn" data-d="cancel">Cancel</button></div>`;
    const inp = $('#pwhere'), ul = $('#pres'); let t, res = [];
    setTimeout(() => inp.focus(), 50);
    inp.addEventListener('input', () => {
      clearTimeout(t); const q = inp.value.trim();
      if (q.length < 2) { ul.innerHTML = ''; return; }
      t = setTimeout(async () => {
        try {
          res = await API.search(q); if (inp.value.trim() !== q) return;
          const o = here(); res.sort((a, b) => dist(o, a) - dist(o, b));
          ul.innerHTML = res.length ? res.map((x, i) => `<li><button type="button" data-res="${i}">${esc(x.name)}<small>${x.isStop ? 'Stop' : 'Address / place'}${S.me ? ' · ' + (dist(S.me, x) / 1000).toFixed(1) + ' km' : ''}</small></button></li>`).join('') : '<li class="empty">Nothing found</li>';
        } catch { ul.innerHTML = '<li class="empty">Search unavailable</li>'; }
      }, 300);
    });
    c.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.res != null) { const x = res[+b.dataset.res]; Object.assign(d, { lat: x.lat, lon: x.lon, addr: x.name, stopId: x.isStop ? x.id : undefined }); if (!d.name) d.name = x.name.split(',').pop().trim(); return placeDialog(d, 'name'); }
      if (b.dataset.d === 'here') { Object.assign(d, { lat: S.me.lat, lon: S.me.lon, addr: 'Where you are now' }); return placeDialog(d, 'name'); }
      if (b.dataset.d === 'pick') { close(); S.pick = d; $('#map').classList.add('picking'); if (sheetIdx > 0) setSheet(0); toast('Tap the map where the place is'); return; }
      if (b.dataset.d === 'cancel') close();
    };
    return;
  }
  let sym = d.sym || '';
  c.innerHTML = `<h3 id="dlgTitle">${existing ? 'Edit place' : 'Save place'}</h3>
    <div class="where"><span>${esc(d.addr || `${(+d.lat).toFixed(5)}, ${(+d.lon).toFixed(5)}`)}</span><button type="button" class="btn" data-d="where">Change</button></div>
    <label for="pname">Name</label><input id="pname" type="text" value="${esc(d.name || '')}" placeholder="Home, Work, Gym…" maxlength="24">
    <div class="quick">${['Home', 'Work', 'School', 'Gym', 'Parents'].map(n => `<button type="button" data-quick="${n}">${n}</button>`).join('')}</div>
    <label>Marker</label><div class="emojis">${SYMS.map(x => `<button type="button" data-sym="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    <div class="acts">${existing ? '<button class="btn warn" data-d="del">Delete</button>' : ''}<button class="btn" data-d="cancel">Cancel</button><button class="btn pri" data-d="ok">Save</button></div>`;
  const nameEl = $('#pname');
  const mark = () => c.querySelectorAll('[data-sym]').forEach(b => b.classList.toggle('on', b.dataset.sym === (sym || symFor(nameEl.value))));
  mark(); nameEl.addEventListener('input', mark);
  setTimeout(() => { nameEl.focus(); nameEl.select(); }, 50);
  c.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.quick) { nameEl.value = b.dataset.quick; mark(); return; }
    if (b.dataset.sym) { sym = b.dataset.sym; mark(); return; }
    const a = b.dataset.d;
    if (a === 'cancel') return close();
    if (a === 'where') { d.name = nameEl.value; d.sym = sym; return placeDialog(d, 'where'); }
    if (a === 'del') { S.places = S.places.filter(x => x !== existing); save('places', S.places); close(); drawPlaces(); goNear(); toast('Place removed'); return; }
    if (a === 'ok') {
      const name = nameEl.value.trim(); if (!name) { nameEl.focus(); return; }
      const fields = { name, sym: sym || symFor(name), lat: +(+d.lat).toFixed(6), lon: +(+d.lon).toFixed(6), addr: d.addr || '' };
      if (d.stopId) fields.stopId = d.stopId; else if (existing) delete existing.stopId;
      let np = existing;
      if (existing) Object.assign(existing, fields); else { np = { id: uid(), ...fields }; S.places.push(np); }
      save('places', S.places); close(); drawPlaces(); render(); toast(`Saved “${name}”`);
      if (S.view.type === 'place' && (S.view.place.temp || S.view.place === np)) openPlace(np);
    }
  };
}

/* ---------- settings ---------- */
function settingsDialog() {
  const dlg = $('#dialog'), c = $('#dlgContent'), freq = frequentCells();
  c.innerHTML = `<h3 id="dlgTitle">Settings</h3>
    <label>Appearance</label>${themePicker()}
    <div class="toggle"><span>Show live vehicles on the map</span><input type="checkbox" id="live" ${S.settings.live ? 'checked' : ''}></div>
    <div class="toggle"><span>Learn places I go to often</span><input type="checkbox" id="learn" ${S.settings.learn ? 'checked' : ''}></div>
    <p>${S.log.length} location points kept on this device only.</p>
    ${freq.length ? '<label>Places you visit often</label>' + freq.slice(0, 5).map(f => `<div class="toggle"><span>${f.dayCount} days · ${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}</span><button class="btn" style="height:36px" data-k="${f.k}">Save</button></div>`).join('') : ''}
    <p style="margin-top:14px">Live data comes from the endpoint the mobiliteit.lu web app uses. It's unofficial and may stop working.</p>
    <div class="acts"><button class="btn warn" data-d="clear">Clear history</button><button class="btn pri" data-d="ok">Done</button></div>`;
  dlg.hidden = false;
  c.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.theme) { setTheme(b.dataset.theme); c.querySelectorAll('[data-theme]').forEach(x => x.classList.toggle('on', x === b)); return; }
    if (b.dataset.k) { saveCell(b.dataset.k, ''); return; }
    if (b.dataset.d === 'clear') { S.log = []; S.dismissed = []; save('log', []); save('dismissed', []); toast('Location history cleared'); settingsDialog(); return; }
    if (b.dataset.d === 'ok') {
      S.settings.live = $('#live').checked; S.settings.learn = $('#learn').checked;
      save('settings', S.settings); dlg.hidden = true; c.onclick = null; refreshVehicles();
    }
  };
}
const THEMES = [['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark']];
function themePicker() {
  const cur = S.settings.theme || 'system';
  return `<div class="themes">${THEMES.map(([k, n]) => `<button type="button" data-theme="${k}" class="${k === cur ? 'on' : ''}"><span class="sw ${k}"><b></b><i></i></span>${n}</button>`).join('')}</div>`;
}
function setTheme(t) { S.settings.theme = t; save('settings', S.settings); applyTheme(); }
function welcomeDialog() { // first start: pick how the app looks
  const dlg = $('#dialog'), c = $('#dlgContent');
  c.innerHTML = `<div class="welcome"><h3 id="dlgTitle">Welcome to Wuld</h3>
    <p>Live buses, trams and trains around you. First, how should the app look?</p>
    ${themePicker()}
    <p style="margin-top:14px">Next, your phone may ask for your location, so Wuld can show what leaves near you.</p>
    <div class="acts"><button class="btn pri wide" data-d="go">Let's go</button></div></div>`;
  dlg.hidden = false;
  if (!S.settings.theme) setTheme('system');
  c.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.theme) { setTheme(b.dataset.theme); c.querySelectorAll('[data-theme]').forEach(x => x.classList.toggle('on', x === b)); return; }
    if (b.dataset.d === 'go') { dlg.hidden = true; c.onclick = null; }
  };
}
function saveCell(k, name) { const c = frequentCells().find(f => f.k === k); if (c) placeDialog({ lat: c.lat, lon: c.lon, addr: 'A spot you visit often', name: name || suggestName(c) }, 'name'); }

/* ---------- search (stops, addresses, places — from mobiliteit.lu) ---------- */
let lastRes = [], routeCache = new Map(); // key -> {at, cons}
$('#searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  // Enter: jump straight to the first result (search first if needed)
  if (!lastRes.length || lastRes.q !== $('#q').value.trim()) await doSearch();
  if (lastRes.length) pickResult(0);
});
let searchT;
$('#q').addEventListener('input', () => { clearTimeout(searchT); if (!$('#q').value.trim()) { showLauncher(); return; } searchT = setTimeout(doSearch, 350); });
$('#q').addEventListener('focus', () => { if (!$('#q').value.trim()) showLauncher(); });
$('#q').addEventListener('blur', () => setTimeout(() => { if (!$('#q').value.trim()) $('#results').hidden = true; }, 200));
function pickResult(i) {
  const x = lastRes[i]; if (!x) return;
  const cached = routeCache.get(routeKey(x));
  $('#results').hidden = true; $('#q').value = ''; $('#q').blur();
  openPlace({ id: 'tmp', temp: true, name: x.name, lat: x.lat, lon: x.lon, lid: x.lid, sym: '•', isStop: x.isStop, stopRef: x }, cached?.cons);
}
const routeKey = x => (x.lid || x.lat + ',' + x.lon) + '|' + cell(here());
function nextHTML(cons) {
  const c = cons.find(c => c.dep > Date.now() - 60000);
  if (!c) return '<span class="nx none">No connection soon</span>';
  const leave = c.legs[0].type === 'JNY' ? c.legs[0].dep : c.dep, m = minsTo(leave);
  const chips = c.legs.filter(l => l.type === 'JNY').map(badge).join('<span class="arr">›</span>');
  return `<span class="nx">${chips}<span class="nxt">${m <= 0 ? 'leave now' : m < 60 ? 'leave in ' + m + ' min' : 'leave ' + hhmm(leave)} · there ${hhmm(c.arr)}</span></span>`;
}
async function fillNext(x, i, q) { // next connection for one result, shown inline
  const k = routeKey(x);
  let hit = routeCache.get(k);
  if (!hit || Date.now() - hit.at > 60000) {
    setBusy(1); try { hit = { at: Date.now(), cons: await API.route(here(), x, 3) }; routeCache.set(k, hit); }
    catch { hit = { at: Date.now(), cons: [] }; } finally { setBusy(-1); }
  }
  if ($('#q').value.trim() !== q) return;
  const slot = document.querySelector(`#results [data-r="${i}"] .nxslot`);
  if (slot) slot.innerHTML = nextHTML(hit.cons);
}
async function doSearch() {
  const q = $('#q').value.trim(), ul = $('#results');
  if (q.length < 2) return;
  ul.hidden = false;
  try {
    const res = await API.search(q);
    if ($('#q').value.trim() !== q) return;
    { const o = here(); const far = x => dist(o, x) > 40000; res.sort((a, b) => far(a) - far(b)); } // abroad last, keep relevance otherwise
    lastRes = res; lastRes.q = q;
    if (!res.length) { ul.innerHTML = '<li class="empty">Nothing found</li>'; return; }
    const near = x => S.me && dist(S.me, x) < 300;
    ul.innerHTML = res.map((x, i) => `<li><button data-r="${i}">${esc(x.name)}<small>${x.isStop ? 'Stop' : 'Place'}${S.me ? ' · ' + (dist(S.me, x) / 1000).toFixed(1) + ' km' : ''}</small>${i < 4 && !near(x) ? '<span class="nxslot"><span class="nx wait">finding next connection…</span></span>' : ''}</button></li>`).join('')
      + `<li class="planrow"><button data-planseed="${esc(res[0] ? JSON.stringify({ name: res[0].name, lat: res[0].lat, lon: res[0].lon, lid: res[0].lid, isStop: res[0].isStop }) : '')}">⚙︎ Plan with a start point or time…</button></li>`;
    ul.onclick = ev => {
      const pb = ev.target.closest('[data-planseed]'); if (pb) { $('#results').hidden = true; let d = null; try { d = pb.dataset.planseed ? JSON.parse(pb.dataset.planseed) : null; } catch {} openPlanner({ dest: d && d.lat ? { ...d, stopRef: d.isStop ? d : null } : (lastRes[0] || null) }); return; }
      const b = ev.target.closest('[data-r]'); if (b) pickResult(+b.dataset.r);
    };
    res.slice(0, 4).forEach((x, i) => { if (!near(x)) fillNext(x, i, q); });
  } catch { ul.innerHTML = '<li class="empty">Search unavailable</li>'; }
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.row != null) {
    const r = rowData[+b.dataset.row]; if (!r) return;
    if (r.t === 'dep') openTrip(r.d);
    else if (r.t === 'conn') openConn(r.c, S.view);
    else if (r.t === 'leg') openTrip({ jid: r.l.jid, line: r.l.line, color: r.l.color, fg: r.l.fg, kind: r.l.kind, direction: r.l.direction });
    return;
  }
  if (b.dataset.stopmode && S.view.type === 'stop') { setStopMode(b.dataset.stopmode); return; }
  if (b.dataset.showline && S.view.type === 'stop') { const v = S.view, k = b.dataset.showline; v.show = v.show || new Set(); v.show.has(k) ? v.show.delete(k) : v.show.add(k); drawStopLines(v); render(); return; }
  if (b.dataset.place) { const p = S.places.find(x => x.id === b.dataset.place); if (S.view.type === 'place' && S.view.place === p) goNear(); else openPlace(p); return; }
  switch (b.dataset.act) {
    case 'back': {
      const f = S.view.from;
      if (f && f.type === 'stop') { setView(f); if (f.lines) drawStopLines(f); }
      else if (f && f.type === 'conn') openConn(f.conn, f.from);
      else if (f && f.type === 'place') { setView(f); showBest(); }
      else if (f && f.type === 'near') goNear();
      else goNear();
      break;
    }
    case 'settings': settingsDialog(); break;
    case 'startconn': startTrip(S.view.conn, S.view.from?.type === 'place' ? S.view.from.place : S.view.from?.type === 'stop' ? S.view.from.stop : null); break;
    case 'startshown': startTrip(S.view.shown, S.view.type === 'place' ? S.view.place : S.view.stop); break;
    case 'endtrip': endTrip(); break;
    case 'routestop': { const st = S.view.stop; openPlace({ id: 'tmp', temp: true, name: st.name, lat: st.lat, lon: st.lon, lid: st.lid, sym: '•', isStop: true, stopRef: st }, S.view.cons); break; }
    case 'geo': S.geoErr = { code: 'slow' }; render(); startGeo(); break;
    case 'addplace': placeDialog(null, 'where'); break;
    case 'savestop': placeDialog({ lat: S.view.stop.lat, lon: S.view.stop.lon, addr: S.view.stop.name, name: S.view.stop.name.split(',').pop().trim(), stopId: S.view.stop.id }, 'name'); break;
    case 'saveplace': { const p = S.view.place; placeDialog({ lat: p.lat, lon: p.lon, addr: p.name, name: p.name === 'Dropped pin' ? '' : p.name.split(',').pop().trim(), stopId: p.isStop ? p.stopRef?.id : undefined }, 'name'); break; }
    case 'editplace': placeDialog(S.view.place, 'name'); break;
    case 'plan': openPlanner({ origin: S.view.origin, dest: S.view.type === 'place' ? S.view.place : S.view.stop, when: S.view.when, arrive: S.view.arrive }); break;
    case 'favroute': toggleFav(S.view); break;
    case 'placedeps': openStop(S.view.place.stopRef); break;
    case 'savecell': saveCell(b.dataset.k, b.dataset.n); break;
    case 'nocell': S.dismissed.push(b.dataset.k); save('dismissed', S.dismissed); render(); break;
  }
});
$('#settingsBtn').addEventListener('click', settingsDialog);
// dev helper: force-load the newest version (keeps saved places, history and the running trip)
async function hardUpdate() {
  toast('Updating…');
  try { const regs = await navigator.serviceWorker?.getRegistrations() || []; await Promise.all(regs.map(r => r.unregister())); } catch {}
  try { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); } catch {}
  location.replace(location.pathname + '?v=' + Date.now());
}
$('#updateBtn').addEventListener('click', hardUpdate);
$('#locateBtn').addEventListener('click', () => { if (!S.me) { toast('Asking for your location…'); startGeo(); return; } goNear(); if (!S.nearAt || dist(S.nearAt, S.me) > 100) loadNear(); });
$('#dialog').addEventListener('click', e => { if (e.target.id === 'dialog') $('#dialog').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#dialog').hidden) $('#dialog').hidden = true; else if (S.view.type !== 'near') goNear(); } });

/* ---------- bottom sheet ---------- */
let sheetIdx = 1;
const snaps = () => [170, Math.round(innerHeight * .46), Math.max(300, innerHeight - 150)];
const sheetHeight = () => snaps()[sheetIdx];
function setSheet(i) { sheetIdx = i; document.documentElement.style.setProperty('--sheet-h', snaps()[i] + 'px'); }
{
  const g = $('#grab'), sh = $('#sheet'); let y0 = null, h0, moved;
  g.addEventListener('pointerdown', e => { y0 = e.clientY; h0 = sh.getBoundingClientRect().height; moved = false; g.setPointerCapture(e.pointerId); sh.classList.add('drag'); });
  g.addEventListener('pointermove', e => { if (y0 == null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 4) moved = true; document.documentElement.style.setProperty('--sheet-h', Math.max(120, Math.min(innerHeight - 100, h0 - dy)) + 'px'); });
  g.addEventListener('pointerup', () => {
    sh.classList.remove('drag'); const h = sh.getBoundingClientRect().height; y0 = null;
    if (!moved) { setSheet(sheetIdx === 2 ? 1 : sheetIdx + 1); return; }
    const s = snaps(); let best = 0; s.forEach((v, i) => { if (Math.abs(v - h) < Math.abs(s[best] - h)) best = i; }); setSheet(best);
  });
  addEventListener('resize', () => setSheet(sheetIdx));
  setSheet(1);
}

/* ---------- refresh loops ---------- */
$('#sheetBody').addEventListener('scroll', () => { lastScroll = Date.now(); }, { passive: true });
setInterval(() => { if (!document.hidden && $('#dialog').hidden && Date.now() - lastScroll > 4000) render(); }, 18000);
setInterval(refreshVehicles, 13000);
setInterval(() => { if (!document.hidden && S.view.type === 'trip') loadTrip(false); }, 13000);
setInterval(() => {
  if (document.hidden) return;
  if (S.view.type === 'near') loadNear();
  else if (S.view.type === 'stop') loadStop(S.view.stop);
}, 45000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (Date.now() - S.depsAt > 30000) loadNear(); refreshVehicles(); } });

/* ---------- active trip: the connection you're taking, pinned on top and tracked live ---------- */
const short = n => String(n || '').replace(/^Luxembourg,\s*/, '');
/* favourite & recent routes (destination + optional custom start), kept on this device */
const ptLite = p => p ? { name: p.name, lat: +(+p.lat).toFixed(6), lon: +(+p.lon).toFixed(6), lid: p.lid, isStop: !!(p.isStop || p.stopId) } : null;
const idOf = p => p ? (p.lid || p.lat.toFixed(4) + ',' + p.lon.toFixed(4)) : 'me';
const routeKeyOf = (origin, dest) => idOf(origin) + '>' + idOf(dest);
function timeAgo(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + 'h ago';
  return Math.round(h / 24) + 'd ago';
}
function isFav(v) { return S.favs.some(f => f.key === routeKeyOf(v.origin, v.place || v.stop)); }
function toggleFav(v) {
  const dest = v.place || v.stop; if (!dest) return;
  const key = routeKeyOf(v.origin, dest);
  const i = S.favs.findIndex(f => f.key === key);
  if (i >= 0) { S.favs.splice(i, 1); toast('Removed from favourites'); }
  else { S.favs.unshift({ key, origin: ptLite(v.origin), to: ptLite(dest), arrive: !!v.arrive }); toast('Saved to favourites'); }
  save('favs', S.favs); render();
}
function recordHistory(v) {
  const dest = v.place || v.stop; if (!dest) return;
  const key = routeKeyOf(v.origin, dest);
  S.hist = S.hist.filter(h => h.key !== key);
  S.hist.unshift({ key, origin: ptLite(v.origin), to: ptLite(dest), t: Date.now() });
  if (S.hist.length > 25) S.hist.length = 25;
  save('hist', S.hist);
}
function openSavedRoute(r) {
  const d = r.to;
  openPlace({ id: 'tmp', temp: true, name: d.name, lat: d.lat, lon: d.lon, lid: d.lid, sym: '•', isStop: d.isStop, stopRef: d.isStop ? d : null }, null, { origin: r.origin, arrive: r.arrive });
}
function routeTitle(r) { return (r.origin ? esc(short(r.origin.name)) + ' → ' : '') + esc(short(r.to.name)); }
// launcher shown when the search box is empty: your favourite and recent routes
function showLauncher() {
  const ul = $('#results');
  if (!S.favs.length && !S.hist.length) { ul.hidden = true; return; }
  let h = '';
  if (S.favs.length) h += '<li class="rsec">★ Favourites</li>' + S.favs.map((f, i) => `<li><button data-fav="${i}"><span class="rt">${routeTitle(f)}</span><small>${f.origin ? 'custom start' : 'from your location'}${f.arrive ? ' · arrive by' : ''}</small></button></li>`).join('');
  if (S.hist.length) h += '<li class="rsec">Recent</li>' + S.hist.slice(0, 8).map((f, i) => `<li><button data-hist="${i}"><span class="rt">${routeTitle(f)}</span><small>${timeAgo(f.t)}</small></button></li>`).join('');
  ul.innerHTML = h; ul.hidden = false;
  ul.onclick = ev => {
    const fb = ev.target.closest('[data-fav]'), hb = ev.target.closest('[data-hist]');
    if (!fb && !hb) return;
    ul.hidden = true; $('#q').value = ''; $('#q').blur();
    openSavedRoute(fb ? S.favs[+fb.dataset.fav] : S.hist[+hb.dataset.hist]);
  };
}
const ptOf = x => ({ id: x.id, name: x.name, lat: x.lat, lon: x.lon });
function loadActive() {
  const a = load('active', null); if (!a) return null;
  const d = x => x ? new Date(x) : null;
  a.legs = a.legs.map(l => ({ ...l, dep: d(l.dep), arr: d(l.arr), dep0: d(l.dep0), arr0: d(l.arr0) }));
  a.dep = d(a.dep); a.arr = d(a.arr);
  return Date.now() - a.arr > 15 * 60000 ? null : a;
}
S.active = loadActive();
const saveActive = () => save('active', S.active);
function startTrip(c, dest) {
  if (!c) return;
  S.active = {
    legs: c.legs.map(l => ({ type: l.type, line: l.line, color: l.color, fg: l.fg, kind: l.kind, direction: l.direction, jid: l.jid, platform: l.platform, walk: l.walk,
      delay: l.delay, from: ptOf(l.from), to: ptOf(l.to), dep: l.dep, arr: l.arr, dep0: l.dep, arr0: l.arr, line_: l.line_ })),
    dep: c.dep, arr: c.arr, chg: c.chg, dest: dest ? { name: dest.name, lat: dest.lat, lon: dest.lon } : null,
  };
  saveActive(); toast('Trip started. Tracking it live.'); openActive(); trackActive();
}
function endTrip() { S.active = null; save('active', null); if (S.view.type === 'active') goNear(); else render(); }
function tripState(a) {
  const now = Date.now(), legs = a.legs;
  const i = legs.findIndex(l => l.arr.getTime() > now);
  if (i < 0) return { done: true };
  const l = legs[i], nextJ = legs.slice(i).find(x => x.type === 'JNY');
  // connection at risk: the next vehicle leaves before you can get there
  let risk = false;
  for (let k = i; k < legs.length - 1; k++) if (legs[k].type === 'JNY') { const n = legs.slice(k + 1).find(x => x.type === 'JNY'); const walkBetween = legs.slice(k + 1, legs.indexOf(n)).reduce((s, w) => s + (w.arr0 - w.dep0), 0); if (n && legs[k].arr.getTime() + walkBetween > n.dep.getTime() + 30000) risk = true; }
  if (l.type === 'JNY') {
    if (now < l.dep) return { i, l, phase: 'wait', text: `${l.line} from ${short(l.from.name)}`, at: l.dep, sub: (l.platform ? 'Platform ' + l.platform + ' · ' : '') + 'towards ' + l.direction, risk };
    return { i, l, phase: 'ride', text: `Get off at ${short(l.to.name)}`, at: l.arr, sub: `On ${l.line} towards ${l.direction}`, risk };
  }
  return { i, l, phase: 'walk', text: nextJ ? `Walk to ${short(nextJ.from.name)}` : `Walk to ${a.dest ? a.dest.name : short(l.to.name)}`,
    at: nextJ ? nextJ.dep : l.arr, sub: nextJ ? `${nextJ.line} leaves ${hhmm(nextJ.dep)}` : `Arrive ${hhmm(l.arr)}`, risk, nextJ };
}
let trackBusy = false;
async function trackActive() { // refresh live times + vehicle position of the legs still ahead
  const a = S.active; if (!a || trackBusy || document.hidden) return;
  const st = tripState(a);
  if (st.done) { if (Date.now() - a.arr > 10 * 60000) endTrip(); else render(); return; }
  trackBusy = true;
  const todo = a.legs.filter(l => l.type === 'JNY' && l.jid && l.arr.getTime() > Date.now() - 60000).slice(0, 2);
  await Promise.all(todo.map(async l => {
    try {
      const t = await API.trip(l.jid);
      const fi = t.stops.findIndex(s => s.id === l.from.id || s.name === l.from.name);
      const ti = t.stops.findIndex((s, k) => k > fi && (s.id === l.to.id || s.name === l.to.name));
      if (fi >= 0) { const s = t.stops[fi]; l.dep = s.dep || s.arr || l.dep; l.delay = Math.round((l.dep - l.dep0) / 60000); }
      if (ti >= 0) { const s = t.stops[ti]; l.arr = s.arr || s.dep || l.arr; l.stopsLeft = t.stops.slice(fi + 1, ti + 1).filter(s => (s.arr || s.dep) > Date.now()).length; }
      l.pos = t.pos;
      // where this vehicle comes from: its route up to your boarding stop (only while you're still waiting for it)
      if (fi >= 0 && Date.now() < l.dep && t.geo.length) {
        const near = (p, from = 0, to = t.geo.length - 1) => { let bi = from, bd = Infinity; for (let k = from; k <= to; k++) { const [la, lo] = t.geo[k], d = (la - p.lat) ** 2 + ((lo - p.lon) * .65) ** 2; if (d < bd) { bd = d; bi = k; } } return bi; };
        const board = near(t.stops[fi]);
        const at = t.pos ? near(t.pos, 0, board) : 0;
        l.cameFrom = t.geo.slice(0, at + 1);   // already travelled
        l.comingTo = t.geo.slice(at, board + 1); // still to come, up to your stop
      } else { delete l.cameFrom; delete l.comingTo; }
    } catch {}
  }));
  // walks follow the leg before them
  a.legs.forEach((l, k) => { if (l.type !== 'JNY' && k > 0) { const prev = a.legs[k - 1]; const dur = l.arr0 - l.dep0; l.dep = prev.arr; l.arr = new Date(prev.arr.getTime() + dur); } });
  a.arr = a.legs[a.legs.length - 1].arr;
  saveActive(); trackBusy = false;
  render(); refreshVehicles();
  if (S.view.type === 'active') drawActive(false);
}
setInterval(trackActive, 25000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) trackActive(); });
function renderActiveCard() {
  const el = $('#activeCard'), a = S.active;
  if (!a || S.view.type === 'active') { el.hidden = true; return; }
  el.hidden = false;
  const st = tripState(a);
  if (st.done) { el.innerHTML = `<span class="ac-txt"><b>Arrived${a.dest ? ' at ' + esc(a.dest.name) : ''}</b><small>Tap to close</small></span>`; el.dataset.done = '1'; return; }
  delete el.dataset.done;
  const m = minsTo(st.at);
  el.classList.toggle('risk', !!st.risk);
  el.innerHTML = `${st.l.type === 'JNY' ? badge(st.l) : st.nextJ ? badge(st.nextJ) : '<span class="walk">walk</span>'}
    <span class="ac-txt"><b>${esc(st.text)}</b><small>${st.risk ? 'Connection at risk · ' : ''}${esc(st.sub)}</small></span>
    <span class="ac-when"><b>${m <= 0 ? 'now' : m < 60 ? m + '′' : hhmm(st.at)}</b><small>${hhmm(st.at)}</small></span>`;
}
$('#activeCard').addEventListener('click', () => { if ($('#activeCard').dataset.done) endTrip(); else openActive(); });
function drawActive(fitIt) {
  const a = S.active; if (!a) return;
  routeLayer.clearLayers();
  const extra = [];
  for (const l of a.legs) { // faded: where your vehicles are coming from (drawn first, so your own route stays on top)
    if (l.type !== 'JNY' || !l.comingTo?.length || Date.now() >= l.dep) continue;
    if (l.cameFrom?.length > 1) L.polyline(l.cameFrom, { color: l.color, weight: 4, opacity: .22, interactive: false }).addTo(routeLayer);
    L.polyline(l.comingTo, { color: l.color, weight: 4, opacity: .95, interactive: false }).addTo(routeLayer);
    arrowsAlong(l.comingTo, l.color, { first: 200, every: 900, max: 6 });
    extra.push(...l.comingTo);
  }
  const pts = drawConn({ legs: a.legs }, a.dest, true);
  if (fitIt) fit(pts.concat(extra.length ? [extra[0]] : [], S.me ? [[S.me.lat, S.me.lon]] : []), 16);
}
function openActive() {
  if (!S.active) return;
  setView({ type: 'active' });
  drawActive(true);
  refreshVehicles();
  if (S.active.legs.some(l => l.type === 'JNY' && !l.comingTo && Date.now() < l.dep)) trackActive().then(() => S.view.type === 'active' && drawActive(true));
}
function renderActive() {
  const a = S.active; if (!a) return '<p class="empty">No trip running.</p>';
  const st = tripState(a);
  const late = Math.round((a.arr - a.legs[a.legs.length - 1].arr0) / 60000);
  let h = `<div class="sh">${back}<div class="grow"><h2>${a.dest ? 'To ' + esc(a.dest.name) : 'Your trip'}</h2>
    <p>Arrive ${hhmm(a.arr)}${late > 0 ? ` <span class="lateTxt">+${late}</span>` : ''} · ${a.chg ? a.chg + ' change' + (a.chg > 1 ? 's' : '') : 'direct'}</p></div>
    <button class="star" data-act="endtrip">End</button></div>`;
  if (st.done) return h + `<div class="now-card"><b>You've arrived.</b></div>`;
  const m = minsTo(st.at);
  h += `<div class="now-card${st.risk ? ' risk' : ''}"><div><b>${esc(st.text)}</b><small>${esc(st.sub)}${st.phase === 'ride' && st.l.stopsLeft ? ` · ${st.l.stopsLeft} stop${st.l.stopsLeft > 1 ? 's' : ''} to go` : ''}</small>
    ${st.risk ? '<small class="warn">Your connection is at risk: the earlier vehicle is late.</small>' : ''}</div><span class="when"><b>${m <= 0 ? 'now' : m < 60 ? m + '<small> min</small>' : hhmm(st.at)}</b></span></div><ul class="legs">`;
  a.legs.forEach((l, k) => {
    const past = k < st.i, cur = k === st.i;
    if (l.type === 'JNY') {
      h += `<li class="jny${past ? ' past' : ''}${cur ? ' cur' : ''}"><div class="dep">${badge(l)}<span><div class="dir">${esc(l.direction)}</div>
        <div class="sub">${hhmm(l.dep)} ${esc(short(l.from.name))}${l.platform ? ' · Pl. ' + esc(l.platform) : ''}${l.delay > 0 ? ` <span class="lateTxt">+${l.delay}</span>` : ''}</div>
        <div class="sub">${hhmm(l.arr)} ${esc(short(l.to.name))}</div></span><span></span></div></li>`;
    } else if (l.walk > 30) h += `<li class="walkleg${past ? ' past' : ''}">Walk ${walkMin(l.walk)} min${l.to.name ? ' to ' + esc(short(l.to.name)) : ''}</li>`;
  });
  return h + '</ul><p class="hint">Live times update every 20 s. The trip stays pinned until you arrive.</p>';
}

/* ---------- self-update: an installed app often resumes for days without restarting ---------- */
const VER_FILES = ['index.html']; // index.html is never cached (by Cloudflare either) and carries the build version
async function fingerprint() {
  const parts = await Promise.all(VER_FILES.map(f => fetch(f, { method: 'HEAD', cache: 'no-store' })
    .then(r => r.ok ? (r.headers.get('etag') || r.headers.get('last-modified') || '') : '').catch(() => '')));
  return parts.every(Boolean) ? parts.join('|') : null; // null = offline / unknown, never reload on that
}
let bootPrint = null, lastCheck = 0;
fingerprint().then(f => { bootPrint = f; lastCheck = Date.now(); });
async function checkUpdate() {
  if (Date.now() - lastCheck < 60000 || !navigator.onLine) return;
  lastCheck = Date.now();
  const f = await fingerprint();
  if (!bootPrint) { bootPrint = f; return; }
  if (f && f !== bootPrint) {
    if (!$('#dialog').hidden) return; // don't wipe a half-filled form; try again later
    try { sessionStorage.setItem('wuld.updated', '1'); } catch {}
    location.reload();
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
addEventListener('focus', checkUpdate);
setInterval(checkUpdate, 30 * 60000);
try { if (sessionStorage.getItem('wuld.updated')) { sessionStorage.removeItem('wuld.updated'); setTimeout(() => toast('Wuld was updated'), 800); } } catch {}

/* ---------- start ---------- */
if (/[?&]v=\d+/.test(location.search)) { history.replaceState(null, '', location.pathname); setTimeout(() => toast('App updated to the newest version'), 600); }
drawPlaces(); render();
if (!load('settings', {}).theme) welcomeDialog();
startGeo();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js?v=__V__').catch(() => {});
}
