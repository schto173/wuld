'use strict';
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
  if (S.ride) { if (meMarker) { map.removeLayer(meMarker); meMarker = null; } return; } // riding: the vehicle you're in is you
  const p = S.me;
  if (!meMarker) meMarker = L.marker([p.lat, p.lon], { icon: icon('me', '', 20), interactive: false, zIndexOffset: 1000 }).addTo(map);
  else meMarker.setLatLng([p.lat, p.lon]);
}
function drawPlaces() {
  placeLayer.clearLayers();
  for (const p of S.places) L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="placem"><span>${esc(p.sym)}</span></div>`, iconSize: [34, 34], iconAnchor: [4, 34] }), zIndexOffset: 500 }).on('click', () => openPlace(p)).addTo(placeLayer);
}
/* stops: icon per transport type, size by how busy the stop is */
const MODES = {
  train: { c: '#b5121b', i: '<rect x="6" y="3" width="12" height="13" rx="4"/><path d="M6 10h12M9 20l2-4M15 20l-2-4"/><circle cx="9" cy="13" r=".6"/><circle cx="15" cy="13" r=".6"/>' },
  tram:  { c: TRAM_ORANGE, i: '<rect x="6" y="7" width="12" height="11" rx="3"/><path d="M9 3h6M12 3v4M6 12h12M9 21l1.5-3M15 21l-1.5-3"/>' },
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
function stopIcon(s, sel, quiet) {
  const modes = stopModes(s), z = map.getZoom();
  let size = quiet && !sel ? Math.max(12, Math.round(stopSize(stopScore(s)) * .62)) : stopSize(stopScore(s)) + (sel ? 6 : 0);
  if (s.pCls & 31) size = Math.max(size, z < 13 ? 22 : 24); // train stations never shrink away
  const parts = modes.map(m => `<span style="background:${MODES[m].c}"><svg viewBox="0 0 24 24">${MODES[m].i}</svg></span>`).join('');
  const w = size + (modes.length - 1) * size * .72;
  return L.divIcon({ className: '', html: `<div class="st${sel ? ' sel' : ''}" style="--s:${size}px">${parts}</div>`, iconSize: [w, size], iconAnchor: [w / 2, size / 2] });
}
function drawStops() {
  stopLayer.clearLayers();
  const z = map.getZoom();
  const railOnly = z < 13; // zoomed far out: only train stations, they're the landmarks
  if (z < 9) return;
  const quiet = S.view.type !== 'near'; // a line or route is drawn: other stops stay, a bit quieter
  const b = map.getBounds().pad(.1), sel = S.view.type === 'stop' ? S.view.stop.id : null;
  const minScore = (z >= 15 ? 0 : z === 14 ? 6 : 10) + (quiet && z < 16 ? 6 : 0); // zoomed out: only the busy ones
  const list = [...S.stopCache.values()].filter(s => s.id === sel || (b.contains([s.lat, s.lon]) && ((s.pCls & 31) ? true : !railOnly && stopScore(s) >= minScore)))
    .sort((a, b) => stopScore(a) - stopScore(b)); // busy stops drawn on top
  for (const s of list) {
    const sc = stopScore(s), isSel = s.id === sel;
    const m = L.marker([s.lat, s.lon], { icon: stopIcon(s, isSel, quiet), zIndexOffset: isSel ? 600 : Math.round(sc * 10), title: s.name, opacity: quiet && !isSel ? .6 : 1 }).on('click', () => openStop(s)).addTo(stopLayer);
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
let lastTick = 0;
function tick() {
  const now = performance.now();
  if (vehicles.size > 40 && now - lastTick < 50) { requestAnimationFrame(tick); return; } // many vehicles: ~20 fps is plenty
  lastTick = now;
  let active = false;
  const view = map.getBounds().pad(.2), zoomedOut = map.getZoom() < 13;
  for (const e of vehicles.values()) {
    if (e.done) continue;
    let f = Math.min(1, (now - e.t0) / 9500);
    if (zoomedOut || !view.contains([e.to.lat, e.to.lon])) f = 1; // off screen or zoomed out: just jump, no gliding
    active = true; e.done = f >= 1;
    e.marker.setLatLng([e.from.lat + (e.to.lat - e.from.lat) * f, e.from.lon + (e.to.lon - e.from.lon) * f]);
  }
  if (active) requestAnimationFrame(tick); else ticking = false; // stop spinning rAF when nothing moves
}
function ensureTick() { if (!ticking) { ticking = true; requestAnimationFrame(tick); } }
let radarBusy = false;
const vehFilter = () => Object.assign({ train: true, tram: true, bus: true, busScope: 'near' }, S.settings.veh || {});
const LUX_BOX = L.latLngBounds([49.42, 5.70], [50.20, 6.56]);
// the point "near" means: the stop or place you're looking at, else you, else the map centre
function vehCentre() {
  const v = S.view;
  if (v.type === 'stop') return v.stop;
  if (v.type === 'place') return v.place;
  if (S.me) return S.me;
  const c = map.getCenter(); return { lat: c.lat, lon: c.lng };
}
function vehOk(x, f, z, ctr) {
  if (x.kind === 'train') return f.train;
  if (x.kind === 'tram') return f.tram;
  if (!f.bus) return false;
  const op = x.op || '';
  if (f.busScope === 'city') return /AVL|Ville de Luxembourg|Luxembourg.*Ville/i.test(op);
  if (f.busScope === 'rgtr') return /Régime Général|RGTR|TICE|Chemins de Fer/i.test(op);
  if (f.busScope === 'all') return z >= 12;
  return dist(x.pos, ctr) < 5000;
}
async function refreshVehicles() {
  if (document.hidden || radarBusy || !polite()) return;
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
    setVehicles(shownLines(S.view).filter(l => l.pos).map(l => ({ jid: l.jid, line: l.line, kind: l.kind, direction: l.direction, color: l.color, fg: '#fff', pos: l.pos, mine: true, eta: etaTxt(l) })));
    return;
  }
  if (!S.settings.live || S.view.type === 'conn') { setVehicles([]); return; }
  radarBusy = true;
  try {
    const f = vehFilter(), z = map.getZoom(), ctr = vehCentre();
    const far = z < 13; // zoomed out: the whole country (trains are few); buses only by the chosen scope
    const RAIL = 31 | 256, BUS = 0xffff & ~RAIL;
    const box = (p, km) => L.latLngBounds([p.lat - km / 111, p.lon - km / 72], [p.lat + km / 111, p.lon + km / 72]);
    const asks = [];
    if (far) { // zoomed out: rail and trams for the whole country, buses only as scoped
      if (f.train || f.tram) asks.push(API.radar(LUX_BOX, 150, RAIL));
      if (f.bus) asks.push(API.radar(f.busScope === 'near' || f.busScope === 'all' ? box(ctr, f.busScope === 'all' ? 8 : 5) : LUX_BOX, 250, BUS));
    } else asks.push(API.radar(map.getBounds().pad(.15), z >= 15 ? 150 : 300));
    let list = (await Promise.all(asks)).flat().filter(x => vehOk(x, f, z, ctr));
    const v = S.view;
    if (v.type === 'stop' && v.lines?.length) { // the shown lines' vehicles in their colours, the rest greyed out
      const used = new Set(), mineL = shownLines(v);
      const match = x => mineL.find(l => !used.has(l) && (l.jid === x.jid || (l.line === x.line && l.direction === x.direction && (!l.pos || dist(l.pos, x.pos) < 1500))));
      list = list.map(x => { const l = match(x); if (!l) return v.tram && x.kind === 'tram' ? { ...x, color: TRAM_ORANGE, fg: '#fff', mine: true } : { ...x, dim: true }; used.add(l); return { ...x, color: l.color, fg: '#fff', mine: true, eta: etaTxt(l) }; });
      let moved = false;
      for (const l of used) { const x = list.find(y => y.mine && y.line === l.line && y.direction === l.direction); if (x && l.path && (!l.pos || dist(l.pos, x.pos) > 25)) { placeVehicle(l, x.pos); moved = true; } }
      if (moved && v.mode !== 'route' && S.view === v) drawStopLines(v); // the solid stretch shrinks as the bus approaches
      for (const l of mineL) if (l.pos && !used.has(l)) list.push({ jid: l.jid, line: l.line, kind: l.kind, direction: l.direction, color: l.color, fg: '#fff', pos: l.pos, mine: true, eta: etaTxt(l) });
    }
    if (S.ride) { // the vehicle you're in is where you are, even if the live feed doesn't list it
      const sp = rideSnap(), mine = { jid: S.ride.jid, line: S.ride.line, kind: S.ride.kind, direction: S.ride.direction, color: S.ride.color, fg: S.ride.fg, pos: sp, mine: true };
      list = list.some(x => x.jid === S.ride.jid) ? list.map(x => x.jid === S.ride.jid ? { ...x, ...mine } : x) : [...list, mine];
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
    if (map.getZoom() < 13 || !polite()) return;
    const c = map.getCenter(), ne = map.getBounds().getNorthEast();
    const r = Math.min(4000, Math.round(dist({ lat: c.lat, lon: c.lng }, { lat: ne.lat, lon: ne.lng })));
    try { await API.nearby({ lat: c.lat, lon: c.lng }, r, map.getZoom() >= 15 ? 80 : 200); drawStops(); } catch {}
  }, 400);
});
map.on('zoomend', () => { $('#map').classList.toggle('zlo', map.getZoom() < 15); $('#map').classList.toggle('zvlo', map.getZoom() < 14); });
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
function onFix(pos) { // every GPS fix: position, accuracy, speed → riding check
  const firstFix = !S.me;
  S.me = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
  S.speed = pos.coords.speed != null && pos.coords.speed >= 0 ? pos.coords.speed : null;
  S.geoErr = null; drawMe(); logPosition(S.me);
  if (S.me.acc > 60 && !S.accWarned) { S.accWarned = true; toast(`GPS only good to ±${Math.round(S.me.acc)} m. Set location to precise for your browser.`); }
  if (geoFirst || firstFix) { geoFirst = false; map.setView([S.me.lat, S.me.lon], 16); render(); }
  else if (S.follow && S.view.type === 'near') map.panTo([S.me.lat, S.me.lon]);
  if (!S.nearAt || dist(S.nearAt, S.me) > 150) loadNear();
  noteMotion(S.speed); maybeRide();
}
function startGeo() {
  if (!window.isSecureContext) { S.geoErr = { code: 'insecure' }; loadNear(); return; }
  if (!navigator.geolocation) { S.geoErr = { code: 'unsupported' }; loadNear(); return; }
  if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch);
  const high = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };
  geoWatch = navigator.geolocation.watchPosition(onFix, err => {
    if (S.me && err.code !== 1) return; // brief GPS hiccup: keep the last fix
    S.geoErr = { code: err.code, msg: err.message };
    if (geoFirst) { geoFirst = false; loadNear(); } else render();
  }, high);
  // browsers only deliver a fresh fix when the phone decides to: while moving, ask for one every few seconds
  setInterval(() => { if (!document.hidden && S.me && (S.speed > 2 || S.ride)) navigator.geolocation.getCurrentPosition(onFix, () => {}, { ...high, timeout: 8000 }); }, 4000);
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

// every train station in the country, so they're on the map even zoomed far out (stations.json, built in)
fetch('stations.json').then(r => r.json()).then(list => { for (const s of list) if (!S.stopCache.has(s.id)) S.stopCache.set(s.id, s); drawStops(); }).catch(() => {});
