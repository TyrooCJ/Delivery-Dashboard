/**
 * dashboard.js — CJ CPS Dashboard
 *
 * Prorated target logic:
 *   proratedTarget = fullMonthTarget * (daysUploaded / daysInMonth)
 *   % achievement  = actual / proratedTarget * 100
 *   Green  ≥ 100% | Yellow 70–99% | Red < 70%
 *
 * All revenue calculations use Net Fee only.
 * Gross Fee used only for reversals = Gross − Net.
 * Trip.com: 16.5% fee share applied everywhere.
 */

const MONTHS       = ['Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MONTH_LABELS = ['April','May','June','July','August','September','October','November','December'];
const DAYS_IN_MONTH = { Jan:31,Feb:28,Mar:31,Apr:30,May:31,Jun:30,Jul:31,Aug:31,Sep:30,Oct:31,Nov:30,Dec:31 };

const TODAY             = new Date();
const CURRENT_MONTH_IDX = Math.max(0, Math.min(8, TODAY.getMonth() - 3));
const CURRENT_MONTH     = MONTHS[CURRENT_MONTH_IDX];

const TRIP_COM_FEE_SHARE = 0.165;
function isTripCom(name) { return name?.toLowerCase().includes('trip.com'); }
function applyFeeShare(r) {
  if (!isTripCom(r.advertiserName)) return r;
  return { ...r,
    netFee:    (r.netFee    || 0) * TRIP_COM_FEE_SHARE,
    grossFee:  (r.grossFee  || 0) * TRIP_COM_FEE_SHARE,
    reversals: (r.reversals || 0) * TRIP_COM_FEE_SHARE,
  };
}

let advertisers   = [];
let feeTargets    = [];
let actuals       = [];
let actualsMonths = new Set();
let dataCoverage  = {};   // { Apr: 30, May: 10 } — max day uploaded per month
let charts        = {};
let chartModes    = { fee:'monthly', click:'monthly', topAdv:'clicks', topPub:'clicks', program:'clicks', geo:'clicks' };
let sortState     = { col:null, dir:1 };
let sortStatePub  = { col:null, dir:1 };
let filteredAdv   = [];
let filteredPubRows = [];

// ── BOOT ─────────────────────────────────────────────────────────────
async function boot() {
  await DB.bootstrapStaticData();
  [advertisers, feeTargets, actuals, dataCoverage] = await Promise.all([
    DB.getAll('advertisers'), DB.getAll('feeTargets'), DB.getAll('actuals'),
    DB.getMeta('dataCoverage').then(v => v || {}),
  ]);
  actuals.forEach(r => { if (r.month) actualsMonths.add(r.month); });

  const lu = await DB.getMeta('lastUpload');
  if (lu) el('lastUpdated').textContent = `Last upload: ${lu}`;

  el('monthFilter').value = CURRENT_MONTH;
  populateDropdowns();
  initCharts();
  renderAll();
  bindEvents();
}

function populateDropdowns() {
  const geos = [...new Set(advertisers.map(a=>a.geo).filter(Boolean))].sort();
  const pods  = [...new Set(advertisers.map(a=>a.pod).filter(p=>p&&p!=='Null'))].sort();
  geos.forEach(g => el('geoFilter').appendChild(new Option(g,g)));
  pods.forEach(p => el('podFilter').appendChild(new Option(p,p)));
}

// ── HELPERS ──────────────────────────────────────────────────────────
function el(id) { return document.getElementById(id); }
function fmtN(n) {
  if (n===null||n===undefined) return '—';
  const a = Math.abs(n), s = n<0?'-':'';
  if (a>=1e6) return s+(a/1e6).toFixed(2)+'M';
  if (a>=1e3) return s+(a/1e3).toFixed(1)+'K';
  return s+Math.round(a).toLocaleString();
}
function fmtM(n) {
  if (n===null||n===undefined) return '—';
  const a = Math.abs(n), s = n<0?'-':'';
  if (a>=1e6) return s+'$'+(a/1e6).toFixed(2)+'M';
  if (a>=1e3) return s+'$'+(a/1e3).toFixed(1)+'K';
  return s+'$'+Math.round(a).toLocaleString();
}

/**
 * Proration factor = daysUploaded / daysInMonth
 * Priority:
 *   1. dataCoverage[month] from admin upload (most accurate)
 *   2. Current real month with no upload → use today's day-of-month
 *   3. Past month with no coverage → full month (factor=1)
 */
function prorationFactor(month) {
  const total = DAYS_IN_MONTH[month] || 30;
  if (dataCoverage[month]) return dataCoverage[month] / total;
  const mi = MONTHS.indexOf(month);
  if (mi === CURRENT_MONTH_IDX) return TODAY.getDate() / total;
  return 1;
}

function coverageDays(month) {
  if (dataCoverage[month]) return dataCoverage[month];
  const mi = MONTHS.indexOf(month);
  if (mi === CURRENT_MONTH_IDX) return TODAY.getDate();
  return DAYS_IN_MONTH[month] || 30;
}

/** Prorated target = fullTarget * prorationFactor */
function proratedTarget(fullTarget, month) {
  return fullTarget * prorationFactor(month);
}

function getFeeTarget(name, month) {
  const m = feeTargets.find(f => f.advertiser.trim().toLowerCase() === name.trim().toLowerCase());
  const raw = m?.feeTargets?.[month] || 0;
  return isTripCom(name) ? raw * TRIP_COM_FEE_SHARE : raw;
}

/**
 * Achievement % with proration.
 * Returns null  → no actuals uploaded for this month (show —)
 * Returns number → actuals exist; % = actual / proratedTarget * 100
 *   Special: if prorated target is 0 and actual > 0, returns Infinity (no target set)
 *   Special: if prorated target is 0 and actual is 0, returns null
 */
function achievementPct(actual, fullTarget, month) {
  if (actual === null || actual === undefined) return null;
  const prorated = proratedTarget(fullTarget, month);
  if (!prorated) return (actual > 0) ? Infinity : null;
  return (actual / prorated) * 100;
}

/**
 * CSS class for achievement badge cell.
 * Green ≥100%, Yellow 70–99%, Red <70%, Infinity = no target
 */
function achvCls(pct) {
  if (pct === null)     return 'achv-na';
  if (pct === Infinity) return 'achv-notgt';
  if (pct >= 100)       return 'achv-green';
  if (pct >= 70)        return 'achv-yellow';
  return 'achv-red';
}

/** Render an achievement badge: shows % and coverage info */
function achvBadge(pct, month) {
  if (pct === null) return '<span class="achv-chip achv-na">—</span>';
  if (pct === Infinity) return '<span class="achv-chip achv-notgt" title="No target set">✓ No tgt</span>';
  const days  = coverageDays(month);
  const total = DAYS_IN_MONTH[month] || 30;
  const tip   = `title="Prorated day ${days}/${total} (${(prorationFactor(month)*100).toFixed(0)}% of month)"`;
  return `<span class="achv-chip ${achvCls(pct)}" ${tip}>${pct.toFixed(1)}%</span>`;
}

function getActualsSum(month, advNames) {
  if (!actualsMonths.has(month)) return null;
  const rows = actuals
    .filter(r => r.month===month && (!advNames || advNames.includes(r.advertiserName)))
    .map(applyFeeShare);
  if (!rows.length) return null;
  return {
    netFee:    rows.reduce((s,r)=>s+(r.netFee||0),0),
    clicks:    rows.reduce((s,r)=>s+(r.clicks||0),0),
    grossFee:  rows.reduce((s,r)=>s+(r.grossFee||0),0),
    reversals: rows.reduce((s,r)=>s+(r.reversals||0),0),
  };
}

function getFilters() {
  return {
    bob:      document.querySelector('#bobToggle .tog.active')?.dataset.val||'all',
    month:    el('monthFilter').value,
    program:  el('programFilter').value,
    geo:      el('geoFilter').value,
    status:   el('statusFilter').value,
    serviced: el('servicedFilter').value,
    pod:      el('podFilter').value,
    advSearch: el('advSearch').value.toLowerCase(),
    pubSearch: el('pubSearch').value.toLowerCase(),
  };
}

function applyFilters(f) {
  return advertisers.filter(a => {
    if (f.bob!=='all' && a.bookOfBusiness!==f.bob) return false;
    if (f.program!=='all' && a.program!==f.program) return false;
    if (f.geo!=='all' && a.geo!==f.geo) return false;
    if (f.status!=='all' && a.accountStatus!==f.status) return false;
    if (f.serviced!=='all' && a.servicedAccount!==f.serviced) return false;
    if (f.pod!=='all' && a.pod!==f.pod) return false;
    if (f.advSearch && !a.advertiserName.toLowerCase().includes(f.advSearch)) return false;
    return true;
  });
}

// ── RENDER ALL ────────────────────────────────────────────────────────
function renderAll() {
  const f = getFilters();
  filteredAdv = applyFilters(f);
  renderKPIs(f, filteredAdv);
  updateCharts(f, filteredAdv);
  renderAdvTable(f, filteredAdv);
  renderPubTable(f, filteredAdv);
}

// ── KPIs ─────────────────────────────────────────────────────────────
function renderKPIs(f, advList) {
  const month    = f.month;
  const advNames = advList.map(a=>a.advertiserName);
  const mi       = MONTHS.indexOf(month);
  const isFuture = mi > CURRENT_MONTH_IDX;

  const fullClickTgt = advList.reduce((s,a)=>s+(a.clickTargets?.[month]||0),0);
  const fullFeeTgt   = advList.reduce((s,a)=>s+getFeeTarget(a.advertiserName,month),0);
  const act          = getActualsSum(month, advNames);
  const factor       = prorationFactor(month);
  const prorClickTgt = fullClickTgt * factor;
  const prorFeeTgt   = fullFeeTgt   * factor;
  const coverage     = dataCoverage[month];
  const totalDays    = DAYS_IN_MONTH[month]||30;
  // Coverage label: show day range if from dataCoverage; show today if current month fallback
  const covDays  = coverage || (mi === CURRENT_MONTH_IDX ? TODAY.getDate() : totalDays);
  const covLabel = act ? ` · day ${covDays}/${totalDays} (${(factor*100).toFixed(0)}% of month)` : '';

  // Fee KPI
  const netFee = act?.netFee ?? null;
  const feePct = (netFee !== null && prorFeeTgt) ? (netFee / prorFeeTgt) * 100 : null;
  el('kpiFeeVal').textContent = netFee !== null ? fmtM(netFee) : (isFuture ? '—' : 'No data');
  el('kpiFeeSub').textContent = isFuture
    ? `Full target: ${fmtM(fullFeeTgt)}`
    : `Prorated target: ${fmtM(prorFeeTgt)}${covLabel}${feePct !== null ? ' · ' + feePct.toFixed(1) + '%' : ''}`;
  el('kpiFeeBar').style.width = (feePct !== null ? Math.min(feePct, 100) : 0) + '%';

  // Click KPI
  const clicks   = act?.clicks ?? null;
  const clickPct = (clicks !== null && prorClickTgt) ? (clicks / prorClickTgt) * 100 : null;
  el('kpiClickVal').textContent = clicks !== null ? fmtN(clicks) : (isFuture ? '—' : 'No data');
  el('kpiClickSub').textContent = isFuture
    ? `Full target: ${fmtN(fullClickTgt)}`
    : `Prorated target: ${fmtN(prorClickTgt)}${covLabel}${clickPct !== null ? ' · ' + clickPct.toFixed(1) + '%' : ''}`;
  el('kpiClickBar').style.width = (clickPct !== null ? Math.min(clickPct, 100) : 0) + '%';

  // Reversals KPI
  const reversals = act?.reversals ?? null;
  el('kpiReversalVal').textContent = reversals !== null ? fmtM(reversals) : '—';
  el('kpiReversalSub').textContent = reversals !== null ? `Gross: ${fmtM(act.grossFee)}` : 'Upload gross file for data';

  // Accounts
  const live    = advList.filter(a=>a.accountStatus==='Live').length;
  const churned = advList.filter(a=>a.accountStatus==='Churn'||a.accountStatus==='Churned').length;
  el('kpiPubsAdded').textContent   = live;
  el('kpiPubsLost').textContent    = churned;
  el('kpiAccountsSub').textContent = `${advList.length} total accounts`;
}

// ── CHART INIT ────────────────────────────────────────────────────────
const CD = {
  plugins:{
    legend:{labels:{color:'#7a8aaa',boxWidth:12,font:{family:'DM Sans'}}},
    tooltip:{backgroundColor:'#161b28',borderColor:'#1f2740',borderWidth:1,titleColor:'#e2e8f4',bodyColor:'#7a8aaa'},
  },
  scales:{
    x:{grid:{color:'#1f2740'},ticks:{color:'#7a8aaa',font:{family:'DM Mono',size:11}}},
    y:{grid:{color:'#1f2740'},ticks:{color:'#7a8aaa',font:{family:'DM Mono',size:11}}},
  }
};
function mkBar(fmtFn) {
  return {...CD,
    plugins:{...CD.plugins,tooltip:{...CD.plugins.tooltip,callbacks:{label:ctx=>` ${ctx.dataset.label}: ${fmtFn(ctx.parsed.y||0)}`}}},
    scales:{...CD.scales,y:{...CD.scales.y,ticks:{...CD.scales.y.ticks,callback:v=>fmtFn(v)}}}
  };
}
function mkDonut() {
  return {color:'#e2e8f4',plugins:{
    legend:{position:'bottom',labels:{color:'#7a8aaa',boxWidth:10,font:{size:11}}},
    tooltip:{backgroundColor:'#161b28',borderColor:'#1f2740',borderWidth:1}
  }};
}
const PAL = ['#4f7cff','#00e5b4','#f5c842','#ff4f6e','#c084fc','#34d399','#60a5fa','#fb923c','#a78bfa','#f472b6'];

function initCharts() {
  charts.fee    = new Chart(el('feeChart'),      {type:'bar',     data:{labels:MONTH_LABELS,datasets:[]},options:mkBar(fmtM)});
  charts.click  = new Chart(el('clickChart'),    {type:'bar',     data:{labels:MONTH_LABELS,datasets:[]},options:mkBar(fmtN)});
  charts.rev    = new Chart(el('reversalsChart'),{type:'bar',     data:{labels:MONTH_LABELS,datasets:[]},
    options:{...mkBar(fmtM),plugins:{...mkBar(fmtM).plugins,legend:{display:false}}}});
  charts.topAdv = new Chart(el('topClientsChart'),{type:'bar',    data:{labels:[],datasets:[]},
    options:{...mkBar(fmtN),indexAxis:'y',
      scales:{x:{...CD.scales.x,ticks:{...CD.scales.x.ticks,callback:fmtN}},y:{...CD.scales.y,ticks:{...CD.scales.y.ticks,font:{size:10}}}}}});
  charts.topPub = new Chart(el('topPubsChart'),  {type:'bar',     data:{labels:[],datasets:[]},
    options:{...mkBar(fmtN),indexAxis:'y',
      scales:{x:{...CD.scales.x,ticks:{...CD.scales.x.ticks,callback:fmtN}},y:{...CD.scales.y,ticks:{...CD.scales.y.ticks,font:{size:10}}}}}});
  charts.program= new Chart(el('programChart'),  {type:'doughnut',data:{labels:[],datasets:[]},options:mkDonut()});
  charts.geo    = new Chart(el('geoChart'),       {type:'doughnut',data:{labels:[],datasets:[]},options:mkDonut()});
  charts.pod    = new Chart(el('podChart'),       {type:'bar',     data:{labels:[],datasets:[]},
    options:{...mkBar(fmtM),indexAxis:'y',
      plugins:{...mkBar(fmtM).plugins,legend:{display:false}},
      scales:{x:{...CD.scales.x,ticks:{...CD.scales.x.ticks,callback:fmtM}},y:{...CD.scales.y,ticks:{...CD.scales.y.ticks,font:{size:11}}}}}});
}

// ── UPDATE CHARTS ─────────────────────────────────────────────────────
function updateCharts(f, advList) {
  const advNames = advList.map(a=>a.advertiserName);
  const selMi    = MONTHS.indexOf(f.month);
  const advMeta  = {}; advertisers.forEach(a=>{advMeta[a.advertiserName]=a;});

  const feeTgt   = MONTHS.map(m=>advList.reduce((s,a)=>s+getFeeTarget(a.advertiserName,m),0));
  const clickTgt = MONTHS.map(m=>advList.reduce((s,a)=>s+(a.clickTargets?.[m]||0),0));

  // For charts show prorated targets as dashed indicator on current month
  const feeDel   = MONTHS.map((m,mi)=>{ if(mi>CURRENT_MONTH_IDX) return null; const a=getActualsSum(m,advNames); return a?a.netFee:null; });
  const clickDel = MONTHS.map((m,mi)=>{ if(mi>CURRENT_MONTH_IDX) return null; const a=getActualsSum(m,advNames); return a?a.clicks:null; });
  const revByMon = MONTHS.map((m,mi)=>{ if(mi>CURRENT_MONTH_IDX) return null; const a=getActualsSum(m,advNames); return (a&&a.grossFee)?a.reversals:null; });

  // Prorated targets for each month that has partial data
  const feeProrated   = MONTHS.map((m,mi)=>{ if(mi>CURRENT_MONTH_IDX) return null; const a=getActualsSum(m,advNames); return a ? feeTgt[mi]*prorationFactor(m) : null; });
  const clickProrated = MONTHS.map((m,mi)=>{ if(mi>CURRENT_MONTH_IDX) return null; const a=getActualsSum(m,advNames); return a ? clickTgt[mi]*prorationFactor(m) : null; });

  function toCumul(arr) { return arr.reduce((acc,v,i)=>{acc.push(v!==null?(acc[i-1]||0)+v:null);return acc;},[]);}

  const fT = chartModes.fee  ==='cumulative'?toCumul(feeTgt)  :feeTgt;
  const fD = chartModes.fee  ==='cumulative'?toCumul(feeDel)  :feeDel;
  const fP = chartModes.fee  ==='cumulative'?toCumul(feeProrated)  :feeProrated;
  const cT = chartModes.click==='cumulative'?toCumul(clickTgt):clickTgt;
  const cD = chartModes.click==='cumulative'?toCumul(clickDel):clickDel;
  const cP = chartModes.click==='cumulative'?toCumul(clickProrated):clickProrated;

  const hi=(arr,a,b)=>arr.map((_,i)=>i===selMi?a:b);

  // Merge prorated target into the full target bar using a separate color for current month
  const fTDisplay = feeTgt.map((v, mi) => {
    const hasDel = feeDel[mi] !== null;
    if (!hasDel) return v; // future or no data — show full target
    return fP[mi] !== null ? fP[mi] : v; // has actuals — show prorated
  });
  charts.fee.data.datasets = [
    {label:'Prorated Target', data:fTDisplay, backgroundColor:hi(fTDisplay,'rgba(79,124,255,.5)','rgba(79,124,255,.18)'), borderColor:'#4f7cff',borderWidth:1.5,borderRadius:4},
    {label:'Delivered',       data:fD,        backgroundColor:hi(fD,'rgba(0,229,180,.7)','rgba(0,229,180,.28)'),          borderColor:'#00e5b4',borderWidth:1.5,borderRadius:4},
  ];
  el('feeChartTag').textContent = fmtM(feeTgt.reduce((s,v)=>s+v,0))+' full-year';
  charts.fee.update();

  const cTDisplay = clickTgt.map((v, mi) => {
    const hasDel = clickDel[mi] !== null;
    if (!hasDel) return v;
    return cP[mi] !== null ? cP[mi] : v;
  });
  charts.click.data.datasets = [
    {label:'Prorated Target', data:cTDisplay, backgroundColor:hi(cTDisplay,'rgba(79,124,255,.5)','rgba(79,124,255,.18)'), borderColor:'#4f7cff',borderWidth:1.5,borderRadius:4},
    {label:'Delivered',       data:cD,        backgroundColor:hi(cD,'rgba(245,200,66,.75)','rgba(245,200,66,.25)'),        borderColor:'#f5c842',borderWidth:1.5,borderRadius:4},
  ];
  el('clickChartTag').textContent = fmtN(clickTgt.reduce((s,v)=>s+v,0))+' full-year';
  charts.click.update();

  // Reversals
  charts.rev.data.datasets = [{
    data:revByMon,
    backgroundColor:revByMon.map(v=>v===null?'rgba(255,79,110,.08)':v<0?'rgba(255,79,110,.7)':'rgba(0,229,180,.45)'),
    borderColor:revByMon.map(v=>v===null?'transparent':v<0?'#ff4f6e':'#00e5b4'),
    borderWidth:1.5,borderRadius:4,
  }];
  charts.rev.update();

  // Month actuals with fee share applied
  const monthAct = actualsMonths.has(f.month)
    ? actuals.filter(r=>r.month===f.month&&advNames.includes(r.advertiserName)).map(applyFeeShare)
    : [];

  updateTopChart(charts.topAdv, monthAct, 'advertiserName', chartModes.topAdv, advList, f.month);

  // Top publishers
  if (monthAct.length) {
    const byPub = {};
    monthAct.forEach(r=>{byPub[r.publisherName]=byPub[r.publisherName]||{clicks:0,netFee:0};byPub[r.publisherName].clicks+=r.clicks||0;byPub[r.publisherName].netFee+=r.netFee||0;});
    const metric = chartModes.topPub==='fee'?'netFee':'clicks';
    const fmtFn  = chartModes.topPub==='fee'?fmtM:fmtN;
    charts.topPub.options.scales.x.ticks.callback = fmtFn;
    const sorted = Object.entries(byPub).sort((a,b)=>b[1][metric]-a[1][metric]).slice(0,10);
    charts.topPub.data.labels   = sorted.map(([n])=>n.slice(0,24));
    charts.topPub.data.datasets = [{data:sorted.map(([,v])=>v[metric]),backgroundColor:sorted.map((_,i)=>PAL[i%10]+'cc'),borderWidth:0,borderRadius:4}];
  } else { charts.topPub.data.labels=[]; charts.topPub.data.datasets=[]; }
  charts.topPub.update();

  updateDonut(charts.program, monthAct, advMeta, 'program', chartModes.program, advList, f.month);
  updateDonut(charts.geo,     monthAct, advMeta, 'geo',     chartModes.geo,     advList, f.month);

  // PoD chart
  const podMap = {};
  if (monthAct.length) {
    monthAct.forEach(r=>{
      const pod=advMeta[r.advertiserName]?.pod||'Unassigned';
      if(!pod||pod==='Null')return;
      podMap[pod]=podMap[pod]||{netFee:0,target:0};
      podMap[pod].netFee+=r.netFee||0;
    });
  }
  advList.forEach(a=>{
    const pod=a.pod; if(!pod||pod==='Null')return;
    podMap[pod]=podMap[pod]||{netFee:0,target:0};
    podMap[pod].target+=getFeeTarget(a.advertiserName,f.month);
  });
  const podEntries=Object.entries(podMap).filter(([,v])=>v.target>0||v.netFee>0).sort((a,b)=>b[1].netFee-a[1].netFee);
  const prorFactor = prorationFactor(f.month);
  charts.pod.data.labels   = podEntries.map(([n])=>n);
  charts.pod.data.datasets = [
    {label:'Prorated Target',data:podEntries.map(([,v])=>v.target*prorFactor),backgroundColor:'rgba(79,124,255,.2)',borderColor:'#4f7cff',borderWidth:1.5,borderRadius:3},
    {label:'Delivered',      data:podEntries.map(([,v])=>v.netFee),            backgroundColor:'rgba(0,229,180,.5)', borderColor:'#00e5b4',borderWidth:1.5,borderRadius:3},
  ];
  charts.pod.update();
}

function updateTopChart(chart, monthAct, field, mode, advList, month) {
  const metric = mode==='fee'?'netFee':'clicks';
  const fmtFn  = mode==='fee'?fmtM:fmtN;
  chart.options.scales.x.ticks.callback = fmtFn;
  if (monthAct.length) {
    const byKey={};
    monthAct.forEach(r=>{byKey[r[field]]=byKey[r[field]]||{clicks:0,netFee:0};byKey[r[field]].clicks+=r.clicks||0;byKey[r[field]].netFee+=r.netFee||0;});
    const sorted=Object.entries(byKey).sort((a,b)=>b[1][metric]-a[1][metric]).slice(0,10);
    chart.data.labels  =sorted.map(([n])=>n.slice(0,22));
    chart.data.datasets=[{data:sorted.map(([,v])=>v[metric]),backgroundColor:sorted.map((_,i)=>PAL[i%10]+'cc'),borderWidth:0,borderRadius:4}];
  } else {
    const sorted=advList.map(a=>({name:a.advertiserName,val:mode==='fee'?getFeeTarget(a.advertiserName,month):(a.clickTargets?.[month]||0)})).sort((a,b)=>b.val-a.val).slice(0,10);
    chart.data.labels  =sorted.map(s=>s.name.slice(0,22));
    chart.data.datasets=[{data:sorted.map(s=>s.val),backgroundColor:sorted.map((_,i)=>PAL[i%10]+'99'),borderWidth:0,borderRadius:4}];
  }
  chart.update();
}

function updateDonut(chart, monthAct, advMeta, field, mode, advList, month) {
  const byKey={};
  if (monthAct.length) {
    monthAct.forEach(r=>{const k=(advMeta[r.advertiserName]||{})[field]||'Other';byKey[k]=(byKey[k]||0)+(mode==='fee'?(r.netFee||0):(r.clicks||0));});
  } else {
    advList.forEach(a=>{const k=a[field]||'Other';byKey[k]=(byKey[k]||0)+(mode==='fee'?getFeeTarget(a.advertiserName,month):(a.clickTargets?.[month]||0));});
  }
  const entries=Object.entries(byKey).filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]);
  chart.data.labels  =entries.map(([k])=>k);
  chart.data.datasets=[{data:entries.map(([,v])=>v),backgroundColor:entries.map((_,i)=>PAL[i%10]),borderWidth:0}];
  chart.options.plugins.tooltip.callbacks = {label:ctx=>` ${ctx.label}: ${mode==='fee'?fmtM(ctx.raw):fmtN(ctx.raw)}`};
  chart.update();
}

