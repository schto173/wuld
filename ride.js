'use strict';
/* ---------- riding: are you on a bus, tram or train right now? ----------
   Speed from GPS tells us you're moving (not walking). A live vehicle right where you are, moving with you,
   is the one you're in. Then the app knows your next stop, so planning from here starts at the stop you'll
   reach next, not at a point on the bus. */
let fastSince = 0, rideCheckAt = 0, rideBusy = false, lastSeenAt = 0;
function noteMotion(sp) { if (sp != null && sp > 3.5) fastSince = fastSince || Date.now(); else fastSince = 0; }
function maybeRide() {
  if (!S.me || rideBusy || Date.now() - rideCheckAt < 12000) return;
  if (!S.ride && !(fastSince && Date.now() - fastSince > 20000)) return; // not moving steadily: no vehicle check
  rideCheckAt = Date.now(); rideBusy = true;
  const box = L.latLngBounds([S.me.lat - .0018, S.me.lon - .0028], [S.me.lat + .0018, S.me.lon + .0028]);
  API.radar(box, 80).then(async list => {
    const near = list.filter(v => dist(v.pos, S.me) < (fastSince ? 120 : 45)); // live positions lag by seconds: look a bit wider
    if (S.ride) {
      const same = near.find(v => v.jid === S.ride.jid) || list.find(v => v.jid === S.ride.jid && dist(v.pos, S.me) < 120);
      if (same) { S.ride.pos = same.pos; lastSeenAt = Date.now(); S.ride.lagM = Math.round(dist(same.pos, S.me)); }
      else if (!S.ride.manual && (Date.now() - lastSeenAt > 150000 || (!fastSince && Date.now() - (S.ride.since || 0) > 150000))) { S.ride = null; } // got off
    } else if (near.length && fastSince) {
      const v = near.sort((a, b) => dist(a.pos, S.me) - dist(b.pos, S.me))[0];
      const t = await API.trip(v.jid).catch(() => null);
      if (t?.stops?.length > 1) {
        S.ride = { jid: v.jid, line: v.line, kind: v.kind, direction: v.direction, color: v.color, fg: v.fg, pos: v.pos, since: Date.now(), geo: t.geo.length > 1 ? t.geo : t.stops.map(s => [s.lat, s.lon]), stops: t.stops };
        lastSeenAt = Date.now();
        toast(`You're on ${v.line} towards ${short(v.direction)}`);
      }
    }
    rideBusy = false; renderActiveCard();
  }).catch(() => { rideBusy = false; });
}
// you're on the vehicle, so your place is on its route: the point on the line nearest your GPS fix
function rideSnap() {
  if (!S.ride?.geo || !S.me) return S.me;
  const g = S.ride.geo, k = nearIx(g, S.me);
  let best = [g[k][0], g[k][1]], bd = dist(S.me, { lat: g[k][0], lon: g[k][1] });
  for (const j of [k - 1, k + 1]) if (g[j]) {
    const a = g[Math.min(j, k)], b = g[Math.max(j, k)], e = (b[1] - a[1]) * .65, n = b[0] - a[0], L2 = e * e + n * n || 1;
    const t = Math.max(0, Math.min(1, (((S.me.lon - a[1]) * .65) * e + (S.me.lat - a[0]) * n) / L2));
    const q = [a[0] + n * t, a[1] + (b[1] - a[1]) * t], d = dist(S.me, { lat: q[0], lon: q[1] });
    if (d < bd) { bd = d; best = q; }
  }
  return { lat: best[0], lon: best[1], acc: S.me.acc };
}
// the next stop along the vehicle you're on, and how long until it's there
function nextStopOf(r) {
  if (!r || !S.me || !r.geo) return null;
  const k = nearIx(r.geo, S.me);
  const hit = r.stops.find(s => nearIx(r.geo, s) > k + 3);
  if (!hit) return null;
  return { stop: hit, mins: minsTo(hit.arr || hit.dep) };
}
function renderRideCard(el) {
  const n = nextStopOf(S.ride), r = S.ride;
  el.hidden = false; el.dataset.ride = '1'; delete el.dataset.done;
  el.classList.remove('risk');
  el.innerHTML = `${badge(r)}<span class="ac-txt"><b>On ${esc(r.line)} towards ${esc(short(r.direction))}</b><small>${n ? `Next stop ${esc(short(n.stop.name))} · ${n.mins <= 0 ? 'now' : n.mins + ' min'}` : 'Riding'}</small></span><span class="ac-when"><b>Plan</b><small>from here</small></span>`;
}

/* you tell it which vehicle you're on (e.g. you opened the app while already riding) */
async function attachRide(v) {
  const t = await API.trip(v.jid).catch(() => null);
  if (!t?.stops?.length) { toast('Could not load that vehicle'); return false; }
  S.ride = { jid: v.jid, line: v.line, kind: v.kind, direction: v.direction, color: v.color, fg: v.fg, pos: v.pos, since: Date.now(),
    geo: t.geo.length > 1 ? t.geo : t.stops.map(s => [s.lat, s.lon]), stops: t.stops, manual: true };
  lastSeenAt = Date.now(); drawMe(); renderActiveCard(); refreshVehicles();
  toast(`You're on ${v.line} towards ${short(v.direction)}`);
  return true;
}
function leaveRide() { S.ride = null; drawMe(); renderActiveCard(); refreshVehicles(); }
// the moving vehicles right around you, closest first: pick the one you're in
async function nearbyMoving() {
  // no usable GPS fix? use the middle of the map you're looking at
  const m = S.me ? { lat: S.me.lat, lon: S.me.lon } : (() => { const x = map.getCenter(); return { lat: x.lat, lon: x.lng }; })();
  const c = m, box = L.latLngBounds([c.lat - .009, c.lon - .013], [c.lat + .009, c.lon + .013]);
  const list = await API.radar(box, 150).catch(() => []);
  return list.map(v => ({ ...v, d: dist(v.pos, c) })).sort((a, b) => a.d - b.d).slice(0, 8);
}
