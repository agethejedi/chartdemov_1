// RiskXLabs Crypto Chart Lab
// Data: Coinbase Exchange candles (public, no key)
// Docs: https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles

const UI = {
  pair: document.getElementById('pair'),
  resolution: document.getElementById('resolution'),
  timeframe: document.getElementById('timeframe'),
  refresh: document.getElementById('refresh'),
  toggleLive: document.getElementById('toggleLive'),
  status: document.getElementById('status'),
  titlePair: document.getElementById('titlePair'),
  titleMeta: document.getElementById('titleMeta'),
  lastCandle: document.getElementById('lastCandle'),
  statHigh: document.getElementById('statHigh'),
  statLow: document.getElementById('statLow'),
  statRet: document.getElementById('statRet'),
  markerType: document.getElementById('markerType'),
  markerList: document.getElementById('markerList'),
  clearMarkers: document.getElementById('clearMarkers'),
  drawingList: document.getElementById('drawingList'),
  clearDrawings: document.getElementById('clearDrawings'),
  drawOverlay: document.getElementById('drawOverlay'),
  drawButtons: Array.from(document.querySelectorAll('.toolBtn')),

  indSMA: document.getElementById('indSMA'),
  indEMA: document.getElementById('indEMA'),
  indBB: document.getElementById('indBB'),
  indRSI: document.getElementById('indRSI'),
  showVol: document.getElementById('showVol'),
};

const LS_KEY = 'riskxlabs_chart_markers_v1';
const LS_DRAW_KEY = 'riskxlabs_chart_drawings_v1';

function setStatus(text, tone='cyan'){
  UI.status.textContent = text;
  UI.status.style.color = (tone === 'danger') ? 'var(--danger)' : 'var(--cyan)';
}

function tfToSeconds(tf){
  switch(tf){
    case '1d': return 24*3600;
    case '1m': return 30*24*3600;
    case '6m': return 183*24*3600;
    case '1y': return 365*24*3600;
    case '5y': return 5*365*24*3600;
    case '10y': return 10*365*24*3600;
    default: return 24*3600;
  }
}

function resolutionToGranularity(res){
  // Coinbase granularity options (seconds): 60, 300, 900, 3600, 21600, 86400
  if(res === 'minute') return 60;
  if(res === 'hour') return 3600;
  return 86400;
}

function formatPct(x){
  if(!isFinite(x)) return '—';
  const sign = x >= 0 ? '+' : '';
  return `${sign}${(x*100).toFixed(2)}%`;
}

function fmtNum(x){
  if(!isFinite(x)) return '—';
  // simple compact formatting
  if (Math.abs(x) >= 1_000_000) return (x/1_000_000).toFixed(2) + 'M';
  if (Math.abs(x) >= 1_000) return (x/1_000).toFixed(2) + 'K';
  return x.toFixed(2);
}

function unixToISO(sec){
  return new Date(sec*1000).toISOString();
}

async function fetchCandlesPaged({productId, startSec, endSec, granularitySec}){
  // Coinbase Exchange candles limit is commonly 300 per request (noted by many guides); page by time window.
  // We'll choose a safe window size: 300 candles * granularity.
  const maxCandles = 300;
  const window = maxCandles * granularitySec;

  let cursorStart = startSec;
  let all = [];

  // Coinbase expects start/end in ISO8601. Return candles as [time, low, high, open, close, volume]
  while(cursorStart < endSec){
    const cursorEnd = Math.min(endSec, cursorStart + window);

    const url = new URL(`https://api.exchange.coinbase.com/products/${productId}/candles`);
    url.searchParams.set('start', unixToISO(cursorStart));
    url.searchParams.set('end', unixToISO(cursorEnd));
    url.searchParams.set('granularity', String(granularitySec));

    const resp = await fetch(url.toString(), {
      headers: { 'Accept': 'application/json' }
    });
    if(!resp.ok){
      const t = await resp.text().catch(()=> '');
      throw new Error(`Coinbase API error ${resp.status}: ${t.slice(0,160)}`);
    }

    const rows = await resp.json();
    // response is newest-first; normalize oldest-first
    rows.sort((a,b)=>a[0]-b[0]);

    // Avoid duplicate boundary candle by dropping first candle if it matches last time
    if(all.length && rows.length && rows[0][0] === all[all.length-1][0]){
      rows.shift();
    }

    all.push(...rows);
    cursorStart = cursorEnd;

    // If API returns empty for a window (thin markets), advance by window anyway.
    if(rows.length === 0){
      cursorStart = cursorEnd;
    }
  }

  return all;
}

