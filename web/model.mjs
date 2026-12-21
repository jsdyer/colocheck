// Pure logic for Colo Check: parsing /cdn-cgi/trace, timing statistics, location lookup,
// cross-border detection, saved-run storage format. No DOM, no network.

/** Parse Cloudflare's key=value trace text. */
export function parseTrace(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!out.colo || !/^[A-Z]{3}$/.test(out.colo)) throw new Error('No data centre code in the trace');
  return {
    colo: out.colo,
    ip: out.ip || null,
    family: out.ip ? (out.ip.includes(':') ? '6' : '4') : null,
    loc: out.loc || null,
    http: out.http || null,
    tls: out.tls || null,
    warp: out.warp || null,
    ts: out.ts ? Number(out.ts) : null,
  };
}

export function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Split by request position, so a missing first reply never promotes a later one.
 * The shared maximum keeps all three timing views on the same scale.
 */
export function timingViews(results) {
  function metric(attempts) {
    const replies = attempts.filter(s => s.trace && Number.isFinite(s.ms));
    return {
      value: median(replies.map(s => s.ms)),
      readable: replies.length,
      total: attempts.length,
      codes: [...new Set(replies.map(s => s.trace.colo))],
    };
  }
  const rows = results.map(({ observations }) => ({
    all: metric(observations),
    first: metric(observations.slice(0, 1)),
    later: metric(observations.slice(1)),
  }));
  const max = Math.max(1, ...rows.flatMap(row => Object.values(row).map(t => t.value ?? 0)));
  return { rows, max, hasLater: rows.some(row => row.later.total > 0) };
}

const COUNTRY = { Canada: 'CA', 'United States': 'US', Mexico: 'MX', 'United Kingdom': 'GB', Ireland: 'IE', France: 'FR', Germany: 'DE', Netherlands: 'NL', Japan: 'JP', Australia: 'AU', 'New Zealand': 'NZ', Brazil: 'BR', India: 'IN', Singapore: 'SG' };

/**
 * Cloudflare's status page lists each data centre as a component named like
 * "Vancouver, BC, Canada - (YVR)". Turn those into location records (no coordinates).
 */
export function parseStatusComponents(json) {
  const out = [];
  for (const c of json?.components || []) {
    const m = String(c.name || '').match(/^(.+?)\s*-\s*\(([A-Z]{3})\)\s*$/);
    if (!m) continue;
    const parts = m[1].split(',').map((x) => x.trim());
    const country = parts.length > 1 ? parts.at(-1) : null;
    out.push({ iata: m[2], city: parts[0], place: m[1], country, cca2: COUNTRY[country] || null, status: c.status || null });
  }
  return out;
}

/** Locations list → map by IATA code (from Cloudflare's list or the seed). */
export function indexLocations(list) {
  const map = new Map();
  for (const l of Array.isArray(list) ? list : []) {
    if (l && /^[A-Z]{3}$/.test(l.iata)) map.set(l.iata, { iata: l.iata, city: l.city || l.iata, cca2: l.cca2 || null, country: l.country || null, lat: Number(l.lat), lon: Number(l.lon), region: l.region || null });
  }
  return map;
}

export function haversineKm(a, b) {
  const r = (d) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(x));
}

/** Nearest data centre in `country` to a location (used to show "the closest Canadian one is …"). */
export function nearestIn(locations, from, country) {
  let best = null;
  for (const l of locations.values()) {
    if (l.cca2 !== country || !Number.isFinite(l.lat)) continue;
    const d = haversineKm(from, l);
    if (!best || d < best.km) best = { ...l, km: d };
  }
  return best;
}

/**
 * Summarise one endpoint's samples: colo, family, median/min latency, and whether a visitor in
 * `home` was served from abroad.
 */
export function summarizeEndpoint(endpoint, samples, locations, home) {
  const ok = samples.filter((s) => s.trace);
  if (!ok.length) {
    const err = samples.find((s) => s.error)?.error || 'no answer';
    return { id: endpoint.id, label: endpoint.label, status: 'unavailable', error: err };
  }
  const colos = [...new Set(ok.map((s) => s.trace.colo))];
  const t = ok.at(-1).trace;
  const loc = locations.get(t.colo) || null;
  const visitorCountry = t.loc;
  return {
    id: endpoint.id, label: endpoint.label, status: 'ok',
    colo: t.colo, colos, city: loc?.city || null, country: loc?.cca2 || null, countryName: loc?.country || null,
    family: t.family, ip: t.ip, visitorCountry, http: t.http, warp: t.warp,
    medianMs: median(ok.map((s) => s.ms)), minMs: Math.min(...ok.map((s) => s.ms)), samples: ok.length,
    crossBorder: ok.some(({trace})=>trace.loc===home && Boolean(locations.get(trace.colo)?.cca2) && locations.get(trace.colo).cca2!==home),
  };
}

