'use strict';
/* ---------- stop view lines ----------
   The next few lines leaving a stop: where each one comes from, where its vehicle is right now,
   and where it goes after the stop.
   - Buses are snapped to real streets: OSM car routing through the bus's own stops. The operator's
     bus shapes are rough (spikes into every stop, long straight cuts across corners), OSM follows the road.
     Each stop-to-stop leg is checked against the operator's distance; if OSM detours (bus-only street),
     the operator's shape is kept.
   - Rail keeps the operator's track shape.
   - Lines that share a street get side-by-side lanes (right of travel), eased in and out — never a jump. */

function etaTxt(l) { const m = minsTo(l.when); return m <= 0 ? 'now' : m + '′'; } // minutes until it's at the stop
const LINE_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#00695c', '#911eb4', '#0fa3b1', '#f032e6', '#9a6324', '#2f7d32', '#800000', '#1a237e', '#827717'];
const DEFAULT_LINES = 4;          // shown on the map without tapping anything
const WIN = { bus: { back: Infinity, fwd: Infinity }, tram: { back: Infinity, fwd: Infinity }, train: { back: Infinity, fwd: Infinity } }; // whole runs, first to last stop
const VEH_REACH_M = 7000;         // extend the approach back to the vehicle if it's at most this far away
const SNAP_EXTRA_M = 1500;        // a window end may grow this much to finish at a station
const LANE_M = 5.5;               // metres between lanes where lines share a street
const lineKey = l => l.line + '|' + l.direction;

/* --- geometry helpers --- */
const PT = a => ({ lat: a[0], lon: a[1] });
function cumOf(ll) { const c = [0]; for (let k = 1; k < ll.length; k++) c.push(c[k - 1] + dist(PT(ll[k - 1]), PT(ll[k]))); return c; }
function nearIx(ll, p, from = 0, to = ll.length - 1) {
  let bi = from, bd = Infinity;
  for (let k = from; k <= to; k++) { const d = (ll[k][0] - p.lat) ** 2 + ((ll[k][1] - p.lon) * .65) ** 2; if (d < bd) { bd = d; bi = k; } }
  return bi;
}
function ixAt(cum, s) { let k = 0; while (k < cum.length - 1 && cum[k] < s) k++; return k; }
function densify(ll, step) {
  const out = [ll[0]];
  for (let k = 1; k < ll.length; k++) {
    const a = ll[k - 1], b = ll[k], n = Math.max(1, Math.ceil(dist(PT(a), PT(b)) / step));
    for (let q = 1; q <= n; q++) out.push([a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n]);
  }
  return out;
}
function smooth(a, r) { // moving average, so lane changes ease in over ~100 m instead of jumping
  const out = new Array(a.length);
  for (let k = 0; k < a.length; k++) { let s = 0, n = 0; for (let q = Math.max(0, k - r); q <= Math.min(a.length - 1, k + r); q++) { s += a[q]; n++; } out[k] = s / n; }
  return out;
}


/* Operator shapes detour into each station's coordinate (the building) and back out to the track or
   street. Cut every such spur to a straight line along the track, with the station projected onto it,
   and trim the angled stub where a line starts or ends at a station. */
function bearingOf(a, b) { return Math.atan2((b[1] - a[1]) * .65, b[0] - a[0]); }
function angDiff(a, b) { let d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; }
function projOn(a, b, p) {
  const ax = a[1] * .65, ay = a[0], bx = b[1] * .65 - ax, by = b[0] - ay, px = p[1] * .65 - ax, py = p[0] - ay;
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / ((bx * bx + by * by) || 1)));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
function despur(ll, stops) {
  let out = ll.slice();
  for (const st of stops) {
    const cum = cumOf(out), s = nearIx(out, st), sp = [st.lat, st.lon];
    let best = null;
    for (let i = s; i >= 0 && cum[s] - cum[i] < 400; i--)
      for (let j = s; j < out.length && cum[j] - cum[i] < 700; j++) {
        if (j - i < 2) continue;
        const path = cum[j] - cum[i], d = dist(PT(out[i]), PT(out[j])), excess = path - d;
        if (excess > 35 && path > 1.4 * d + 25 && (!best || excess > best.excess)) best = { i, j, excess };
      }
    if (best) out = [...out.slice(0, best.i + 1), projOn(out[best.i], out[best.j], sp), ...out.slice(best.j)];
  }
  return trimEnds(out);
}
function trimEnds(ll) {
  const fix = a => {
    const cum = cumOf(a); if (cum.at(-1) < 600) return a;
    const ref = bearingOf(a[ixAt(cum, 220)], a[ixAt(cum, 480)]);
    let k = 0;
    while (k < a.length - 2 && cum[k + 1] < 220 && angDiff(bearingOf(a[k], a[k + 1]), ref) > .7) k++;
    return a.slice(k);
  };
  return fix(fix(ll).reverse()).reverse();
}

