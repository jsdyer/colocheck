import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../web/model.mjs';

const seed = JSON.parse(readFileSync(new URL('../web/locations-seed.json', import.meta.url), 'utf8'));
const config = JSON.parse(readFileSync(new URL('../web/config.json', import.meta.url), 'utf8'));
const LOC = M.indexLocations(seed);
const trace = (colo, ip = '203.0.113.9', loc = 'CA') => `fl=123\nh=www.cloudflare.com\nip=${ip}\nts=1763900000.1\nvisit_scheme=https\nuag=x\ncolo=${colo}\nsliver=none\nhttp=http/2\nloc=${loc}\ntls=TLSv1.3\nsni=plaintext\nwarp=off\ngateway=off\nrbi=off\nkex=X25519\n`;

test('trace parsing', () => {
  const t = M.parseTrace(trace('YVR'));
  assert.deepEqual([t.colo, t.ip, t.family, t.loc, t.http, t.warp], ['YVR', '203.0.113.9', '4', 'CA', 'http/2', 'off']);
  assert.equal(M.parseTrace(trace('SEA', '2001:db8::5')).family, '6');
  assert.throws(() => M.parseTrace('<html>nope</html>'), /No data centre/);
});

test('median and distances', () => {
  assert.equal(M.median([30, 10, 20]), 20);
  assert.equal(M.median([10, 20, 30, 40]), 25);
  assert.equal(M.median([]), null);
  const km = M.haversineKm(LOC.get('YVR'), LOC.get('SEA'));
  assert.ok(km > 195 && km < 215, km);
  assert.equal(M.nearestIn(LOC, LOC.get('SEA'), 'CA').iata, 'YVR');
  assert.equal(M.nearestIn(LOC, LOC.get('BOS'), 'CA').iata, 'YUL');
});

test('endpoint summary flags Canadian traffic served from the US', () => {
  const ep = { id: 'v4', label: 'IPv4' };
  const samples = [40, 30, 35].map((ms) => ({ trace: M.parseTrace(trace('SEA')), ms }));
  const s = M.summarizeEndpoint(ep, samples, LOC, 'CA');
  assert.equal(s.crossBorder, true);
  assert.equal(s.city, 'Seattle');
  assert.equal(s.medianMs, 35);
  assert.equal(s.minMs, 30);
  assert.equal(M.summarizeEndpoint(ep, [{ trace: M.parseTrace(trace('YVR')), ms: 5 }], LOC, 'CA').crossBorder, false);
  // A visitor outside Canada landing in the US isn't flagged.
  assert.equal(M.summarizeEndpoint(ep, [{ trace: M.parseTrace(trace('SEA', '198.51.100.1', 'US')), ms: 5 }], LOC, 'CA').crossBorder, false);
  // Unknown colo code: still reported, just without a city.
  assert.equal(M.summarizeEndpoint(ep, [{ trace: M.parseTrace(trace('ZZZ')), ms: 5 }], LOC, 'CA').city, null);
  assert.deepEqual(M.summarizeEndpoint(ep, [{ error: 'timed out' }], LOC, 'CA'), { id: 'v4', label: 'IPv4', status: 'unavailable', error: 'timed out' });
});

test('saved runs keep only a network prefix and merge safely', () => {
  assert.equal(M.maskIp('203.0.113.9'), '203.0.113.0/24');
  assert.equal(M.maskIp('2001:db8:abcd:12::5'), '2001:db8:abcd::/48');
  assert.equal(M.maskIp('2001:db8::5'), '2001:db8:0::/48');
  const r = M.summarizeEndpoint({ id: 'default', label: 'Default' }, [{ trace: M.parseTrace(trace('YVR')), ms: 9 }], LOC, 'CA');
  const run = M.toSavedRun('  Home fibre  ', [r, { id: 'v6', label: 'IPv6', status: 'unavailable' }], new Date('2026-11-23T20:00:00Z'));
  assert.equal(run.label, 'Home fibre');
  assert.ok(!JSON.stringify(run).includes('203.0.113.9'));
  assert.equal(run.results[0].net, '203.0.113.0/24');
  const merged = M.mergeRuns([run], [run, { label: 'Mobile', at: '2026-11-24T00:00:00Z', results: [] }, { bad: true }], 50);
  assert.deepEqual(merged.map((x) => x.label), ['Mobile', 'Home fibre']);
  assert.equal(M.mergeRuns([], Array.from({ length: 60 }, (_, i) => ({ label: `r${i}`, at: new Date(Date.UTC(2026, 0, 1, i)).toISOString(), results: [] })), config.max_saved_runs).length, config.max_saved_runs);
});