// ===== Indicators =====
function SMA(values, period){
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for(let i=0;i<values.length;i++){
    sum += values[i];
    if(i >= period) sum -= values[i-period];
    if(i >= period-1) out[i] = sum/period;
  }
  return out;
}
function EMA(values, period){
  const out = new Array(values.length).fill(null);
  const k = 2/(period+1);
  let ema = null;
  for(let i=0;i<values.length;i++){
    const v = values[i];
    if(ema === null){
      ema = v;
      out[i] = null; // start later to avoid misleading early values
    } else {
      ema = v*k + ema*(1-k);
      out[i] = ema;
    }
    if(i < period-1) out[i] = null;
  }
  return out;
}
function stddev(arr){
  const n = arr.length;
  if(n === 0) return 0;
  const mean = arr.reduce((a,b)=>a+b,0)/n;
  const v = arr.reduce((s,x)=>s+(x-mean)*(x-mean),0)/n;
  return Math.sqrt(v);
}
function Bollinger(values, period, mult){
  const mid = SMA(values, period);
  const upper = new Array(values.length).fill(null);
  const lower = new Array(values.length).fill(null);
  for(let i=0;i<values.length;i++){
    if(i < period-1) continue;
    const window = values.slice(i-period+1, i+1);
    const sd = stddev(window);
    upper[i] = mid[i] + mult*sd;
    lower[i] = mid[i] - mult*sd;
  }
  return {mid, upper, lower};
}
function RSI(values, period){
  const out = new Array(values.length).fill(null);
  let gain = 0, loss = 0;

  for(let i=1;i<values.length;i++){
    const ch = values[i] - values[i-1];
    const g = Math.max(0, ch);
    const l = Math.max(0, -ch);

    if(i <= period){
      gain += g; loss += l;
      if(i === period){
        let rs = (loss === 0) ? 100 : (gain/period) / (loss/period);
        out[i] = 100 - (100/(1+rs));
      }
    } else {
      gain = (gain*(period-1) + g)/period;
      loss = (loss*(period-1) + l)/period;
      let rs = (loss === 0) ? 100 : (gain) / (loss);
      out[i] = 100 - (100/(1+rs));
    }
  }
  return out;
}

// ===== Charts =====
let chart, candleSeries, volSeries;
let smaSeries, emaSeries, bbMidSeries, bbUpperSeries, bbLowerSeries;
let rsiChart, rsiSeries;
let currentData = []; // {time, open, high, low, close, volume}

let liveTimer = null;