// ── ADVERTISER TABLE ─────────────────────────────────────────────────
function renderAdvTable(f, advList) {
  const month    = f.month;
  const factor   = prorationFactor(month);
  const coverage = dataCoverage[month];
  const totalDays= DAYS_IN_MONTH[month]||30;

  const advAct = {};
  if (actualsMonths.has(month)) {
    actuals.filter(r=>r.month===month).map(applyFeeShare).forEach(r=>{
      if (!advAct[r.advertiserName]) advAct[r.advertiserName]={clicks:0,netFee:0,grossFee:0,reversals:0};
      advAct[r.advertiserName].clicks    +=r.clicks    ||0;
      advAct[r.advertiserName].netFee    +=r.netFee    ||0;
      advAct[r.advertiserName].grossFee  +=r.grossFee  ||0;
      advAct[r.advertiserName].reversals +=r.reversals ||0;
    });
  }

  let rows = advList.map(a => {
    const fullClickTgt = a.clickTargets?.[month]||0;
    const fullFeeTgt   = getFeeTarget(a.advertiserName, month);
    const prorClick    = fullClickTgt * factor;
    const prorFee      = fullFeeTgt   * factor;
    const act          = advAct[a.advertiserName] ?? null;
    const clicksDel    = act ? act.clicks    : null;
    const feeDel       = act ? act.netFee    : null;
    const clickAchv    = achievementPct(clicksDel, fullClickTgt, month);
    const feeAchv      = achievementPct(feeDel,    fullFeeTgt,   month);
    return { ...a,
      fullClickTgt, fullFeeTgt, prorClick, prorFee,
      clicksDelivered: clicksDel, feeDelivered: feeDel,
      clickAchv, feeAchv,
      reversals: act ? act.reversals : null,
    };
  });

  if (sortState.col) {
    rows.sort((a,b)=>{
      const av=a[sortState.col]??-Infinity,bv=b[sortState.col]??-Infinity;
      return(typeof av==='number'?av-bv:String(av).localeCompare(String(bv)))*sortState.dir;
    });
  }
  filteredAdv = rows;
  el('advCount').textContent = `${rows.length} advertisers`;

  const covNote = coverage ? `<span class="cov-note" title="Proration: day ${coverage}/${totalDays}">📅 day ${coverage}/${totalDays}</span>` : '';

  el('advBody').innerHTML = rows.map(r => `<tr>
    <td>${r.advertiserName}</td>
    <td class="mono" style="color:var(--text-dim)">${r.cid}</td>
    <td>${r.bookOfBusiness?.includes('New')
      ?'<span class="badge badge-new">New</span>'
      :'<span class="badge" style="background:rgba(122,138,170,.08);color:var(--text-dim)">Existing</span>'}</td>
    <td>${r.program||'—'}</td>
    <td>${r.geo||'—'}</td>
    <td>${r.accountStatus==='Live'
      ?'<span class="badge badge-live">Live</span>'
      :r.accountStatus?.includes('New')
        ?'<span class="badge badge-new">New</span>'
        :'<span class="badge badge-churn">Churned</span>'}</td>
    <td>${r.servicedAccount==='Yes'
      ?'<span class="badge badge-yes">Yes</span>'
      :'<span class="badge badge-no">No</span>'}</td>
    <td style="color:var(--text-dim)">${r.pod||'—'}</td>
    <td class="mono">${fmtN(r.fullClickTgt)}</td>
    <td class="mono" style="color:var(--text-dim)">${fmtN(r.prorClick)}</td>
    <td class="mono">${r.clicksDelivered!==null?fmtN(r.clicksDelivered):'<span style="color:var(--text-muted)">—</span>'}</td>
    <td>${achvBadge(r.clickAchv, month)}</td>
    <td class="mono">${fmtM(r.fullFeeTgt)}</td>
    <td class="mono" style="color:var(--text-dim)">${fmtM(r.prorFee)}</td>
    <td class="mono">${r.feeDelivered!==null?fmtM(r.feeDelivered):'<span style="color:var(--text-muted)">—</span>'}</td>
    <td>${achvBadge(r.feeAchv, month)}</td>
    <td class="mono" style="color:${(r.reversals||0)<-0.01?'var(--red)':'var(--text-dim)'}">${r.reversals!==null?fmtM(r.reversals):'—'}</td>
  </tr>`).join('');
}

