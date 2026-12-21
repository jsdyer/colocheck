import * as M from './model.mjs';

const STORE = 'coolcode:colocheck:runs';
const $ = (s) => document.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const FLAG = (cc) => (cc && /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...cc].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');
const ms = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)} ms`);

let config, locations, results = [], demo=null, running=null, measuredAt=null, limit=20;

async function sample(url, timeout, signal) {
  const t0 = performance.now();
  try {
    const res = await fetch(`${url}?t=${Date.now()}-${Math.random().toString(36).slice(2)}`, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal,AbortSignal.timeout(timeout)]) });
    const text = await res.text();
    const elapsed = performance.now() - t0;
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return { trace: M.parseTrace(text), ms: elapsed };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'timed out' : e instanceof TypeError ? 'unreadable' : e.message };
  }
}

function controls(){
  $('#run').disabled=Boolean(running);
  $('#stop').hidden=!running;
  $('#samples').disabled=Boolean(running);
  $('#custom').disabled=Boolean(running);
  for(const button of $('#examples').children)button.disabled=Boolean(running);
  $('#save-form').hidden=Boolean(demo||running)||!results.length;
  $('#reveal-wrap').hidden=Boolean(demo);
  $('#csv').disabled=Boolean(running)||!results.length;
}

async function run(){
  if(running)return;
  history.replaceState(null,'',location.pathname);
  timingWindow='all';
  demo=null;measuredAt=new Date();running=new AbortController();
  const endpoints=[...config.endpoints,...M.customEndpoints($('#custom').value,config.max_custom_hosts)];
  const count=Number($('#samples').value);
  results=[];$('#result').hidden=false;$('#reveal').checked=false;
  $('#result-title').textContent='Live check · '+measuredAt.toLocaleString('en-CA');
  controls();render();
  const signal=running.signal;
  for(const [i,ep] of endpoints.entries()){
    const observations=[];
    for(let n=0;n<count && !signal.aborted;n++){
      $('#status').textContent='Address '+(i+1)+' of '+endpoints.length+' · '+ep.label+' · request '+(n+1)+' of '+count;
      const reply=await sample(ep.url,config.timeout_ms,signal);
      if(signal.aborted)break;
      observations.push(reply);
      if(reply.error&&n===0)break;
    }
    if(observations.length)results.push({...M.summarizeEndpoint(ep,observations,locations,config.home_country),observations});
    render();
    if(signal.aborted)break;
  }
  $('#status').textContent=(signal.aborted?'Stopped. Partial results only. ':'Checked '+new Date().toLocaleTimeString('en-CA')+' · ')+results.length+(results.length===1?' address tested.':' addresses tested.');
  if(signal.aborted)$('#result-title').textContent+=' · partial';
  running=null;controls();
  if(!results.length)$('#verdict').textContent='Stopped before a reply was recorded.';
}
$('#stop').onclick=()=>running?.abort();
$('#reveal').onchange=()=>render();

function showExample(item,focus=true){
  timingWindow='all';
  demo=item;measuredAt=null;$('#reveal').checked=false;
  results=M.exampleResults(item,config,locations);
  $('#result-title').textContent='Simulated run · '+item.title;
  $('#status').textContent='Illustrative results only. These timings and locations are invented. No test requests were sent.';
  $('#result').hidden=false;controls();render();
  if(focus)$('#result').focus();
}
let timingWindow='all';
const timingButtons=document.querySelectorAll('#result [data-window]');
for(const button of timingButtons)button.onclick=()=>{
  timingWindow=button.dataset.window;
  timings();
};
function timings(){
  const {rows,max,hasLater}=M.timingViews(results);
  const labels={
    all:'Median of all readable replies.',
    first:'First request only. The browser may reuse an existing connection.',
    later:'Median from request 2 onward. A change can reflect connection reuse, congestion or a different centre.',
  };
  for(const button of timingButtons){
    button.disabled=button.dataset.window==='later'&&!hasLater;
    button.setAttribute('aria-pressed',String(button.dataset.window===timingWindow));
  }
  $('#timing-note').textContent=labels[timingWindow]+
    (results.length?' · Scale 0–'+ms(max):'')+
    (!hasLater&&results.length?' · Later replies need a second request.':'');
  const open=new Set([...document.querySelectorAll('#timings details[open]')].map(d=>d.dataset.id));
  $('#timings').replaceChildren(...results.map((r,i)=>{
    const details=h('details',{'data-id':r.id,open:open.has(r.id)});
    const metric=rows[i][timingWindow];
    const bar=h('span',{class:'bar-fill'});
    bar.style.width=((metric.value??0)/max*100)+'%';
    const codes=metric.codes.join(' / ')||(metric.total?'No readable reply':'No later request');
    const count=metric.total?' · '+metric.readable+' of '+metric.total+' readable':'';
    const range=timingWindow==='all'&&r.samples
      ?' · range '+ms(r.minMs)+' to '+ms(Math.max(...r.observations.filter(s=>s.trace).map(s=>s.ms))):'';
    details.append(h('summary',{},
      h('span',{class:'bar-title'},h('strong',{},r.label),h('b',{},ms(metric.value))),
      h('span',{class:'bar-track','aria-hidden':'true'},bar),
      h('span',{class:'muted'},codes+count+range+
        (metric.codes.length>1?' · centre changed during this run':''))));
    const list=h('ol',{'aria-label':'All requests for '+r.label});
    for(const [index,s] of r.observations.entries()){
      const t=s.trace,place=locations.get(t?.colo);
      const included=timingWindow==='all'||(timingWindow==='first'?index===0:index>0);
      list.append(h('li',{class:included?'included':null},
        t?[ms(s.ms),t.colo,place?.city,t.family&&'IPv'+t.family,t.http,t.tls,t.loc&&'client country '+t.loc].filter(Boolean).join(' · '):s.error));
    }
    details.append(list);return details;
  }));
}
function compareFamilies(){
  const a=results.find(r=>r.id==='v4'),b=results.find(r=>r.id==='v6');
  if(!a||!b)return running?'Waiting for both address families.':'Both fixed addresses are needed for a comparison.';
  if(a.status!=='ok'||b.status!=='ok')return 'No paired timing. At least one fixed address gave no readable reply. Browser restrictions, filtering or connectivity can explain a missing result.';
  if(a.family!=='4'||b.family!=='6')return 'The reported client address families do not match the fixed destinations. Check for a proxy or VPN before comparing IPv4 with IPv6.';
  const d=Math.round(b.medianMs-a.medianMs);
  return 'IPv4 reached '+a.colos.join(' / ')+' and IPv6 reached '+b.colos.join(' / ')+'. '+
    (d===0?'The medians differ by less than half a millisecond.':(d>0?'IPv4':'IPv6')+' had the shorter median by '+ms(Math.abs(d))+'.')+
    ' These are separate destinations. Repeat the check before attributing a difference to the protocol.';
}
function directory(){
  const rows=M.lookup(locations,$('#lookup').value);
  $('#matches').textContent=rows.length+' locations matched · '+Math.min(limit,rows.length)+' shown';
  $('#directory').replaceChildren(...rows.slice(0,limit).map(r=>h('li',{},h('strong',{},r.iata),' · '+[r.city,r.country||r.cca2].filter(Boolean).join(', '))));
  $('#more').hidden=limit>=rows.length;
}
$('#lookup').oninput=()=>{limit=20;directory();};
$('#more').onclick=()=>{limit+=20;directory();};

function render() {
  const ok = results.filter((r) => r.status === 'ok');
  const main = ok.find((r) => r.id === 'default') || ok[0];
  const v = $('#verdict');
  if(main){
    v.replaceChildren(h('span',{class:'big'},FLAG(main.country)+' '+main.colo),
      (demo?'Illustration · ':'')+main.label+' last answered from '+(main.city||main.colo)+(main.country?', '+main.country:'')+
      (main.family?' over IPv'+main.family:'')+'. The median for that address was '+ms(main.medianMs)+'.');
    for(const r of ok.filter(r=>r.crossBorder)){
      const abroad=[...new Set(r.observations.map(s=>s.trace).filter(t=>t?.loc===config.home_country).map(t=>locations.get(t.colo)).filter(l=>l?.cca2&&l.cca2!==config.home_country).map(l=>l.city))];
      v.append(h('strong',{class:'warn'},' '+r.label+' reached '+abroad.join(', ')+', outside '+(config.home_country==='CA'?'Canada':config.home_country)+'.'));
    }
  }else v.textContent=results.length?'No readable replies yet. Try another connection or check the individual errors.':'Waiting for the first reply…';
  $('#comparison').textContent=(demo?demo.note+' ':'')+compareFamilies();
  timings();
  $('#table').replaceChildren(
    h('thead', {}, h('tr', {}, ...['Address', 'Data centre', 'Over', 'Median', 'Fastest', 'Client address'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, ...results.map((r) => (r.status === 'ok'
      ? h('tr', { class: r.crossBorder ? 'cross' : null },
        h('td', {}, r.label),
        h('td', {}, `${FLAG(r.country)} ${r.colo}`, r.city ? h('span', { class: 'muted' }, ` ${r.city}`) : null, r.colos.length > 1 ? h('span', { class: 'muted' }, ` (also ${r.colos.filter((c) => c !== r.colo).join(', ')})`) : null),
        h('td', {}, r.family?`IPv${r.family}`:'Unknown', r.http ? h('span', { class: 'muted' }, ` · ${r.http}`) : null),
        h('td', {}, ms(r.medianMs)), h('td', {}, ms(r.minMs)), h('td', { class: 'ip' }, ($('#reveal').checked?r.ip:M.maskIp(r.ip)) || '—'))
      : h('tr', { class: 'na' }, h('td', {}, r.label), h('td', { colspan: '5' }, r.error === 'unreadable' ? 'No readable answer: unreachable from this network, or the site doesn’t let other pages read it' : `Unavailable: ${r.error}`))))));
  const v6 = results.find((r) => r.id === 'v6');
  $('#footnote').textContent = [
    v6 && v6.status !== 'ok' ? 'The IPv6 result is inconclusive. Browser access rules can also prevent a reply.' : '',
    main?.visitorCountry ? `Last client country on the summary endpoint is ${main.visitorCountry}.` : '',
    main?.warp && main.warp !== 'off' ? `WARP: ${main.warp}.` : '',
  ].filter(Boolean).join(' ');
}

function loadRuns() { try { const v = JSON.parse(localStorage.getItem(STORE) || '[]'); return Array.isArray(v) ? v.filter(M.validRun) : []; } catch { return []; } }
function saveRuns(runs) { try { localStorage.setItem(STORE, JSON.stringify(runs));return true; } catch { $('#status').textContent='This browser could not update saved runs. Check available local storage.';return false; } }

function renderSaved() {
  const runs = loadRuns();
  $('#saved').hidden = !runs.length;
  $('#saved-link').hidden = !runs.length;
  $('#compare-saved').hidden=runs.length<2;
  if(runs.length>=2){
    for(const [id,initial] of [['#baseline',1],['#candidate',0]]){
      $(id).replaceChildren(...runs.map((r,i)=>new Option(r.label+' · '+new Date(r.at).toLocaleString('en-CA'),String(i))));
      $(id).value=String(initial);
      $(id).onchange=()=>drawDeltas(runs);
    }
    drawDeltas(runs);
  }
  if (!runs.length){$('#saved-table').replaceChildren();$('#deltas').replaceChildren();return;}
  const ids = [...new Set(runs.flatMap((r) => r.results.map((x) => x.id)))];
  const label = (id) => runs.flatMap((r) => r.results).find((x) => x.id === id)?.label || id;
  $('#saved-table').replaceChildren(
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Run'), ...ids.map((id) => h('th', { scope: 'col' }, label(id))), h('th', { scope: 'col' }, ''))),
    h('tbody', {}, ...runs.map((run, i) => h('tr', {},
      h('td', {}, run.label, h('div', { class: 'muted' }, new Date(run.at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })), h('div', { class: 'muted' }, run.results.find((x) => x.net)?.net || '')),
      ...ids.map((id) => { const x = run.results.find((r) => r.id === id); return h('td', { class: x?.crossBorder ? 'cross' : null }, x?.colo ? `${x.colo} · ${ms(x.medianMs)}` : '—'); }),
      h('td', {}, h('button', { type: 'button', class: 'quiet-btn', 'aria-label': `Delete ${run.label}`, onclick: () => { const all = loadRuns(); all.splice(i, 1); saveRuns(all); renderSaved(); } }, 'Delete'))))));
}

function drawDeltas(runs){
  const a=runs[Number($('#baseline').value)], b=runs[Number($('#candidate').value)];
  const cell=x=>x?.colo?[(Array.isArray(x.colos)?x.colos.join(' / '):x.colo),ms(x.medianMs)].join(' · '):x?'Unreadable':'Not tested';
  $('#deltas').replaceChildren(
    h('thead',{},h('tr',{},...['Address','Baseline','Comparison','Median difference'].map(label=>h('th',{scope:'col'},label)))),
    h('tbody',{},...M.compareRuns(a,b).map(({label,left,right,delta})=>h('tr',{},
      h('td',{},label),h('td',{},cell(left)),h('td',{},cell(right)),
      h('td',{},delta===null?'No pair':Math.round(delta)===0?'Within 0.5 ms':ms(Math.abs(delta))+(delta>0?' slower':' faster'))))));
}
$('#csv').onclick=()=>{
  const url=URL.createObjectURL(new Blob([M.sampleCSV(results,Boolean(demo))],{type:'text/csv;charset=utf-8'}));
  const a=h('a',{href:url,download:demo?'simulated-colo-requests.csv':'colo-requests.csv'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$('#run').addEventListener('click', run);
$('#save-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!results.length || demo || running) return;
  if(!saveRuns(M.mergeRuns(loadRuns(), [M.toSavedRun($('#save-label').value, results, measuredAt)], config.max_saved_runs)))return;
  $('#status').textContent='Saved on this device. See Saved runs below.';
  $('#save-label').value = '';
  renderSaved();
});
$('#export').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(loadRuns(), null, 2)], { type: 'application/json' }));
  const a = h('a', { href: url, download: 'colocheck-runs.json' }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('#import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try { const incoming=JSON.parse(await file.text());if(!Array.isArray(incoming)||!incoming.every(M.validRun))throw Error('Invalid export');if(!saveRuns(M.mergeRuns(loadRuns(),incoming,config.max_saved_runs))){$('#import-note').textContent=$('#status').textContent;return;}renderSaved(); $('#status').textContent = 'Runs imported.'; }
  catch { $('#status').textContent = 'That file isn’t a Colo Check export.'; }
  $('#import-note').textContent=$('#status').textContent;
  e.target.value = '';
});
$('#clear').addEventListener('click', () => { try { localStorage.removeItem(STORE); } catch { /* ignore */ } renderSaved(); });

try {
  config = await (await fetch('./config.json')).json();
  for(const n of [...new Set([...config.sample_choices,config.samples])].sort((a,b)=>a-b))$('#samples').append(new Option(n,n));
  $('#samples').value=String(config.samples);
  let list;
  try{
    const r=await fetch('./data/locations.json');if(!r.ok)throw Error();
    const data=await r.json();list=data.locations;
    $('#directory-source').textContent='Cloudflare directory retrieved '+data.retrieved.slice(0,10)+' with bundled additions. Location codes describe serving cities.';
  }catch{
    list=await (await fetch('./locations-seed.json')).json();
    $('#directory-source').textContent='Showing the smaller bundled directory. Other codes may be absent.';
  }
  locations=M.indexLocations(list);
  for(const q of ['YVR','SEA','YHZ','Canada'])$('#suggestions').append(h('button',{type:'button',class:'quiet-btn',onclick:()=>{$('#lookup').value=q;limit=20;directory();}},q));
  for(const item of config.examples)$('#examples').append(h('button',{type:'button',class:'quiet-btn',onclick:()=>{history.replaceState(null,'',location.pathname+'#'+item.id);showExample(item);}},item.title));
  renderSaved();directory();controls();
  const requested=config.examples.find(item=>item.id===location.hash.slice(1));
  if(new URL(location.href).searchParams.get('run')==='1')run();
  else if(requested)showExample(requested,false);
  window.addEventListener('hashchange',()=>{const item=config.examples.find(x=>x.id===location.hash.slice(1));if(item&&!running)showExample(item);});
} catch (e) { $('#status').textContent = 'Configuration failed to load.'; console.error(e); }
