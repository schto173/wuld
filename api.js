'use strict';
/* ---------- HAFAS mgate client ---------- */
const HCI = {
  url: 'https://cdt.hafas.de/gate',
  base: { lang: 'en', client: { type: 'WEB', id: 'MMILUX', name: 'webapp' }, ver: '1.43', auth: { type: 'AID', aid: 'SkC81GuwuzL4e0' } },
};
let netFails = 0, backoffUntil = 0;
const BACKOFFS = [8000, 20000, 45000, 90000, 180000]; // grows while the endpoint/network is down, resets on success
const polite = () => Date.now() >= backoffUntil; // background loops skip while backed off (user actions never do)
async function hci(meth, req, poly = true) {
  const svc = { meth, req }; if (poly) svc.cfg = { polyEnc: 'GPA' };
  try {
    const r = await fetch(HCI.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...HCI.base, svcReqL: [svc] }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error('HTTP ' + r.status);
    const res = j.svcResL?.[0];
    if (!res || res.err !== 'OK') throw Object.assign(new Error(res?.errTxt || res?.err || 'no data'), { code: res?.err || j.err || 'ERR' });
    netFails = 0; backoffUntil = 0; // reachable again
    return res.res;
  } catch (e) {
    if (!e.code) { netFails++; backoffUntil = Date.now() + BACKOFFS[Math.min(netFails - 1, BACKOFFS.length - 1)]; } // network/transport failure
    throw e;
  }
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
function cleanGeo(ll, stub = 80) { // drop near-duplicate points and back-and-forth spikes (they draw as loops when offset)
  const P = ([a, b]) => ({ lat: a, lon: b });
  let out = [];
  for (const p of ll) if (!out.length || dist(P(out[out.length - 1]), P(p)) > 6) out.push(p);
  for (let pass = 0; pass < 3; pass++) {
    const res = [out[0]];
    for (let k = 1; k < out.length - 1; k++) {
      const a = res[res.length - 1], b = out[k], c = out[k + 1];
      const v1 = [b[0] - a[0], (b[1] - a[1]) * .65], v2 = [c[0] - b[0], (c[1] - b[1]) * .65];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
      if (cos < -.5 && dist(P(a), P(b)) < stub) continue; // sharp reversal over a short stub: skip it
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
const PALETTE = ['#00897b', '#3949ab', '#d81b60', '#6d4c41', '#00838f', '#7b1fa2', '#c62828', '#2e7d32', '#558b2f', '#455a64'];
const TRAM_ORANGE = '#f07d00'; // trams in Luxembourg are orange on every map people know
function product(common, prodX) {
  const p = common.prodL?.[prodX] || {}, ctx = p.prodCtx || {};
  const cls = p.cls || 0;
  const kind = cls && cls <= 16 ? 'train' : cls === 256 ? 'tram' : 'bus';
  let line = String(ctx.line || p.nameS || p.name || '?').trim();
  if (line.length > 6) line = line.slice(0, 6);
  const ico = common.icoL?.[p.icoX] || {};
  let h = 0; for (const c of line) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { line, kind, color: kind === 'tram' ? TRAM_ORANGE : rgb(ico.bg) || (kind === 'train' ? '#b5121b' : PALETTE[h % PALETTE.length]), fg: kind === 'tram' ? '#fff' : rgb(ico.fg) || '#fff', name: String(p.name || '').trim(), op: String(common.opL?.[p.oprX]?.name || '').trim() };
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
  async radar(b, max = 200, prod = 0) { // prod: product-class bitmask filter (0 = everything)
    const now = new Date();
    const r = await hci('JourneyGeoPos', { maxJny: max, ...(prod ? { jnyFltrL: [{ type: 'PROD', mode: 'INC', value: String(prod) }] } : {}), onlyRT: false, date: ymd(now), time: hms(now), rect: { llCrd: toCrd({ lat: b.getSouth(), lon: b.getWest() }), urCrd: toCrd({ lat: b.getNorth(), lon: b.getEast() }) }, perSize: 30000, perStep: 10000, ageOfReport: true, trainPosMode: 'CALC' }, false);
    return (r.jnyL || []).filter(j => j.pos).map(j => ({ jid: j.jid, ...product(r.common, j.prodX), direction: String(j.dirTxt || '').trim(), pos: crd(j.pos) }));
  },
  async search(q) {
    const r = await hci('LocMatch', { input: { loc: { type: 'ALL', name: q + '?' }, maxLoc: 8, field: 'S' } });
    return (r.match?.locL || []).map(parseLoc);
  },
  async route(from, to, n = 4, opt = {}) {
    const when = opt.when || new Date(), frwd = !opt.arrive;
    const loc = p => p.lid ? { type: 'S', lid: p.lid } : { type: 'C', crd: toCrd(p), name: p.name || 'Location' };
    const r = await hci('TripSearch', { getPasslist: true, maxChg: -1, minChgTime: 0, depLocL: [loc(from)], arrLocL: [loc(to)], getPolyline: true, outDate: ymd(when), outTime: hms(when), numF: n, outFrwd: frwd, getPT: true, getIV: false, ushrp: true });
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
          leg.arrPlatform = s.arr.aPltfR?.txt || s.arr.aPltfS?.txt || '';
          leg.stops = (s.jny.stopL || []).map(x => ({ ...parseLoc(c.locL[x.locX] || {}), arr: hTime(con.date, x.aTimeR || x.aTimeS), dep: hTime(con.date, x.dTimeR || x.dTimeS) })).filter(x => x.lat);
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
