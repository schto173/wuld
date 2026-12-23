'use strict';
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
  let focusField = !st.dest ? 'dest' : null, results = [], searchT2, nearList = [];
  const close = () => { dlg.hidden = true; c.onclick = null; };
  function draw() {
    const mode = !st.when ? 'now' : st.arrive ? 'arr' : 'dep';
    c.innerHTML = `<h3 id="dlgTitle">Plan a trip</h3>
      <div class="ff"><span class="ff-l">From</span><button type="button" class="ff-v${focusField === 'orig' ? ' act' : ''}" data-f="orig">${st.origin ? esc(short(st.origin.name)) : 'My location'}</button></div>
      <div class="ff"><span class="ff-l">To</span><button type="button" class="ff-v${focusField === 'dest' ? ' act' : ''}" data-f="dest">${st.dest ? esc(short(st.dest.name)) : 'Choose a destination'}</button>
        <button type="button" class="ff-swap" data-swap title="Swap">⇅</button></div>
      ${focusField === 'orig' && S.ride ? `<div class="sec">You're riding ${esc(S.ride.line)} towards ${esc(short(S.ride.direction))}</div><div class="acts" style="justify-content:flex-start;margin:4px 0 6px"><button type="button" class="btn" data-leave>I got off</button></div>` : ''}
      ${focusField === 'orig' && !S.ride && S.me ? `<div class="sec">Riding already? Tap your vehicle</div><ul id="ridelist" class="pres"><li class="empty">Looking for vehicles near you…</li></ul>` : ''}
      ${focusField === 'orig' && S.ride && nextStopOf(S.ride) ? `<div class="pl-saved"><button type="button" class="chip on" data-ride>From next stop: ${esc(short(nextStopOf(S.ride).stop.name))}</button></div>` : ''}
      ${focusField && S.places.length ? `<div class="pl-saved">${S.places.map(p => `<button type="button" class="chip" data-saved="${esc(p.id)}"><span class="em">${esc(p.sym)}</span>${esc(p.name)}</button>`).join('')}</div>` : ''}
      ${focusField ? `<input id="ffq" type="text" autocomplete="off" enterkeyhint="search" placeholder="${focusField === 'orig' ? 'Start address, stop or place' : 'Destination address, stop or place'}">
        ${focusField === 'orig' && S.me ? '<div class="acts" style="justify-content:flex-start;margin:6px 0 0"><button type="button" class="btn" data-myloc>Use my location</button></div>' : ''}
        <ul id="ffres" class="pres"></ul>` : ''}
      <label>When</label>
      <div class="seg">${[['now', 'Leave now'], ['dep', 'Depart at'], ['arr', 'Arrive by']].map(([k, n]) => `<button type="button" class="${k === mode ? 'on' : ''}" data-mode="${k}">${n}</button>`).join('')}</div>
      ${mode !== 'now' ? `<input id="ffdt" type="datetime-local" value="${localDT(st.when || new Date(Date.now() + 300000))}">` : ''}
      <div class="acts"><button class="btn" data-d="cancel">Cancel</button><button class="btn pri" data-d="go">Show connections</button></div>`;
    queueMicrotask(() => { if (focusField === 'orig' && !S.ride) loadRides(); }); // refill the list after every redraw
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
  const loadRides = () => { if (!$('#ridelist')) return; nearbyMoving().then(l => { nearList = l; const ul = $('#ridelist'); if (!ul) return;
    ul.innerHTML = l.length ? l.map((v, i) => `<li><button type="button" data-att="${i}">${esc(v.line)} · ${esc(short(v.direction))}<small>${Math.round(v.d)} m away</small></button></li>`).join('') : '<li class="empty">No vehicle moving right next to you</li>'; }); };
  dlg.hidden = false; draw(); loadRides();
  c.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.f) { focusField = focusField === b.dataset.f ? null : b.dataset.f; draw(); return; }
    if (b.hasAttribute('data-swap')) { const o = st.origin; st.origin = st.dest; st.dest = o; focusField = null; draw(); return; }
    if (b.hasAttribute('data-myloc')) { st.origin = null; focusField = null; draw(); return; }
    if (b.hasAttribute('data-leave')) { leaveRide(); draw(); return; }
    if (b.dataset.att != null) { const v = nearList[+b.dataset.att]; attachRide(v).then(ok => { if (ok) { const n = nextStopOf(S.ride); if (n) st.origin = { name: n.stop.name, lat: n.stop.lat, lon: n.stop.lon }; focusField = null; draw(); } }); return; }
    if (b.hasAttribute('data-ride')) { const n = nextStopOf(S.ride); if (n) st.origin = { name: n.stop.name, lat: n.stop.lat, lon: n.stop.lon }; focusField = null; draw(); return; }
    if (b.dataset.saved) { const p = S.places.find(x => x.id === b.dataset.saved); if (p) { const pt = { name: p.name, lat: p.lat, lon: p.lon, saved: true }; if (focusField === 'orig') st.origin = pt; else st.dest = pt; focusField = null; draw(); } return; }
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
  if (b.dataset.showline && S.view.type === 'stop') { const v = S.view, k = b.dataset.showline; v.show = v.show || new Set(); v.show.has(k) ? v.show.delete(k) : v.show.add(k); v.showCustom = true; drawStopLines(v); render(); refreshVehicles(); for (const l of shownLines(v)) upgrade(v, l); return; }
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
setInterval(refreshVehicles, 18000);
setInterval(() => { if (!document.hidden && polite() && S.view.type === 'trip') loadTrip(false); }, 15000);
setInterval(() => {
  if (document.hidden || !polite()) return;
  if (S.view.type === 'near') loadNear();
  else if (S.view.type === 'stop') loadStop(S.view.stop);
}, 60000);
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
    if (now < l.dep) return { i, l, phase: 'wait', text: `${l.line} from ${short(l.from.name)}`, at: l.dep, sub: (l.platform ? (l.kind === 'train' ? 'Track ' : 'Quai ') + l.platform + ' · ' : '') + 'towards ' + l.direction, risk };
    // the connection: the next vehicle, once you've got off (a walk may sit in between)
    const conn = legs.slice(i + 1).find(x => x.type === 'JNY');
    const off = conn ? conn.dep.getTime() - l.arr.getTime() : null;
    const after = conn ? (conn.platform ? (conn.kind === 'train' ? 'track ' : 'quai ') + conn.platform : '') : '';
    const stopsLeft = l.stopsLeft ?? null;
    const sub = `On ${l.line} towards ${l.direction}` + (stopsLeft != null ? ` · ${stopsLeft} stop${stopsLeft === 1 ? '' : 's'} to go` : '');
    return { i, l, phase: 'ride', text: `Get off at ${short(l.to.name)}`, at: l.arr, sub, risk, conn, off, after, switchAt: conn ? conn.dep : null };
  }
  return { i, l, phase: 'walk', text: nextJ ? `Walk to ${short(nextJ.from.name)}${nextJ.platform ? (nextJ.kind === 'train' ? ', track ' : ', quai ') + nextJ.platform : ''}` : `Walk to ${a.dest ? a.dest.name : short(l.to.name)}`,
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
setInterval(trackActive, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) trackActive(); });
function renderActiveCard() {
  const el = $('#activeCard'), a = S.active;
  if (!a && S.ride && S.view.type !== 'active') { renderRideCard(el); return; }
  if (!a || S.view.type === 'active') { el.hidden = true; delete el.dataset.ride; return; }
  el.hidden = false; delete el.dataset.ride;
  const st = tripState(a);
  if (st.done) { el.innerHTML = `<span class="ac-txt"><b>Arrived${a.dest ? ' at ' + esc(a.dest.name) : ''}</b><small>Tap to close</small></span>`; el.dataset.done = '1'; return; }
  delete el.dataset.done;
  const m = minsTo(st.at);
  el.classList.toggle('risk', !!st.risk);
  el.innerHTML = `${st.l.type === 'JNY' ? badge(st.l) : st.nextJ ? badge(st.nextJ) : '<span class="walk">walk</span>'}
    <span class="ac-txt"><b>${esc(st.text)}</b><small>${st.risk ? 'Connection at risk · ' : ''}${esc(st.conn ? `Then ${st.conn.line} ${st.after ? st.after + ' ' : ''}at ${hhmm(st.conn.dep)}` : st.sub)}</small></span>
    <span class="ac-when"><b>${m <= 0 ? 'now' : m < 60 ? m + '′' : hhmm(st.at)}</b><small>${hhmm(st.at)}</small></span>`;
}
$('#activeCard').addEventListener('click', () => { const el = $('#activeCard'); if (el.dataset.ride) return openPlanner({ origin: nextStopOf(S.ride) ? { name: nextStopOf(S.ride).stop.name, ...nextStopOf(S.ride).stop } : null }); if (el.dataset.done) endTrip(); else openActive(); });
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
  const st = tripState(a);
  if (fitIt && st.phase === 'ride' && st.conn) { // riding: frame the leg you're on and the connection coming to you
    const c = st.conn, cur = st.l.line_?.length ? st.l.line_ : [[st.l.from.lat, st.l.from.lon], [st.l.to.lat, st.l.to.lon]];
    const want = cur.concat(c.pos ? [[c.pos.lat, c.pos.lon]] : [], [[c.from.lat, c.from.lon]], S.me ? [[S.me.lat, S.me.lon]] : []);
    fit(want, 15); return;
  }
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
  if (st.phase === 'ride' && st.conn) {
    const cm = minsTo(st.conn.dep), c = st.conn, wait = Math.round(st.off / 60000);
    h += `<div class="now-card change${st.risk ? ' risk' : ''}"><div><b>Change at ${esc(short(st.l.to.name))}</b>
      <small>Take ${esc(c.line)} towards ${esc(c.direction)}${st.after ? ' · ' + esc(st.after) : ''}</small>
      <small>${wait > 0 ? wait + ' min to change' : 'tight change, go straight over'}${c.delay > 0 ? ` · <span class="lateTxt">+${c.delay} late</span>` : ''}</small>
      ${st.risk ? '<small class="warn">Your connection is at risk: the earlier vehicle is late.</small>' : ''}</div>
      <span class="when"><b>${cm <= 0 ? 'now' : cm < 60 ? cm + '<small> min</small>' : hhmm(c.dep)}</b><small>${hhmm(c.dep)}</small></span></div>`;
  }
  h += `<div class="now-card${st.risk ? ' risk' : ''}"><div><b>${esc(st.text)}</b><small>${esc(st.sub)}</small>
    ${st.risk ? '<small class="warn">Your connection is at risk: the earlier vehicle is late.</small>' : ''}</div><span class="when"><b>${m <= 0 ? 'now' : m < 60 ? m + '<small> min</small>' : hhmm(st.at)}</b></span></div><ul class="legs">`;
  a.legs.forEach((l, k) => {
    const past = k < st.i, cur = k === st.i;
    if (l.type === 'JNY') {
      h += `<li class="jny${past ? ' past' : ''}${cur ? ' cur' : ''}"><div class="dep">${badge(l)}<span><div class="dir">${esc(l.direction)}</div>
        <div class="sub">${hhmm(l.dep)} ${platPill(l)}${esc(short(l.from.name))}${l.delay > 0 ? ` <span class="lateTxt">+${l.delay}</span>` : ''}</div>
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
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

/* ---------- which live vehicles to show ---------- */
const BUS_SCOPES = [['near', 'Near me / selected place', 'within 5 km'], ['city', 'City buses only', 'Luxembourg City network'], ['rgtr', 'Regional (RGTR, TICE)', ''], ['all', 'All buses', 'can get slow']];
function vehPanel() {
  const p = $('#vehPanel'), f = vehFilter();
  p.innerHTML = `<h4>Show live</h4><div class="vk">${[['train', 'Trains'], ['tram', 'Trams'], ['bus', 'Buses']].map(([k, t]) => `<button data-vk="${k}" class="${f[k] ? 'on' : ''}">${t}</button>`).join('')}</div>
    <h4>Buses</h4><div class="vs${f.bus ? '' : ' off'}">${BUS_SCOPES.map(([k, t, sub]) => `<button data-vs="${k}" class="${f.busScope === k ? 'on' : ''}">${t}${sub ? `<br><small style="color:var(--mute)">${sub}</small>` : ''}</button>`).join('')}</div>`;
}
$('#vehBtn').addEventListener('click', e => { e.stopPropagation(); const p = $('#vehPanel'); p.hidden = !p.hidden; if (!p.hidden) vehPanel(); });
$('#vehPanel').addEventListener('click', e => {
  e.stopPropagation();
  const b = e.target.closest('button'); if (!b) return;
  const f = vehFilter();
  if (b.dataset.vk) f[b.dataset.vk] = !f[b.dataset.vk];
  if (b.dataset.vs) f.busScope = b.dataset.vs;
  S.settings.veh = f; save('settings', S.settings); vehPanel(); refreshVehicles();
});
document.addEventListener('click', () => { $('#vehPanel').hidden = true; });
