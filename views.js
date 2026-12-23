'use strict';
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
    ${saved ? '' : '<button class="star" data-act="savestop">+ Save</button>'}</div>`;
  if (v.far) h += `<div class="seg wide2"><button class="${mode === 'board' ? 'on' : ''}" data-stopmode="board">Coming up</button><button class="${mode === 'route' ? 'on' : ''}" data-stopmode="route">Route here</button></div>`;

  if (mode === 'route') { // how to get TO this stop
    h += planBar({ origin: v.origin, when: v.when, arrive: v.arrive }) + saveRouteBtn(v);
    const cons = (v.cons || []).filter(c => c.arr > Date.now());
    const w = walkOpt(v.stop);
    h += (w ? `<ul class="deps">${w}</ul>` : '') + (!v.cons ? '<p class="empty">Finding connections…</p>' : cons.length ? `<ul class="deps">${cons.map(connRow).join('')}</ul>` : (w ? '<p class="hint">Close enough to walk.</p>' : '<p class="empty">No connection found.</p>'));
    if (v.shown && (v.cons || []).includes(v.shown)) h += '<div class="acts"><button class="btn pri wide" data-act="startshown">Start this trip</button></div>';
    return h;
  }

  // board: what is coming up and where it goes
  if (v.tram) {
    h += `<div class="tramlegend"><span class="tl full"></span>Every tram${v.tramPartial ? '<span class="tl part"></span>Only some trams go this far' : ''}</div>`;
  } else if (v.lines?.length) {
    v.show = v.show || new Set();
    h += `<div class="sec">Next lines here — tap to show or hide on the map</div><div class="linechips">${v.lines.map(l => {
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
const saveRouteBtn = v => `<button class="savert${isFav(v) ? ' on' : ''}" data-act="favroute">${isFav(v) ? '★ Saved to favourites — tap to remove' : '☆ Save this route to favourites'}</button>`;
function planBar(v) {
  return `<button class="planbar" data-act="plan"><svg viewBox="0 0 24 24"><path d="M12 2v6M12 2l3 3M12 2 9 5"/><circle cx="12" cy="15" r="6"/><path d="M12 12v3l2 1"/></svg><span><b>${planLabel(v)}</b><small>tap to change start or time</small></span><span class="chev">›</span></button>`;
}
function renderPlace(v) {
  const p = v.place;
  let h = `<div class="sh">${back}<div class="grow"><h2>${p.temp ? '' : 'To '}${esc(p.name)}</h2><p>${S.me ? (dist(originPt(v), p) / 1000).toFixed(1) + ' km · ' : ''}${v.arrive ? 'arrive by ' + hhmm(v.when) : v.when ? 'leave ' + hhmm(v.when) : 'leaving now'}</p></div>
    <button class="star" data-act="${p.temp ? 'saveplace' : 'editplace'}">${p.temp ? '+ Save' : 'Edit'}</button></div>` + planBar(v) + saveRouteBtn(v);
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
const platPill = l => l.platform ? `<span class="plpill" style="--c:${esc(l.color)}" title="${l.kind === 'train' ? 'Track' : 'Quai'} ${esc(l.platform)}">${esc(l.platform)}</span> ` : '';
function renderConn(v) {
  const c = v.conn;
  let h = `<div class="sh">${back}<div class="grow"><h2>${hhmm(c.dep)} → ${hhmm(c.arr)}</h2><p>${Math.round((c.arr - c.dep) / 60000)} min · ${c.chg ? c.chg + ' change' + (c.chg > 1 ? 's' : '') : 'direct'}</p></div></div><ul class="legs">`;
  c.legs.forEach((l, li) => {
    const nx = c.legs[li + 1];
    if (l.type === 'JNY') {
      const i = rowData.push({ t: 'leg', l }) - 1;
      h += `<li class="jny"><button class="dep" data-row="${i}">${badge(l)}<span><div class="dir">${esc(l.direction)}</div>
        <div class="sub">${hhmm(l.dep)} ${platPill(l)}${esc(l.from.name)}${l.delay > 0 ? ` <span class="lateTxt">+${l.delay}</span>` : ''}</div>
        <div class="sub">${hhmm(l.arr)} ${esc(l.to.name)}</div></span><span class="when"><small>live ›</small></span></button></li>`;
    } else if (l.walk > 30) {
      h += `<li class="walkleg">Walk ${walkMin(l.walk)} min · ${l.walk} m${l.to.name ? ' to ' + esc(l.to.name) : ''}${nx?.type === 'JNY' && nx.platform ? (nx.kind === 'train' ? ', track ' : ', quai ') + esc(nx.platform) : ''}</li>`;
    }
  });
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
// shift a polyline sideways by a real-world distance (metres, + = right of travel). Metric,
// so it scales with zoom: sub-pixel when zoomed out (lines merge, no coils), clear when zoomed in.
function offsetLine(ll, metres) {
  if (!metres || ll.length < 2) return ll;
  const R = Math.PI / 180, out = [];
  for (let i = 0; i < ll.length; i++) {
    const lat = ll[i][0], mLat = 111320, mLon = 111320 * Math.cos(lat * R);
    const a = ll[Math.max(0, i - 1)], b = ll[Math.min(ll.length - 1, i + 1)];
    let ex = (b[1] - a[1]) * mLon, nn = (b[0] - a[0]) * mLat;      // travel vector (east, north)
    const len = Math.hypot(ex, nn) || 1; ex /= len; nn /= len;
    const rE = nn, rN = -ex;                                       // right-hand normal
    const m = Array.isArray(metres) ? metres[i] : metres;
    out.push([ll[i][0] + (rN * m) / mLat, ll[i][1] + (rE * m) / mLon]);
  }
  return out;
}
function arrowsAlong(ll, color, { first = 120, every = 650, max = 12, faded = false } = {}) {
  if (!ll || ll.length < 2) return;
  let next = first, acc = 0, n = 0;
  for (let k = 1; k < ll.length && n < max; k++) {
    const a = { lat: ll[k - 1][0], lon: ll[k - 1][1] }, b = { lat: ll[k][0], lon: ll[k][1] }, d = dist(a, b);
    while (d > 0 && acc + d >= next && n < max) {
      const f = (next - acc) / d, lat = a.lat + (b.lat - a.lat) * f, lon = a.lon + (b.lon - a.lon) * f;
      const ang = Math.atan2((b.lon - a.lon) * Math.cos(lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI;
      L.marker([lat, lon], { icon: L.divIcon({ className: '', html: `<div class="arw${faded ? ' faded' : ''}" style="--c:${esc(color)};transform:rotate(${ang.toFixed(0)}deg)"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false, zIndexOffset: 300 }).addTo(routeLayer);
      next += every; n++;
    }
    acc += d;
  }
}
function destPin(p) {
  return S.destMarker = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="destm"><span></span></div>', iconSize: [30, 40], iconAnchor: [15, 38] }), zIndexOffset: 900, interactive: false })
    .bindTooltip(esc(p.name), { permanent: true, direction: 'top', offset: [0, -38], className: 'lbl' });
}
// where a train leg really starts/ends: its platform sector (null for buses, or when unknown); asked once per leg
function legPlat(l) {
  if (!l || l.type !== 'JNY' || l.kind === 'bus') return Promise.resolve({});
  return l._plat || (l._plat = Promise.all([[l.from, l.platform], [l.to, l.arrPlatform]].map(([st, pl]) => pl && st.id ? railPlatforms(st).then(p => platPoint(p, pl)) : null))
    .then(([a, z]) => ({ a, z })).catch(() => ({})));
}
function drawConn(c, dest, keep) { // draws a connection (+ destination pin) and returns the points to frame
  if (!keep) routeLayer.clearLayers();
  const pts = [];
  c.legs.forEach((l, i) => {
    if (l.type === 'JNY') {
      let ll = l.line_?.length ? l.line_ : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
      if (l.kind !== 'bus' && ll.length > 2) ll = despur(ll, [l.from, ...(l.stops || []), l.to]);
      const casing = L.polyline(ll, { color: '#fff', weight: 10, opacity: .9 }).addTo(routeLayer);
      const line = L.polyline(ll, { color: l.color, weight: 6 }).addTo(routeLayer);
      if (l.stops?.length > 2) stopArrows(ll, l.stops.slice(1, -1), l.color, { skip: [l.from, l.to] }); // ends have their own markers
      else arrowsAlong(ll, l.color, { first: 80, every: 500 });
      pts.push(...ll);
      const ends = [[l.from, l.dep, l.platform], [l.to, l.arr, l.arrPlatform]].map(([st, t, pl]) => {
        const m = L.circleMarker([st.lat, st.lon], { radius: 6, color: '#fff', weight: 3, fillColor: l.color, fillOpacity: 1 })
          .bindTooltip(`${esc(l.line)} · ${esc(st.name.replace(/^Luxembourg,\s*/, ''))} · ${hhmm(t)}`, { className: 'lbl', direction: pl ? 'left' : 'top', offset: pl ? [-8, 0] : [0, -6], permanent: true }).addTo(routeLayer);
        const pill = pl ? L.marker([st.lat, st.lon], { icon: L.divIcon({ className: '', html: `<div class="platlbl on board" style="background:${esc(l.color)}">${esc(pl)}</div>`, iconSize: [0, 0] }), interactive: false, zIndexOffset: 750 }).addTo(routeLayer) : null;
        return { st, pl, m, pill };
      });
      // trains: start and end on the actual platform sector, once OSM says where it is
      if (l.kind !== 'bus') legPlat(l).then(({ a, z }) => {
        if (!routeLayer.hasLayer(line) || (!a && !z)) return;
        let g = ll;
        if (a) { g = anchorAt(g, a, 120, { start: true }); ends[0].m.setLatLng([a.lat, a.lon]); ends[0].pill.setLatLng([a.lat, a.lon]); }
        if (z) { g = anchorAt(g, z, 120, { end: true }); ends[1].m.setLatLng([z.lat, z.lon]); ends[1].pill.setLatLng([z.lat, z.lon]); }
        casing.setLatLngs(g); line.setLatLngs(g);
      });
    } else if (l.from.lat && l.to.lat) {
      const ll = l.line_?.length > 1 ? l.line_ : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
      const casing = L.polyline(ll, { color: '#fff', weight: 8, opacity: .85, interactive: false }).addTo(routeLayer);
      const dots = L.polyline(ll, { color: '#2f3d39', weight: 5, dashArray: '1 9', lineCap: 'round', interactive: false }).addTo(routeLayer);
      const mins = walkMin(l.walk || dist(l.from, l.to));
      const lbl = L.marker(midOf(ll), { icon: L.divIcon({ className: '', html: `<div class="walklbl">Walk ${mins} min</div>`, iconSize: [0, 0] }), interactive: false, zIndexOffset: 700 });
      if (mins >= 1 && (l.walk || 0) > 40) lbl.addTo(routeLayer);
      pts.push(...ll);
      // a walk: along the real streets to the station, then a direct link for the part inside it to the platform
      const street = l.line_?.length > 1 ? Promise.resolve(l.line_) : walkPath(l);
      street.then(w => {
        if (!routeLayer.hasLayer(dots)) return;
        const pts = w?.length > 1 ? w : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
        casing.setLatLngs(pts); dots.setLatLngs(pts); lbl.setLatLng(midOf(pts));
      });
      const prev = c.legs[i - 1], next = c.legs[i + 1];
      Promise.all([legPlat(prev), legPlat(next)]).then(([p, n]) => {
        const from = p.z || l.from, to = n.a || l.to; // the platform points, when this walk starts/ends at a train
        if (from === l.from && to === l.to) return;
        const inside = (x, y) => L.polyline([[x.lat, x.lon], [y.lat, y.lon]], { color: '#2f3d39', weight: 4, dashArray: '2 7', opacity: .55, lineCap: 'round', interactive: false })
          .bindTooltip('through the station', { className: 'lbl', direction: 'top', sticky: true }).addTo(routeLayer);
        if (to !== l.to) inside(l.to, to);
        if (from !== l.from) inside(from, l.from);
        if (!routeLayer.hasLayer(dots)) return;
        const pl = to !== l.to ? next.platform : from !== l.from ? prev.arrPlatform : '';
        const el = lbl.getElement()?.querySelector('.walklbl');
        if (pl && el) el.textContent = `Walk ${mins} min · ${to !== l.to ? 'to' : 'from'} track ${pl}`;
      });
    }
  });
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
  const now = Date.now(), here = t.stops.find(s => s.id === hereId);
  const isPast = s => (s.dep || s.arr) && (s.dep || s.arr) < now;
  stopArrows(ll, t.stops.filter(isPast), t.color, { faded: true, skip: [here] });
  stopArrows(ll, t.stops.filter(s => !isPast(s)), t.color, { skip: [here] });
  if (here) L.circleMarker([here.lat, here.lon], { radius: 8, color: '#fff', weight: 3, fillColor: t.color, fillOpacity: 1 })
    .bindTooltip(`${esc(here.name)}${here.dep || here.arr ? ' · ' + hhmm(here.dep || here.arr) : ''}`, { className: 'lbl', direction: 'top', offset: [0, -6], permanent: true }).addTo(routeLayer);
  // frame: vehicle + upcoming part of the route
  const pts = t.stops.filter(s => !(s.dep || s.arr) || (s.dep || s.arr) > now - 120000).map(s => [s.lat, s.lon]);
  if (t.pos) pts.push([t.pos.lat, t.pos.lon]);
  fit(pts.length > 1 ? pts : ll, 16);
}