function makeChart(){
  const wrap = document.getElementById('chart');
  wrap.innerHTML = '';
  const opts = {
    layout: { background: { type:'solid', color:'transparent' }, textColor: '#e8f1ff' },
    grid: {
      vertLines: { color: 'rgba(28,42,58,.65)' },
      horzLines: { color: 'rgba(28,42,58,.65)' },
    },
    rightPriceScale: { borderColor: 'rgba(28,42,58,.85)' },
    timeScale: { borderColor: 'rgba(28,42,58,.85)' },
    crosshair: { mode: LightweightCharts.CrosshairMode.Magnet },
    handleScroll: true,
    handleScale: true,
  };

  chart = LightweightCharts.createChart(wrap, opts);

  candleSeries = chart.addCandlestickSeries({
    upColor: 'rgba(40,240,255,0.95)',
    downColor: 'rgba(255,77,109,0.92)',
    borderUpColor: 'rgba(40,240,255,0.95)',
    borderDownColor: 'rgba(255,77,109,0.92)',
    wickUpColor: 'rgba(40,240,255,0.75)',
    wickDownColor: 'rgba(255,77,109,0.75)',
  });

  volSeries = chart.addHistogramSeries({
    priceFormat: { type: 'volume' },
    priceScaleId: '',
    scaleMargins: { top: 0.8, bottom: 0 },
  });

  smaSeries = chart.addLineSeries({ lineWidth: 2, color: 'rgba(40,240,255,0.55)' });
  emaSeries = chart.addLineSeries({ lineWidth: 2, color: 'rgba(0,199,255,0.55)' });
  bbMidSeries = chart.addLineSeries({ lineWidth: 1, color: 'rgba(152,167,189,0.55)' });
  bbUpperSeries = chart.addLineSeries({ lineWidth: 1, color: 'rgba(40,240,255,0.35)' });
  bbLowerSeries = chart.addLineSeries({ lineWidth: 1, color: 'rgba(40,240,255,0.35)' });

  // Subchart (RSI)
  const sub = document.getElementById('subchart');
  sub.innerHTML = '';
  rsiChart = LightweightCharts.createChart(sub, {
    layout: { background: { type:'solid', color:'transparent' }, textColor: '#98a7bd' },
    grid: {
      vertLines: { color: 'rgba(28,42,58,.55)' },
      horzLines: { color: 'rgba(28,42,58,.55)' },
    },
    rightPriceScale: { borderColor: 'rgba(28,42,58,.85)' },
    timeScale: { borderColor: 'rgba(28,42,58,.85)' },
    crosshair: { mode: LightweightCharts.CrosshairMode.Magnet },
    handleScroll: true,
    handleScale: true,
  });
  rsiSeries = rsiChart.addLineSeries({ lineWidth: 2, color: 'rgba(40,240,255,0.55)' });

  // sync timescales
  chart.timeScale().subscribeVisibleTimeRangeChange(range => {
    rsiChart.timeScale().setVisibleRange(range);
  });

  // click-to-mark (trade markers)
  chart.subscribeClick(param => {
    if(!param || !param.time) return;
    const type = UI.markerType.value;
    addMarker({ time: param.time, type });
  });

  // overlay canvas and drawing tools
  wireDrawingTools();

  window.addEventListener('resize', () => {
    chart.applyOptions({ width: wrap.clientWidth, height: wrap.clientHeight });
    rsiChart.applyOptions({ width: sub.clientWidth, height: sub.clientHeight });
    overlayResize();
  });

  // initial sizing
  chart.applyOptions({ width: wrap.clientWidth, height: wrap.clientHeight });
  rsiChart.applyOptions({ width: sub.clientWidth, height: sub.clientHeight });
}

function candlesToSeries(rows){
  // Coinbase: [time, low, high, open, close, volume]
  return rows.map(r => ({
    time: r[0],
    open: r[3],
    high: r[2],
    low: r[1],
    close: r[4],
    volume: r[5],
  }));
}

function render(){
  if(!currentData.length){
    candleSeries.setData([]);
    volSeries.setData([]);
    smaSeries.setData([]);
    emaSeries.setData([]);
    bbMidSeries.setData([]);
    bbUpperSeries.setData([]);
    bbLowerSeries.setData([]);
    rsiSeries.setData([]);
    UI.lastCandle.textContent = '—';
    UI.statHigh.textContent = '—';
    UI.statLow.textContent = '—';
    UI.statRet.textContent = '—';
    return;
  }

  candleSeries.setData(currentData);

  // volume histogram colors
  const vol = currentData.map((d,i) => ({
    time: d.time,
    value: d.volume,
    color: (i === 0) ? 'rgba(152,167,189,0.35)' : (d.close >= currentData[i-1].close ? 'rgba(40,240,255,0.35)' : 'rgba(255,77,109,0.35)')
  }));
  volSeries.setData(UI.showVol.checked ? vol : []);

  const closes = currentData.map(d=>d.close);

  // SMA / EMA
  const sma = SMA(closes, 20);
  const ema = EMA(closes, 20);
  smaSeries.setData(UI.indSMA.checked ? currentData.map((d,i)=> (sma[i]==null? null : {time:d.time, value:sma[i]})).filter(Boolean) : []);
  emaSeries.setData(UI.indEMA.checked ? currentData.map((d,i)=> (ema[i]==null? null : {time:d.time, value:ema[i]})).filter(Boolean) : []);

  // Bollinger
  if(UI.indBB.checked){
    const bb = Bollinger(closes, 20, 2);
    bbMidSeries.setData(currentData.map((d,i)=> (bb.mid[i]==null? null : {time:d.time, value:bb.mid[i]})).filter(Boolean));
    bbUpperSeries.setData(currentData.map((d,i)=> (bb.upper[i]==null? null : {time:d.time, value:bb.upper[i]})).filter(Boolean));
    bbLowerSeries.setData(currentData.map((d,i)=> (bb.lower[i]==null? null : {time:d.time, value:bb.lower[i]})).filter(Boolean));
  } else {
    bbMidSeries.setData([]); bbUpperSeries.setData([]); bbLowerSeries.setData([]);
  }

  // RSI
  const rsi = RSI(closes, 14);
  rsiSeries.setData(UI.indRSI.checked ? currentData.map((d,i)=> (rsi[i]==null? null : {time:d.time, value:rsi[i]})).filter(Boolean) : []);

  // stats
  const last = currentData[currentData.length-1];
  UI.lastCandle.textContent = `${new Date(last.time*1000).toLocaleString()}  O:${fmtNum(last.open)} H:${fmtNum(last.high)} L:${fmtNum(last.low)} C:${fmtNum(last.close)}  V:${fmtNum(last.volume)}`;

  const high = Math.max(...currentData.map(d=>d.high));
  const low = Math.min(...currentData.map(d=>d.low));
  UI.statHigh.textContent = fmtNum(high);
  UI.statLow.textContent = fmtNum(low);
  UI.statRet.textContent = formatPct((last.close / currentData[0].open) - 1);

  // markers
  applyMarkers();
  // drawings (keep aligned)
  drawRedraw();
}