test('custom sites become trace endpoints; endpoints beyond the defaults are accepted', () => {
  const eps = M.customEndpoints('https://Example.ca/path\nexample.ca, bad host!, 192.0.2.1, other.example.com', 5);
  assert.deepEqual(eps.map((e) => e.url), ['https://example.ca/cdn-cgi/trace', 'https://other.example.com/cdn-cgi/trace']);
  assert.ok(config.endpoints.every((e) => e.url.endsWith('/cdn-cgi/trace') && e.id && e.label));
  assert.equal(M.customEndpoints(Array.from({ length: 9 }, (_, i) => `s${i}.example.ca`).join('\n'), config.max_custom_hosts).length, config.max_custom_hosts);
});

test('status-page components become locations with countries', () => {
  const list = M.parseStatusComponents({ components: [
    { name: 'Vancouver, BC, Canada - (YVR)', status: 'operational' },
    { name: 'Seattle, WA, United States - (SEA)', status: 'operational' },
    { name: 'Sofia, Bulgaria - (SOF)', status: 'partial_outage' },
    { name: 'North America', status: 'operational' },
  ] });
  assert.deepEqual(list.map((l) => [l.iata, l.city, l.cca2, l.country]), [['YVR', 'Vancouver', 'CA', 'Canada'], ['SEA', 'Seattle', 'US', 'United States'], ['SOF', 'Sofia', null, 'Bulgaria']]);
  const map = M.indexLocations(list);
  assert.equal(map.get('SOF').country, 'Bulgaria');
  assert.ok(config.locations_sources.length >= 2);
});

test('sample exports omit client addresses and retain early foreign responses',()=>{
  const endpoint={id:'a',label:'=unsafe'};
  const observations=[{trace:M.parseTrace(trace('SEA')),ms:21},{trace:M.parseTrace(trace('YVR')),ms:9}];
  const result=M.summarizeEndpoint(endpoint,observations,LOC,'CA');
  assert.equal(result.colo,'YVR');assert.equal(result.crossBorder,true);
  const csv=M.sampleCSV([{...result,observations}],false);
  assert.ok(!csv.includes('203.0.113'));assert.match(csv,/'=unsafe/);
  assert.match(csv,/SEA/);assert.match(csv,/YVR/);
});
test('directory and comparisons include unknown endpoints and missing timings',()=>{
  assert.equal(M.lookup(LOC,'montreal')[0].iata,'YUL');
  const diff=M.compareRuns({results:[{id:'new-endpoint',medianMs:12}]},{results:[{id:'new-endpoint',medianMs:8},{id:'other'}]});
  assert.deepEqual(diff.map(x=>x.delta),[-4,null]);
  const demo=M.exampleResults(config.examples.find(e=>e.id==='switch'),config,LOC);
  assert.deepEqual(demo[0].colos,['YHZ','YUL']);
  assert.equal(demo[0].medianMs,29);
});

test('first request and later medians use one scale and preserve missing replies', () => {
  const observations = [
    {trace:{colo:'YHZ'},ms:47}, {trace:{colo:'YUL'},ms:6},
    {error:'unreadable'}, {trace:{colo:'YUL'},ms:10},
  ];
  const {rows, max, hasLater} = M.timingViews([
    {observations},
    {observations:[{error:'unreadable'}]},
    {observations:[{error:'unreadable'}, {trace:{colo:'YVR'},ms:0}]},
  ]);
  assert.equal(max,47);
  assert.equal(hasLater,true);
  assert.deepEqual(rows[0].all,{value:10,readable:3,total:4,codes:['YHZ','YUL']});
  assert.deepEqual(rows[0].later,{value:8,readable:2,total:3,codes:['YUL']});
  assert.equal(rows[0].first.value,47);
  assert.equal(rows[1].later.total,0);
  assert.equal(rows[2].first.value,null);
  assert.equal(rows[2].later.value,0);
  assert.equal(M.timingViews([{observations:observations.slice(0,1)}]).hasLater,false);
});