/* --- road snapping for buses (cached per stop sequence, so every trip of the line reuses it) --- */
const snapCache = new Map(), snapDone = new Map(); // promise per stop sequence; finished shapes for instant reuse
function snapBus(key, wps, legsM) {
  if (!snapCache.has(key)) snapCache.set(key, (async () => {
    if (wps.length < 2 || wps.length > 95) return null;
    try {
      const coords = wps.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
      const r = await fetch(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${coords}?overview=full&geometries=geojson&continue_straight=true`);
      const j = await r.json(), route = j.routes?.[0];
      if (j.code !== 'Ok' || !route) return null;
      for (let i = 0; i < route.legs.length; i++) if (route.legs[i].distance > (legsM[i] || 0) * 1.5 + 150) return null; // OSM detours: keep the operator's shape
      const g = route.geometry.coordinates.map(([lo, la]) => [la, lo]);
      snapDone.set(key, g); return g;
    } catch { return null; }
  })());
  return snapCache.get(key);
}

/* --- one line: its window of route around this stop --- */
async function prepLine(v, d) {
  const t = await API.trip(d.jid);
  const geo = t.geo.length > 1 ? t.geo : t.stops.map(s => [s.lat, s.lon]);
  const cum = cumOf(geo);
  const stopIx = t.stops.map(s => nearIx(geo, s));
  for (let i = 1; i < stopIx.length; i++) if (stopIx[i] < stopIx[i - 1]) stopIx[i] = stopIx[i - 1]; // keep stops in route order
  const si = t.stops.findIndex(s => s.id === v.stop.id || s.name === v.stop.name);
  const at = si >= 0 ? stopIx[si] : nearIx(geo, v.stop);
  const w = WIN[d.kind] || WIN.bus;
  const vi = t.pos && d.when > Date.now() ? nearIx(geo, t.pos, 0, at) : null;

  // window, then grow each end a little to finish at a station (or shrink to one inside), never mid-track
  let back = at, fwd = at;
  while (back > 0 && cum[at] - cum[back] < w.back) back--;
  while (fwd < geo.length - 1 && cum[fwd] - cum[at] < w.fwd) fwd++;
  if (vi != null && vi < back && cum[at] - cum[vi] <= VEH_REACH_M) back = vi;
  const outB = stopIx.filter(g => g <= back && cum[back] - cum[g] <= SNAP_EXTRA_M), inB = stopIx.filter(g => g > back && g < at);
  back = outB.length ? Math.max(...outB) : inB.length ? Math.min(...inB) : back;
  const outF = stopIx.filter(g => g >= fwd && cum[g] - cum[fwd] <= SNAP_EXTRA_M), inF = stopIx.filter(g => g < fwd && g > at);
  fwd = outF.length ? Math.min(...outF) : inF.length ? Math.max(...inF) : fwd;

  const l = {
    jid: d.jid, line: d.line, kind: d.kind, direction: d.direction, when: d.when, color: v.colorOf.get(d.line),
    pos: t.pos, origin: t.stops[0]?.name || '', stopPt: si >= 0 ? t.stops[si] : v.stop, platform: d.platform || '',
  };
  const track = d.kind !== 'bus' && platPoint(v.plat, d.platform);
  if (track) l.stopPt = track;
  // rail: the operator's track shape. Buses: the street-following shape if we already have it, otherwise
  // the operator's shape with its stop spikes removed now, upgraded once OSM answers (see upgrade()).
  const winStops = t.stops.filter((st, k) => stopIx[k] >= back && stopIx[k] <= fwd);
  l.winStops = winStops;
  if (d.kind !== 'bus') { setPath(l, anchorAt(despur(geo.slice(back, fwd + 1), winStops), track, 120, { start: si === 0, end: si === t.stops.length - 1 })); return l; }
  const wIx = [...new Set([back, ...stopIx.filter(g => g > back && g < fwd), fwd])].sort((a, b) => a - b);
  const wps = wIx.map(g => { const s = t.stops[stopIx.indexOf(g)]; return s ? { lat: s.lat, lon: s.lon } : PT(geo[g]); });
  const legsM = wIx.slice(1).map((g, i) => cum[g] - cum[wIx[i]]);
  const sk = d.line + ':' + wps.map(p => p.lat.toFixed(5) + ',' + p.lon.toFixed(5)).join(';');
  if (snapDone.has(sk)) { setPath(l, snapDone.get(sk)); l.snapped = true; return l; }
  setPath(l, despur(cleanGeo(geo.slice(back, fwd + 1), 150), winStops));
  l.snap = () => snapBus(sk, wps, legsM);
  return l;
}
// put a geometry on a line and work out where the stop and the vehicle sit along it
function setPath(l, ll) {
  l.path = ll; l.cum = cumOf(ll);
  l.iStop = nearIx(ll, l.stopPt);
  l.sStop = l.cum[l.iStop];
  placeVehicle(l, l.pos);
}
function placeVehicle(l, pos) {
  l.pos = pos || l.pos;
  l.sVeh = l.pos && l.when > Date.now() ? l.cum[nearIx(l.path, l.pos, 0, l.iStop)] : null;
}
async function upgrade(v, l) {
  if (!l.snap || l.snapped) return;
  l.snapped = true;
  const g = await l.snap();
  if (!g || S.view !== v) return;
  setPath(l, g);
  if (v.mode !== 'route') drawStopLines(v);
}
/* --- platforms ---
   Buses: each quai is its own stop in the operator's data, so the trip already says where the bus stops.
   Trains: the operator gives the track as text ("3AD", "4 E-H", "12"); OSM knows where each track's stop
   position is. Looked up once per station via Overpass and kept on the phone. */
const platNo = txt => (String(txt || '').match(/^\s*(\d+)/) || [])[1] || '';
const platCache = new Map();
let bundled = null; // tracks of every Luxembourg station, built from OSM into the app (platforms.json)
const bundledPlat = () => bundled || (bundled = fetch('platforms.json').then(r => r.json()).catch(() => { bundled = null; return {}; }));
function railPlatforms(stop) {
  const key = 'plat2.' + stop.id;
  if (!platCache.has(key)) platCache.set(key, (async () => {
    const all = await bundledPlat();
    if (all[stop.id]) return all[stop.id];
    for (const id in all) { const t = Object.values(all[id])[0]; if (t && dist(t, stop) < 500) return all[id]; } // same station, other id
    const kept = load(key, null);
    if (kept && Date.now() - kept.at < 30 * 864e5) return kept.p;
    const q = `[out:json][timeout:15];(node[railway=stop][local_ref](around:500,${stop.lat},${stop.lon});` +
      `way[railway=platform_edge][ref](around:500,${stop.lat},${stop.lon}););out geom tags;`;
    for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
      try {
        const r = await fetch(host + '?data=' + encodeURIComponent(q));
        if (!r.ok) continue;
        const p = parseOverpass(await r.json(), stop);
        save(key, { at: Date.now(), p });
        return p;
      } catch {}
    }
    platCache.delete(key); // try again next time
    return {};
  })());
  return platCache.get(key);
}
function parseOverpass(j, stop) {
  const nodes = {}, edges = {};
  for (const e of j.elements || []) {
    if (e.type === 'node') { const n = platNo(e.tags.local_ref); if (n) (nodes[n] = nodes[n] || []).push([e.lat, e.lon]); }
    else if (e.geometry?.length > 1) { const n = platNo(e.tags.ref); const g = e.geometry.map(q => [q.lat, q.lon]);
      if (n && (!edges[n] || cumOf(g).at(-1) > cumOf(edges[n]).at(-1))) edges[n] = g; }
  }
  const p = {};
  for (const n of new Set([...Object.keys(nodes), ...Object.keys(edges)])) {
    let edge = edges[n] || (nodes[n]?.length > 1 ? nodes[n].slice().sort((a, b) => a[0] - b[0]) : null);
    if (edge && edge[0][0] > edge.at(-1)[0]) edge = edge.slice().reverse(); // sector A is the south end
    const pts = nodes[n] || edge, mid = pts.reduce((a, q) => [a[0] + q[0] / pts.length, a[1] + q[1] / pts.length], [0, 0]);
    if (dist({ lat: mid[0], lon: mid[1] }, stop) < 700) p[n] = { lat: mid[0], lon: mid[1], edge };
  }
  return p;
}

// "3AD", "4 E-H", "12": track 3/4/12; letters name the sectors. A platform takes at most two trains,
// one per half (it can't drive over the other), and sector A is the south end.
function platPoint(plat, txt) {
  const n = platNo(txt), t = plat?.[n];
  if (!t) return null;
  const L_ = String(txt).slice(String(txt).indexOf(n) + n.length).toUpperCase().replace(/[^A-Z]/g, '');
  if (!L_ || !t.edge) return { lat: t.lat, lon: t.lon };
  const lo = L_[0], hi = L_.at(-1);
  const f = lo <= 'B' && hi >= 'F' ? .5 : lo <= 'C' ? .27 : .73;
  const cum = cumOf(t.edge), target = cum.at(-1) * f, k = Math.max(1, ixAt(cum, target)), a = t.edge[k - 1], b = t.edge[k];
  const q = (target - cum[k - 1]) / ((cum[k] - cum[k - 1]) || 1);
  return { lat: a[0] + (b[0] - a[0]) * q, lon: a[1] + (b[1] - a[1]) * q };
}
// make a rail line start, pass or end exactly at its platform, merging into the track ~120 m away
function anchorAt(ll, pt, span = 120, { start = false, end = false } = {}) { // start/end: the run begins/ends at this platform
  if (!pt || ll.length < 2) return ll;
  const cum = cumOf(ll), k = nearIx(ll, pt);
  let a = k, b = k;
  while (a > 0 && cum[k] - cum[a] < span) a--;
  while (b < ll.length - 1 && cum[b] - cum[k] < span) b++;
  const head = start || cum[k] < span * 1.5 ? [] : ll.slice(0, a + 1), tail = end || cum.at(-1) - cum[k] < span * 1.5 ? [] : ll.slice(b);
  return [...head, [pt.lat, pt.lon], ...tail];
}
// an arrow on the line at every stop, pointing the way it runs; tap it to open that stop
function stopArrows(ll, stops, color, { faded = false, skip = [] } = {}) {
  if (!ll || ll.length < 2) return;
  for (const s of stops || []) {
    if (!s?.lat || skip.some(x => x && (x.id === s.id || dist(x, s) < 30))) continue;
    const k = nearIx(ll, s);
    if (dist(PT(ll[k]), s) > 80) continue;
    const a = ll[Math.max(0, k - 2)], b = ll[Math.min(ll.length - 1, k + 2)];
    const ang = Math.atan2((b[1] - a[1]) * Math.cos(b[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI;
    if (s.id) S.stopCache.set(s.id, { ...S.stopCache.get(s.id), ...s });
    L.marker(ll[k], { icon: L.divIcon({ className: '', html: `<div class="arw stp${faded ? ' faded' : ''}" style="--c:${esc(color)};transform:rotate(${ang.toFixed(0)}deg)"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 320, title: s.name })
      .bindTooltip(esc(short(s.name)) + (s.dep || s.arr ? ' · ' + hhmm(s.dep || s.arr) : ''), { className: 'lbl', direction: 'top', offset: [0, -8] })
      .on('click', () => openStop(s)).addTo(routeLayer);
  }
}

const shownLines = v => (v.lines || []).filter(l => v.show?.has(lineKey(l)));

/* --- tram stops: the tram is one line per direction, so draw exactly that — no per-trip lines, no lanes.
   Orange where every tram runs, yellow on the stretch only some trams serve (e.g. to Findel or Stadion). */
const TRAM_PART = '#ffc400';
async function loadTram(v) {
  const trams = v.deps.filter(d => d.kind === 'tram' && !d.cancelled && d.when > Date.now() - 60000).slice(0, 14);
  const trips = (await Promise.all(trams.map(d => API.trip(d.jid).then(t => ({ d, t })).catch(() => null)))).filter(Boolean);
  const dirs = new Map(); // grouped by the next stop after this one = direction of travel
  for (const x of trips) {
    const i = x.t.stops.findIndex(s => s.id === v.stop.id || s.name === v.stop.name);
    const prev = x.t.stops[i - 1]?.name || '', next = x.t.stops[i + 1]?.name || '';
    const key = next || '<' + prev; (dirs.get(key) || dirs.set(key, []).get(key)).push(x);
  }
  v.tramDirs = [...dirs.values()].map(g => {
    const base = g.reduce((a, b) => (cumOf(b.t.geo).at(-1) > cumOf(a.t.geo).at(-1) ? b : a)).t;
    const geo = despur(base.geo.length > 1 ? base.geo : base.stops.map(s => [s.lat, s.lon]), base.stops), cum = cumOf(geo);
    const at = s => cum[nearIx(geo, s)];
    const lo = Math.max(...g.map(x => at(x.t.stops[0]))), hi = Math.min(...g.map(x => at(x.t.stops.at(-1))));
    return { geo, cum, stops: base.stops, lo: Math.min(lo, hi), hi: Math.max(lo, hi) };
  });
  v.tramPartial = v.tramDirs.some(t => t.lo > 30 || t.hi < t.cum.at(-1) - 30);
  // the next trams' vehicles, for live positions and ETAs
  v.lines = trams.map(d => ({ jid: d.jid, line: d.line, kind: 'tram', direction: d.direction, when: d.when, color: TRAM_ORANGE, pos: trips.find(x => x.d === d)?.t.pos }));
  v.show = new Set(v.lines.map(lineKey));
}
function drawTram(v) {
  routeLayer.clearLayers();
  const ds = (v.tramDirs || []).map(t => {
    const D = densify(t.geo, 10), cd = cumOf(D);
    return { t, ll: offsetLine(D, 3), a: ixAt(cd, t.lo), z: ixAt(cd, t.hi) }; // its own side of the track, right of travel
  });
  for (const d of ds) L.polyline(d.ll, { color: '#fff', weight: 8, opacity: .85, interactive: false }).addTo(routeLayer);
  for (const d of ds) L.polyline(d.ll, { color: TRAM_ORANGE, weight: 5, interactive: false }).addTo(routeLayer);
  // the stretches only some trams serve go on top, so the other direction can't hide them
  for (const d of ds) for (const seg of [d.ll.slice(0, d.a + 1), d.ll.slice(d.z)]) if (seg.length > 1) L.polyline(seg, { color: TRAM_PART, weight: 5, interactive: false }).addTo(routeLayer);
  for (const d of ds) stopArrows(d.ll, d.t.stops, TRAM_ORANGE, { skip: [v.stop] });
}

async function loadStopLines(v) {
  if (v.tram !== false && v.deps?.length && v.deps.every(d => d.kind === 'tram')) {
    if (v.linesBusy || (v.linesAt && Date.now() - v.linesAt < 20000)) return;
    v.linesBusy = true;
    try { await loadTram(v); v.tram = true; } finally { v.linesBusy = false; }
    if (S.view !== v) return;
    v.linesAt = Date.now();
    if (v.mode !== 'route') drawTram(v);
    render(); refreshVehicles();
    return;
  }
  if (v.linesBusy || (v.linesAt && Date.now() - v.linesAt < 20000)) return;
  v.linesBusy = true;
  const soon = Date.now() + 90 * 60000, seen = new Map();
  for (const d of [...v.deps].sort((a, b) => a.when - b.when)) {
    if (d.when > soon || d.when < Date.now() - 60000 || d.cancelled) continue;
    if (!seen.has(lineKey(d))) seen.set(lineKey(d), d);
    if (seen.size >= 10) break;
  }
  v.colorOf = v.colorOf || new Map(); // one colour per line number, kept while you look at this stop
  for (const d of seen.values()) if (!v.colorOf.has(d.line)) v.colorOf.set(d.line, d.kind === 'tram' ? TRAM_ORANGE : LINE_COLORS[[...v.colorOf.values()].filter(c => c !== TRAM_ORANGE).length % LINE_COLORS.length]);
  if (!v.plat && [...seen.values()].some(d => d.kind !== 'bus')) v.plat = await railPlatforms(v.stop);
  const lines = await Promise.all([...seen.values()].map(d => prepLine(v, d).catch(() => null)));
  v.linesBusy = false;
  if (S.view !== v) return;
  v.lines = lines.filter(Boolean); v.linesAt = Date.now();
  if (!v.showCustom) v.show = new Set(v.lines.slice(0, DEFAULT_LINES).map(lineKey)); // the next few, by default
  if (v.mode !== 'route') drawStopLines(v);
  render(); refreshVehicles();
  for (const l of shownLines(v)) upgrade(v, l);
}

/* --- lanes: offset only where lines really share a street, by direction --- */
function corridorLanes(lls, side = lls.map((_, i) => i)) {
  const CELL = .00012, key = (la, lo) => Math.floor(la / CELL) + ':' + Math.floor(lo / (CELL / .65));
  const dirs = lls.map(ll => ll.map((p, k) => {
    const a = ll[Math.max(0, k - 2)], b = ll[Math.min(ll.length - 1, k + 2)];
    const e = (b[1] - a[1]) * .65, n = b[0] - a[0], h = Math.hypot(e, n) || 1; return [e / h, n / h];
  }));
  const grid = new Map();
  lls.forEach((ll, i) => ll.forEach((p, k) => { const kk = key(p[0], p[1]); (grid.get(kk) || grid.set(kk, []).get(kk)).push([i, k]); }));
  return lls.map((ll, i) => smooth(ll.map((p, k) => {
    const r = Math.floor(p[0] / CELL), c = Math.floor(p[1] / (CELL / .65)), same = new Set(); let shared = false;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) for (const [j, m] of grid.get((r + dr) + ':' + (c + dc)) || []) {
      if (j === i || same.has(j)) continue;
      if (dist(PT(p), PT(lls[j][m])) > 12) continue;
      const cs = dirs[i][k][0] * dirs[j][m][0] + dirs[i][k][1] * dirs[j][m][1];
      if (cs > .75) { same.add(j); shared = true; } else if (cs < -.75) shared = true;
    }
    if (!shared) return 0;                                    // alone on this street: centred on it
    return ([...same].filter(j => side[j] < side[i] || (side[j] === side[i] && j < i)).length + .5) * LANE_M; // shared: own lane, in platform order
  }), 8));
}

/* --- drawing --- */
function lbl(at, html) { L.marker(at, { icon: L.divIcon({ className: '', html, iconSize: [0, 0] }), interactive: false, zIndexOffset: 500 }).addTo(routeLayer); }
function drawStopLines(v) {
  if (v.tram) return drawTram(v);
  routeLayer.clearLayers();
  const picked = shownLines(v).filter(l => l.path?.length > 1);
  if (!picked.length) return;
  const D = picked.map(l => densify(l.path, 8));
  // lane order follows where each line leaves from: the platform further right (seen in its direction of
  // travel) keeps the outer lane, so lines leaving side by side never cross where they share the track/street
  const side = picked.map((l, i) => {
    const ll = D[i], k = nearIx(ll, l.stopPt), a = ll[Math.max(0, k - 3)], b = ll[Math.min(ll.length - 1, k + 3)];
    const e = (b[1] - a[1]) * .65, n = b[0] - a[0], h = Math.hypot(e, n) || 1;
    const dx = (l.stopPt.lon - v.stop.lon) * .65, dy = l.stopPt.lat - v.stop.lat;
    return (n / h) * dx - (e / h) * dy; // > 0: right of travel
  });
  const offs = corridorLanes(D, side);
  const parts = picked.map((l, i) => {
    const ll = offsetLine(D[i], offs[i]), cum = cumOf(D[i]);
    const iStop = ixAt(cum, l.sStop), iVeh = l.sVeh != null ? Math.min(ixAt(cum, l.sVeh), iStop) : null;
    return { l, ll, iStop, iVeh, approachLen: l.sStop - (l.sVeh ?? 0) };
  });
  // bottom → top: where it has been (faded), the stretch still to cover to you, where it goes from here
  for (const p of parts) {
    const hist = p.iVeh != null ? p.ll.slice(0, p.iVeh + 1) : null;
    if (hist?.length > 1) { L.polyline(hist, { color: p.l.color, weight: 4, opacity: .3, interactive: false }).addTo(routeLayer); stopArrows(hist, p.l.winStops, p.l.color, { faded: true, skip: [v.stop] }); }
  }
  for (const p of parts) {
    const appr = p.ll.slice(p.iVeh ?? 0, p.iStop + 1);
    if (appr.length < 2) continue;
    L.polyline(appr, { color: '#fff', weight: 7, opacity: .7, interactive: false }).addTo(routeLayer);
    L.polyline(appr, { color: p.l.color, weight: 4, opacity: p.iVeh != null ? .95 : .65, interactive: false }).addTo(routeLayer);
    stopArrows(appr, p.l.winStops, p.l.color, { faded: p.iVeh == null, skip: [v.stop, p.l.stopPt] });
  }
  for (const p of parts) {
    const on = p.ll.slice(p.iStop);
    if (on.length < 2) continue;
    L.polyline(on, { color: '#fff', weight: 9, opacity: .9, interactive: false }).addTo(routeLayer);
    L.polyline(on, { color: p.l.color, weight: 5.5, interactive: false }).addTo(routeLayer);
    stopArrows(on, p.l.winStops, p.l.color, { skip: [v.stop, p.l.stopPt] });
    lbl(on[on.length - 1], `<div class="linelbl" style="background:${esc(p.l.color)}">${esc(p.l.line)} → ${esc(short(p.l.direction))}</div>`);
  }
  drawPlatforms(v, picked);
  for (const p of parts) if (p.ll.length > 1 && p.iStop > 0 && cumOf(p.ll.slice(0, p.iStop + 1)).pop() > 400)
    lbl(p.ll[0], `<div class="originlbl" style="--c:${esc(p.l.color)}">${esc(p.l.line)} from ${esc(short(p.l.origin))}</div>`);
}

// a numbered pill on each platform/quai: in the line's colour where a shown line leaves from, grey otherwise
function drawPlatforms(v, picked) {
  const spots = new Map(); // number → {at, colors}
  const put = (n, at, color) => { if (!n || !at) return; const x = spots.get(n) || spots.set(n, { at, colors: [] }).get(n); if (color && !x.colors.includes(color)) x.colors.push(color); };
  for (const l of picked) put(l.kind === 'bus' ? platNo(l.platform) || l.platform : l.platform, l.kind === 'bus' ? l.stopPt : platPoint(v.plat, l.platform), l.color);
  const used = new Set([...spots.keys()].map(platNo));
  for (const n in v.plat || {}) if (!used.has(n)) put(n, v.plat[n]);
  for (const l of v.lines || []) if (l.kind === 'bus' && l.platform && !used.has(platNo(l.platform))) put(platNo(l.platform) || l.platform, l.stopPt);
  if (spots.size < 2) return; // a plain stop: nothing to tell apart
  for (const [n, x] of spots) {
    const c = x.colors, bg = !c.length ? '' : c.length === 1 ? c[0] : `linear-gradient(90deg,${c.map((k, i) => `${k} ${i * 100 / c.length}% ${(i + 1) * 100 / c.length}%`).join(',')})`;
    L.marker([x.at.lat, x.at.lon], { icon: L.divIcon({ className: '', html: `<div class="platlbl${c.length ? ' on' : ''}"${c.length ? ` style="background:${esc(bg)}"` : ''}>${esc(n)}</div>`, iconSize: [0, 0] }), interactive: false, zIndexOffset: c.length ? 700 : 400 }).addTo(routeLayer);
  }
}