function updateTitle(){
  UI.titlePair.textContent = UI.pair.value;
  const r = UI.resolution.value === 'minute' ? 'Minute' : UI.resolution.value === 'hour' ? 'Hourly' : 'Daily';
  const tf = ({
    '1d':'1 Day','1m':'1 Month','6m':'6 Months','1y':'1 Year','5y':'5 Years','10y':'10 Years'
  })[UI.timeframe.value] || UI.timeframe.value;

  UI.titleMeta.textContent = `• ${r} • ${tf}`;
}

async function load(){
  stopLive(); // reset any existing polling
  updateTitle();
  setStatus('Loading…');
  const productId = UI.pair.value;
  const granularitySec = resolutionToGranularity(UI.resolution.value);

  const endSec = Math.floor(Date.now()/1000);
  const startSec = endSec - tfToSeconds(UI.timeframe.value);

  try{
    const rows = await fetchCandlesPaged({ productId, startSec, endSec, granularitySec });
    currentData = candlesToSeries(rows);

    // Coinbase can return empty for thin pairs; handle
    if(!currentData.length){
      setStatus('No data', 'danger');
    } else {
      setStatus('Ready');
    }

    render();
    renderDrawingList();
    drawRedraw();
    chart.timeScale().fitContent();
    rsiChart.timeScale().fitContent();
  } catch(e){
    console.error(e);
    setStatus('Error', 'danger');
    alert(e.message || String(e));
  }
}


// ===== Drawings (overlay canvas) =====
// NOTE: Lightweight Charts doesn't include built-in drawing tools; we render our own overlay.
// Shapes are stored in localStorage per pair+resolution+timeframe.
let drawMode = 'none'; // none|trend|hline|vline|rect|fib
let drawState = { step: 0, a: null, b: null }; // for 2-click tools
let drawings = []; // current view drawings
let hover = { x: null, y: null };
let selectedId = null;

function getDrawKey(){ return `${getMarkerKey()}|draw`; }

function readAllDrawings(){
  try{ return JSON.parse(localStorage.getItem(LS_DRAW_KEY) || '{}'); }catch{ return {}; }
}
function writeAllDrawings(obj){
  localStorage.setItem(LS_DRAW_KEY, JSON.stringify(obj));
}
function getDrawings(){
  const all = readAllDrawings();
  return all[getDrawKey()] || [];
}
function setDrawings(list){
  const all = readAllDrawings();
  all[getDrawKey()] = list;
  writeAllDrawings(all);
}

function setDrawMode(mode){
  drawMode = mode;
  drawState = { step: 0, a: null, b: null };
  selectedId = null;

  for(const b of UI.drawButtons){
    const m = b.dataset.draw;
    b.classList.toggle('active', m === mode);
  }
  drawRedraw();
}

function clearDrawings(){
  drawings = [];
  setDrawings(drawings);
  selectedId = null;
  renderDrawingList();
  drawRedraw();
}

function timeAtX(x){
  const t = chart.timeScale().coordinateToTime(x);
  if(t === null || t === undefined) return null;
  // t can be business day or unix. We use unix seconds, so normalize:
  if(typeof t === 'number') return t;
  // business day object
  const d = new Date(Date.UTC(t.year, t.month-1, t.day));
  return Math.floor(d.getTime()/1000);
}