/** Coarsen an IP for saving: IPv4 to /24, IPv6 to /48. */
export function maskIp(ip) {
  if (!ip) return null;
  if (ip.includes(':')) {
    const head = ip.split('::')[0].split(':').filter(Boolean).slice(0, 3);
    while (head.length < 3) head.push('0');
    return `${head.join(':')}::/48`;
  }
  const p = ip.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : null;
}

/** A run reduced for storage: no full IP addresses. */
export function toSavedRun(label, results, at = new Date()) {
  return {
    label: String(label || '').trim().slice(0, 60) || 'Untitled',
    at: at.toISOString(),
    results: results.map((r) => (r.status === 'ok'
      ? { id: r.id, label: r.label, colo: r.colo, city: r.city, country: r.country, family: r.family, net: maskIp(r.ip), colos:r.colos, samples:r.samples, medianMs: r.medianMs, crossBorder: r.crossBorder, visitorCountry: r.visitorCountry }
      : { id: r.id, label: r.label, status: r.status })),
  };
}

export function validRun(r) {
  return r && typeof r.label === 'string' && !Number.isNaN(Date.parse(r.at)) && Array.isArray(r.results)
    && r.results.every((x) => typeof x.id === 'string' && (x.colo === undefined || /^[A-Z]{3}$/.test(x.colo)));
}

/** Merge imported runs with existing ones (dedupe by label+time), newest first, capped. */
export function mergeRuns(existing, incoming, max) {
  const all = [...(incoming || []).filter(validRun), ...(existing || [])];
  const seen = new Set();
  return all.filter((r) => { const k = `${r.label}|${r.at}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}

/** Custom Cloudflare-hosted sites a visitor wants to test. */
export function customEndpoints(text, max) {
  const out = [];
  for (const raw of String(text).split(/[\n,]+/).map((x) => x.trim()).filter(Boolean)) {
    let host;
    try { host = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`).hostname; } catch { continue; }
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) continue;
    const id = `site:${host.toLowerCase()}`;
    if (!out.some((e) => e.id === id)) out.push({ id, label: host.toLowerCase(), url: `https://${host.toLowerCase()}/cdn-cgi/trace`, family: 'auto', custom: true });
  }
  return out.slice(0, max);
}

export function compareRuns(before, after) {
  const a=new Map(before.results.map(r=>[r.id,r])), b=new Map(after.results.map(r=>[r.id,r]));
  return [...new Set([...a.keys(),...b.keys()])].map(id=>{
    const left=a.get(id), right=b.get(id);
    const delta=Number.isFinite(left?.medianMs)&&Number.isFinite(right?.medianMs)
      ? right.medianMs-left.medianMs : null;
    return {label:right?.label||left?.label||id,left,right,delta};
  });
}

export function lookup(locations, query) {
  const fold=s=>String(s).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  const words=fold(query).trim().split(/\s+/);
  return [...locations.values()].filter(l=>{
    const fields=fold([l.iata,l.city,l.cca2,l.country,l.region,l.cca2==='CA'?'Canada':''].join(' '));
    return words.every(w=>fields.includes(w));
  }).sort((a,b)=>Number(b.iata===query.trim().toUpperCase())-Number(a.iata===query.trim().toUpperCase())||a.city.localeCompare(b.city));
}

export function exampleResults(example, config, locations) {
  return config.endpoints.filter(e=>example.readings[e.id]).map(ep=>{
    const observations=example.readings[ep.id].map(([colo,time,family])=>colo
      ? {ms:time,trace:{colo,family:family||ep.family,loc:'CA',http:'http/2',tls:'TLSv1.3'}}
      : {error:'unreadable'});
    return {...summarizeEndpoint(ep,observations,locations,config.home_country),observations};
  });
}

export function sampleCSV(results, simulated) {
  const quote=value=>{
    let s=String(value??'');
    if(/^[=+@\-\t\r]/.test(s))s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  };
  const rows=[['Source','Endpoint','Request','Centre','IP version','Elapsed ms','HTTP','TLS','Error']];
  for(const r of results)r.observations.forEach((s,i)=>rows.push([simulated?'Simulated':'Browser',r.label,i+1,
    s.trace?.colo,s.trace?.family,s.ms?.toFixed(2),s.trace?.http,s.trace?.tls,s.error]));
  return rows.map(row=>row.map(quote).join(',')).join('\r\n');
}