// ── PUBLISHER TABLE ──────────────────────────────────────────────────
function renderPubTable(f, advList) {
  const advNames = advList.map(a=>a.advertiserName);
  const search   = f.pubSearch;

  // Aggregate publisher data by publisher+month (apply fee share)
  const pubByKey = {};
  actuals
    .filter(r=>advNames.includes(r.advertiserName)&&(!search||r.publisherName?.toLowerCase().includes(search)))
    .map(applyFeeShare)
    .forEach(r=>{
      const key = `${r.pubCid||r.publisherName}||${r.month}`;
      if (!pubByKey[key]) pubByKey[key]={publisherName:r.publisherName,pubCid:r.pubCid,month:r.month,clicks:0,netFee:0,grossFee:0,reversals:0,advertisers:new Set()};
      pubByKey[key].clicks    +=r.clicks    ||0;
      pubByKey[key].netFee    +=r.netFee    ||0;
      pubByKey[key].grossFee  +=r.grossFee  ||0;
      pubByKey[key].reversals +=r.reversals ||0;
      pubByKey[key].advertisers.add(r.advertiserName);
    });

  const rows = Object.values(pubByKey).map(r=>({...r,advertiserCount:r.advertisers.size,advertisers:undefined}));

  if (!rows.length) {
    el('pubNoData').style.display   ='block';
    el('pubTableWrap').style.display='none';
    el('pubCount').textContent='';
    return;
  }
  el('pubNoData').style.display   ='none';
  el('pubTableWrap').style.display='block';
  el('pubCount').textContent=`${rows.length} publisher-month records`;

  if (sortStatePub.col) {
    rows.sort((a,b)=>{
      const av=a[sortStatePub.col]??-Infinity,bv=b[sortStatePub.col]??-Infinity;
      return(typeof av==='number'?av-bv:String(av).localeCompare(String(bv)))*sortStatePub.dir;
    });
  }
  filteredPubRows = rows;

  el('pubBody').innerHTML = rows.map(r=>{
    // Publisher-level % achievement: use their clicks/fee vs prorated average publisher target
    // Since we don't have per-publisher targets, show achievement vs their own proportion
    const factor = prorationFactor(r.month);
    return `<tr>
      <td>${r.publisherName||'—'}</td>
      <td class="mono" style="color:var(--text-dim)">${r.pubCid||'—'}</td>
      <td class="mono">${r.month||'—'}</td>
      <td class="mono">${fmtN(r.clicks||0)}</td>
      <td class="mono">${fmtM(r.netFee||0)}</td>
      <td class="mono" style="color:var(--text-dim)">${fmtM(r.grossFee||0)}</td>
      <td class="mono" style="color:${(r.reversals||0)<-0.01?'var(--red)':'var(--text-dim)'}">${fmtM(r.reversals||0)}</td>
      <td style="color:var(--text-dim);font-size:.75rem">${r.advertiserCount} adv</td>
    </tr>`;
  }).join('');
}