function priceAtY(y){
  // use the series price scale for the main candle series
  const ps = candleSeries.priceScale();
  const p = ps.coordinateToPrice(y);
  if(p === null || p === undefined) return null;
  return p;
}

function xAtTime(time){
  const x = chart.timeScale().timeToCoordinate(time);
  return x;
}
function yAtPrice(price){
  const ps = candleSeries.priceScale();
  const y = ps.priceToCoordinate(price);
  return y;
}

function overlayResize(){
  const c = UI.drawOverlay;
  const rect = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.max(1, Math.floor(rect.width * dpr));
  c.height = Math.max(1, Math.floor(rect.height * dpr));
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  drawRedraw();
}

function drawCtx(){
  const ctx = UI.drawOverlay.getContext('2d');
  // reset transform to CSS px
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr,0,0,dpr,0,0);
  return ctx;
}

function drawLine(ctx, x1,y1,x2,y2, stroke, width=2, dash=null){
  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  if(dash) ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1,y1);
  ctx.lineTo(x2,y2);
  ctx.stroke();
  ctx.restore();
}

function drawRect(ctx, x1,y1,x2,y2, stroke, fill){
  const left = Math.min(x1,x2), top = Math.min(y1,y2);
  const w = Math.abs(x2-x1), h = Math.abs(y2-y1);
  ctx.save();
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(left, top, w, h);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawText(ctx, x,y, text, color){
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
  ctx.fillText(text, x+6, y-6);
  ctx.restore();
}

function colorFor(type){
  if(type === 'sell' || type === 'danger') return 'rgba(255,77,109,0.95)';
  return 'rgba(40,240,255,0.95)';
}

function addDrawing(shape){
  drawings = getDrawings();
  drawings.push(shape);
  setDrawings(drawings);
  renderDrawingList();
  drawRedraw();
}

function removeDrawing(id){
  drawings = getDrawings().filter(d => d.id !== id);
  setDrawings(drawings);
  if(selectedId === id) selectedId = null;
  renderDrawingList();
  drawRedraw();
}

function renderDrawingList(){
  drawings = getDrawings();
  if(!drawings.length){
    UI.drawingList.textContent = 'None yet.';
    UI.drawingList.classList.add('muted');
    return;
  }
  UI.drawingList.classList.remove('muted');
  UI.drawingList.innerHTML = '';
  for(const d of drawings.slice().reverse()){
    const div = document.createElement('div');
    div.className = 'markerItem';
    const label = d.kind.toUpperCase();
    const when = (d.t1 ? new Date(d.t1*1000).toLocaleString() : '—');
    div.innerHTML = `<div class="type">${label}</div>
      <div class="mono">${when}</div>`;
    div.style.cursor = 'pointer';
    div.addEventListener('click', () => {
      selectedId = d.id;
      drawRedraw();
    });

    const del = document.createElement('button');
    del.textContent = '×';
    del.className = 'btn btnGhost';
    del.style.padding = '4px 10px';
    del.style.borderRadius = '999px';
    del.style.marginLeft = '10px';
    del.title = 'Delete';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      removeDrawing(d.id);
    });

    const row = document.createElement('div');
    row.style.display='flex';
    row.style.alignItems='center';
    row.style.justifyContent='space-between';
    row.style.gap='10px';
    row.appendChild(div);
    row.appendChild(del);

    UI.drawingList.appendChild(row);
  }
}

function hitTest(x,y){
  // simplistic hit-test: find nearest line/rect edge by pixel distance
  const list = getDrawings();
  const dist2 = (ax,ay,bx,by)=> (ax-bx)*(ax-bx)+(ay-by)*(ay-by);
  let best = { id:null, d: Infinity };
  for(const d of list){
    if(d.kind === 'hline'){
      const yy = yAtPrice(d.p1); if(yy==null) continue;
      const dd = Math.abs(y-yy);
      if(dd < best.d && dd < 8) best = {id:d.id, d:dd};
    } else if(d.kind === 'vline'){
      const xx = xAtTime(d.t1); if(xx==null) continue;
      const dd = Math.abs(x-xx);
      if(dd < best.d && dd < 8) best = {id:d.id, d:dd};
    } else if(d.kind === 'trend'){
      const x1 = xAtTime(d.t1), y1 = yAtPrice(d.p1);
      const x2 = xAtTime(d.t2), y2 = yAtPrice(d.p2);
      if([x1,y1,x2,y2].some(v=>v==null)) continue;
      // distance point-to-segment
      const A = x - x1, B = y - y1, C = x2 - x1, D = y2 - y1;
      const dot = A*C + B*D;
      const len2 = C*C + D*D;
      const t = len2 ? Math.max(0, Math.min(1, dot/len2)) : 0;
      const px = x1 + t*C, py = y1 + t*D;
      const dd = Math.sqrt(dist2(x,y,px,py));
      if(dd < best.d && dd < 8) best = {id:d.id, d:dd};
    } else if(d.kind === 'rect' || d.kind === 'fib'){
      const x1 = xAtTime(d.t1), y1 = yAtPrice(d.p1);
      const x2 = xAtTime(d.t2), y2 = yAtPrice(d.p2);
      if([x1,y1,x2,y2].some(v=>v==null)) continue;
      const left = Math.min(x1,x2), right = Math.max(x1,x2);
      const top = Math.min(y1,y2), bottom = Math.max(y1,y2);
      // edges proximity
      const insideX = x>=left && x<=right;
      const insideY = y>=top && y<=bottom;
      if(insideX && (Math.abs(y-top)<8 || Math.abs(y-bottom)<8)){
        const dd = Math.min(Math.abs(y-top), Math.abs(y-bottom));
        if(dd < best.d) best = {id:d.id, d:dd};
      }
      if(insideY && (Math.abs(x-left)<8 || Math.abs(x-right)<8)){
        const dd = Math.min(Math.abs(x-left), Math.abs(x-right));
        if(dd < best.d) best = {id:d.id, d:dd};
      }
    }
  }
  return best.id;
}

function drawRedraw(previewPoint=null){
  const ctx = drawCtx();
  const c = UI.drawOverlay;
  const rect = c.getBoundingClientRect();
  ctx.clearRect(0,0,rect.width,rect.height);

  const list = getDrawings();

  // Draw stored shapes
  for(const d of list){
    const isSel = (d.id === selectedId);
    const stroke = isSel ? 'rgba(255,255,255,0.92)' : colorFor('buy');
    const strokeSoft = isSel ? 'rgba(255,255,255,0.55)' : 'rgba(40,240,255,0.55)';

    if(d.kind === 'hline'){
      const y = yAtPrice(d.p1); if(y==null) continue;
      drawLine(ctx, 0, y, rect.width, y, strokeSoft, 2, [6,6]);
      drawText(ctx, 6, y, fmtNum(d.p1), stroke);
    }
    if(d.kind === 'vline'){
      const x = xAtTime(d.t1); if(x==null) continue;
      drawLine(ctx, x, 0, x, rect.height, strokeSoft, 2, [6,6]);
      drawText(ctx, x, 16, new Date(d.t1*1000).toLocaleDateString(), stroke);
    }
    if(d.kind === 'trend'){
      const x1 = xAtTime(d.t1), y1 = yAtPrice(d.p1);
      const x2 = xAtTime(d.t2), y2 = yAtPrice(d.p2);
      if([x1,y1,x2,y2].some(v=>v==null)) continue;
      drawLine(ctx, x1,y1,x2,y2, strokeSoft, 2, null);
    }
    if(d.kind === 'rect'){
      const x1 = xAtTime(d.t1), y1 = yAtPrice(d.p1);
      const x2 = xAtTime(d.t2), y2 = yAtPrice(d.p2);
      if([x1,y1,x2,y2].some(v=>v==null)) continue;
      drawRect(ctx, x1,y1,x2,y2, strokeSoft, 'rgba(40,240,255,0.06)');
    }
    if(d.kind === 'fib'){
      const x1 = xAtTime(d.t1), y1 = yAtPrice(d.p1);
      const x2 = xAtTime(d.t2), y2 = yAtPrice(d.p2);
      if([x1,y1,x2,y2].some(v=>v==null)) continue;
      // fib levels between p1 and p2
      const levels = [0,0.236,0.382,0.5,0.618,0.786,1];
      const pTop = d.p1;
      const pBot = d.p2;
      const minP = Math.min(pTop,pBot), maxP = Math.max(pTop,pBot);
      for(const lv of levels){
        const p = pTop + (pBot - pTop)*lv;
        const yy = yAtPrice(p);
        if(yy==null) continue;
        drawLine(ctx, Math.min(x1,x2), yy, Math.max(x1,x2), yy, 'rgba(152,167,189,0.55)', 1, [4,6]);
        drawText(ctx, Math.max(x1,x2)+4, yy, `${Math.round(lv*100)}% ${fmtNum(p)}`, 'rgba(152,167,189,0.95)');
      }
      // bounding box faint
      drawRect(ctx, x1,y1,x2,y2, 'rgba(152,167,189,0.25)', 'rgba(7,11,18,0.02)');
    }
  }

  // Preview in-progress drawing
  if(drawMode !== 'none'){
    const a = drawState.a;
    const b = previewPoint;
    if(drawMode === 'hline' && b){
      drawLine(ctx, 0, b.y, rect.width, b.y, 'rgba(40,240,255,0.55)', 2, [6,6]);
    }
    if(drawMode === 'vline' && b){
      drawLine(ctx, b.x, 0, b.x, rect.height, 'rgba(40,240,255,0.55)', 2, [6,6]);
    }
    if((drawMode === 'trend' || drawMode === 'rect' || drawMode === 'fib') && a && b){
      if(drawMode === 'trend'){
        drawLine(ctx, a.x,a.y,b.x,b.y, 'rgba(40,240,255,0.55)', 2, null);
      } else {
        drawRect(ctx, a.x,a.y,b.x,b.y, 'rgba(40,240,255,0.45)', 'rgba(40,240,255,0.04)');
      }
    }
  }
}