// ── EXPORT ────────────────────────────────────────────────────────────
function exportCSV(rows, cols, filename) {
  const csv=[cols.join(','),...rows.map(r=>cols.map(c=>`"${r[c]??''}"`).join(','))].join('\n');
  const a=document.createElement('a');a.href='data:text/csv;charset=utf-8,'+encodeURIComponent(csv);a.download=filename;a.click();
}

// ── EVENTS ────────────────────────────────────────────────────────────
function bindEvents() {
  ['monthFilter','programFilter','geoFilter','statusFilter','servicedFilter','podFilter']
    .forEach(id=>el(id).addEventListener('change',renderAll));
  el('advSearch').addEventListener('input',renderAll);
  el('pubSearch').addEventListener('input',()=>renderPubTable(getFilters(),applyFilters(getFilters())));

  document.querySelectorAll('#bobToggle .tog').forEach(btn=>btn.addEventListener('click',()=>{
    document.querySelectorAll('#bobToggle .tog').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active'); renderAll();
  }));

  document.querySelectorAll('.tab').forEach(tab=>tab.addEventListener('click',()=>{
    document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
    tab.classList.add('active'); el('panel-'+tab.dataset.tab).classList.add('active');
  }));

  document.querySelectorAll('.cbtn').forEach(btn=>btn.addEventListener('click',()=>{
    document.querySelectorAll(`.cbtn[data-chart="${btn.dataset.chart}"]`).forEach(s=>s.classList.remove('active'));
    btn.classList.add('active');
    chartModes[btn.dataset.chart]=btn.dataset.mode;
    updateCharts(getFilters(),applyFilters(getFilters()));
  }));

  document.querySelectorAll('#advTable th[data-sort]').forEach(th=>th.addEventListener('click',()=>{
    const col=th.dataset.sort;
    if(sortState.col===col)sortState.dir*=-1;else{sortState.col=col;sortState.dir=1;}
    renderAdvTable(getFilters(),applyFilters(getFilters()));
  }));
  document.querySelectorAll('#pubTable th[data-sort]').forEach(th=>th.addEventListener('click',()=>{
    const col=th.dataset.sort;
    if(sortStatePub.col===col)sortStatePub.dir*=-1;else{sortStatePub.col=col;sortStatePub.dir=1;}
    renderPubTable(getFilters(),applyFilters(getFilters()));
  }));

  el('exportAdv').addEventListener('click',()=>{
    exportCSV(filteredAdv,
      ['advertiserName','cid','bookOfBusiness','program','geo','accountStatus','servicedAccount','pod',
       'fullClickTgt','prorClick','clicksDelivered','clickAchv','fullFeeTgt','prorFee','feeDelivered','feeAchv','reversals'],
      `advertisers_${getFilters().month}.csv`);
  });
  el('exportPub').addEventListener('click',()=>{
    exportCSV(filteredPubRows||[],['publisherName','pubCid','month','clicks','netFee','grossFee','reversals','advertiserCount'],'publishers_export.csv');
  });
}

function showToast(msg,d=3000){const t=el('toast');t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),d);}
window.showToast=showToast;
boot();