function onOverlayPointerMove(e){
  const r = UI.drawOverlay.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  hover = {x,y};

  // show hover selection when in select mode
  if(drawMode === 'none'){
    const hit = hitTest(x,y);
    if(hit !== selectedId){
      selectedId = hit;
      drawRedraw();
    }
    return;
  }

  drawRedraw({x,y});
}

function onOverlayClick(e){
  const r = UI.drawOverlay.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;

  if(drawMode === 'none'){
    selectedId = hitTest(x,y);
    drawRedraw();
    return;
  }

  const t = timeAtX(x);
  const p = priceAtY(y);
  if(t == null || p == null) return;

  const nowId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);

  if(drawMode === 'hline'){
    addDrawing({ id: nowId, kind:'hline', t1:t, p1:p });
    return;
  }
  if(drawMode === 'vline'){
    addDrawing({ id: nowId, kind:'vline', t1:t, p1:p });
    return;
  }

  if(drawState.step === 0){
    drawState = { step: 1, a: {x,y,t,p}, b: null };
    drawRedraw({x,y});
    return;
  }
  if(drawState.step === 1){
    const a = drawState.a;
    const b = {x,y,t,p};
    if(drawMode === 'trend'){
      addDrawing({ id: nowId, kind:'trend', t1:a.t, p1:a.p, t2:b.t, p2:b.p });
    } else if(drawMode === 'rect'){
      addDrawing({ id: nowId, kind:'rect', t1:a.t, p1:a.p, t2:b.t, p2:b.p });
    } else if(drawMode === 'fib'){
      addDrawing({ id: nowId, kind:'fib', t1:a.t, p1:a.p, t2:b.t, p2:b.p });
    }
    drawState = { step: 0, a: null, b: null };
    return;
  }
}

function wireDrawingTools(){
  // buttons
  for(const b of UI.drawButtons){
    const mode = b.dataset.draw;
    b.addEventListener('click', () => setDrawMode(mode));
  }
  UI.clearDrawings.addEventListener('click', clearDrawings);

  // overlay events
  UI.drawOverlay.addEventListener('pointermove', onOverlayPointerMove);
  UI.drawOverlay.addEventListener('click', onOverlayClick);

  // redraw when chart viewport changes (pan/zoom)
  chart.timeScale().subscribeVisibleTimeRangeChange(() => drawRedraw());
  // redraw when price scale changes
  candleSeries.priceScale().subscribeVisibleLogicalRangeChange?.(() => drawRedraw());
  // fallback: redraw on crosshair move
  chart.subscribeCrosshairMove(() => drawRedraw());

  window.addEventListener('resize', overlayResize);
  overlayResize();
  drawings = getDrawings();
  renderDrawingList();
  setDrawMode('none');
}

// ===== Markers =====
function getMarkerKey(){
  return `${UI.pair.value}|${UI.resolution.value}|${UI.timeframe.value}`;
}
function readAllMarkers(){
  try{ return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); }catch{ return {}; }
}
function writeAllMarkers(obj){
  localStorage.setItem(LS_KEY, JSON.stringify(obj));
}
function getMarkers(){
  const all = readAllMarkers();
  return all[getMarkerKey()] || [];
}
function setMarkers(markers){
  const all = readAllMarkers();
  all[getMarkerKey()] = markers;
  writeAllMarkers(all);
}

function addMarker({time, type}){
  const markers = getMarkers();
  const label = (type === 'buy') ? 'BUY' : 'SELL';
  markers.push({ time, type, label });
  markers.sort((a,b)=>a.time-b.time);
  setMarkers(markers);
  applyMarkers();
}

function clearMarkers(){
  setMarkers([]);
  applyMarkers();
}

function applyMarkers(){
  const markers = getMarkers();

  const lw = markers.map(m => ({
    time: m.time,
    position: m.type === 'buy' ? 'belowBar' : 'aboveBar',
    color: m.type === 'buy' ? 'rgba(40,240,255,0.95)' : 'rgba(255,77,109,0.95)',
    shape: m.type === 'buy' ? 'arrowUp' : 'arrowDown',
    text: m.label,
  }));

  candleSeries.setMarkers(lw);

  // side list
  if(!markers.length){
    UI.markerList.textContent = 'None yet.';
    UI.markerList.classList.add('muted');
  } else {
    UI.markerList.classList.remove('muted');
    UI.markerList.innerHTML = '';
    for(const m of markers.slice().reverse()){
      const div = document.createElement('div');
      div.className = `markerItem ${m.type}`;
      const when = new Date(m.time*1000).toLocaleString();
      div.innerHTML = `<div class="type">${m.label}</div><div class="mono">${when}</div>`;
      UI.markerList.appendChild(div);
    }
  }
}

// ===== Live polling =====
function liveIntervalMs(){
  const r = UI.resolution.value;
  if(r === 'minute') return 15_000; // 15s poll
  if(r === 'hour') return 60_000;   // 1m poll
  return 5*60_000;                  // 5m poll
}

async function pollLatest(){
  const productId = UI.pair.value;
  const granularitySec = resolutionToGranularity(UI.resolution.value);
  const endSec = Math.floor(Date.now()/1000);
  const startSec = endSec - granularitySec*10; // last few candles

  try{
    const rows = await fetchCandlesPaged({ productId, startSec, endSec, granularitySec });
    const fresh = candlesToSeries(rows);
    if(!fresh.length) return;

    // merge into currentData by time
    const map = new Map(currentData.map(d => [d.time, d]));
    for(const c of fresh){ map.set(c.time, c); }
    currentData = Array.from(map.values()).sort((a,b)=>a.time-b.time);

    // keep only within timeframe
    const cutoff = endSec - tfToSeconds(UI.timeframe.value) - granularitySec;
    currentData = currentData.filter(d => d.time >= cutoff);

    // update series efficiently: for simplicity, re-render (still fast for typical sizes)
    render();
  } catch(e){
    console.warn('Live poll failed:', e);
    setStatus('Live error', 'danger');
  }
}

function startLive(){
  if(liveTimer) return;
  UI.toggleLive.textContent = 'Live: On';
  UI.toggleLive.classList.remove('btnGhost');
  setStatus('Live');
  liveTimer = setInterval(pollLatest, liveIntervalMs());
  pollLatest();
}
function stopLive(){
  if(liveTimer){
    clearInterval(liveTimer);
    liveTimer = null;
  }
  UI.toggleLive.textContent = 'Live: Off';
  UI.toggleLive.classList.add('btnGhost');
}

function toggleLive(){
  if(liveTimer) stopLive(); else startLive();
}

// ===== Wire up =====
makeChart();
updateTitle();
load();

// events
UI.refresh.addEventListener('click', load);
UI.pair.addEventListener('change', load);
UI.resolution.addEventListener('change', load);
UI.timeframe.addEventListener('change', load);
UI.toggleLive.addEventListener('click', toggleLive);

UI.clearMarkers.addEventListener('click', clearMarkers);

for(const el of [UI.indSMA, UI.indEMA, UI.indBB, UI.indRSI, UI.showVol]){
  el.addEventListener('change', render);
}
