// Price page: day-ahead price actuals vs. price forecasts built from any pair of a
// demand forecast and a renewables (wind + solar) forecast, run through a supply
// curve fitted on recent market data (price vs residual load = demand − wind − solar).
// Curves come from price.json (one per day, fitted only on data available before it).
(() => {
  const DATA_URLS = ['data/price.json', 'data/demand.json', 'data/supply.json'];
  const HOUR = 3600e3, DAY = 24 * HOUR, STEP = 15 * 60e3;
  const ns = 'http://www.w3.org/2000/svg';

  const DEMAND = [ // rows, most complex first
    ['level_seasonality_trend_weather_ext_holidays', 'LST + Ext. Weather + Holidays'],
    ['level_seasonality_trend_weather_holidays', 'LST + Weather + Holidays'],
    ['level_seasonality_trend_weather', 'LST + Weather'],
    ['level_seasonality_trend', 'Level Seasonality Trend'],
    ['smard_day_ahead', 'SMARD Day-Ahead (TSOs)'],
    ['actual', 'Actual demand'],
  ];
  const RENEWABLES = [ // columns
    ['weather_trend', 'Weather + Trend'],
    ['level_seasonality_trend', 'Level Seasonality Trend'],
    ['smard_day_ahead', 'SMARD Day-Ahead (TSOs)'],
    ['persistence_1d', 'Persistence (1 Day)'],
    ['actual', 'Actual wind & solar'],
  ];
  const PERSISTENCE = 'price_persistence';
  const PALETTE = ['#a6611a', '#6b3fa0', '#d64027', '#1b69a5', '#0c7d5a', '#c2185b', '#0097a7', '#e08b00', '#5d6d7e'];
  const DEFAULT = ['level_seasonality_trend_weather_ext_holidays|weather_trend', 'smard_day_ahead|smard_day_ahead', 'actual|actual'];

  const $ = (sel) => document.querySelector(sel);
  const curve = { wrap: $('#curve-panel .chart-wrap'), svg: $('#curve-chart'), tip: $('#curve-panel .chart-tip'), status: $('#curve-status') };
  const pc = { wrap: $('#price-panel .chart-wrap'), svg: $('#price-chart'), tip: $('#price-panel .chart-tip'), status: $('#price-status') };
  const tabs = [...document.querySelectorAll('#price-panel .view-tabs button')];
  const scoreTabs = [...document.querySelectorAll('.score-tabs button')];
  const windowSlider = $('#window-slider');
  const windowLabel = $('#window-label');
  const momentSlider = $('#moment-slider');
  const momentLabel = $('#moment-label');
  const momentReadout = $('#moment-readout');
  const matrix = $('#combo-matrix');
  const tbody = $('#model-table tbody');
  const statsNote = $('#stats-note');
  const persistenceBox = $('#persistence-choice');

  let price;            // { map: Map(t -> EUR/MWh), start, end }
  let curves = [];      // [{ from, x: [GW], y: [EUR/MWh] }] sorted by from
  let curveWindow = 28, curveLag = 2;
  let inputs;           // { live|backtest: { demand: {key: Map}, res: {key: Map} } } (MW)
  let actualResidual;   // Map(t -> GW)
  let combos = [];      // { key, d, r, label, color, selected, cache: { live, backtest }, stats }
  let scoreMode = 'backtest';
  let days = 2, moment;
  const lastSize = { curve: '', price: '' };

  const el = (tag, attrs = {}) => {
    const node = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
    return node;
  };
  const text = (x, y, str, attrs = {}) => { const t = el('text', { x, y, class: 'axis-text', ...attrs }); t.textContent = str; return t; };
  const eur = (v) => `${v.toFixed(1)} €`;
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmt = (t, withTime = true) => {
    const d = new Date(t);
    const date = `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}`;
    return withTime ? `${date} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` : date;
  };
  // A regular 15-minute block { start, values_mw } (nulls for gaps) as Map(time -> value).
  const blockMap = (block, from = -Infinity) => {
    const map = new Map();
    if (!block) return map;
    const t0 = Date.parse(block.start);
    block.values_mw.forEach((v, i) => { const t = t0 + i * STEP; if (v != null && t >= from) map.set(t, v); });
    return map;
  };
  const sumMaps = (a, b) => { const out = new Map(); a.forEach((v, t) => { if (b.has(t)) out.set(t, v + b.get(t)); }); return out; };
  const shiftMap = (m, by) => { const out = new Map(); m.forEach((v, t) => out.set(t + by, v)); return out; };

  // ---- Data ----
  function prepare(pr, dem, sup) {
    const from = Date.parse(pr.price.start);
    price = { map: blockMap(pr.price) };
    const pt = [...price.map.keys()];
    price.start = pt[0]; price.end = pt.at(-1);
    curves = (pr.curves || []).map((c) => ({ from: Date.parse(c.from), x: c.x, y: c.y, level: c.level || 0 })).sort((a, b) => a.from - b.from);
    curveWindow = pr.curve_window_days || 28; curveLag = pr.curve_lag_days || 2;

    const supStart = Date.parse(sup.start), actualEnd = Date.parse(sup.actual_end);
    const supMap = (values) => blockMap({ start: sup.start, values_mw: values });
    const actualWS = new Map();
    const solar = supMap(sup.actual_mw.solar), wind = supMap(sup.actual_mw.wind);
    solar.forEach((v, t) => { if (t <= actualEnd && wind.has(t)) actualWS.set(t, v + wind.get(t)); });
    const actualDemand = blockMap(dem.actuals, Math.min(from, supStart) - curveWindow * DAY - curveLag * DAY);
    actualResidual = new Map();
    actualDemand.forEach((v, t) => { if (actualWS.has(t)) actualResidual.set(t, (v - actualWS.get(t)) / 1000); });

    const wsOf = (key) => {
      const cats = sup.res?.forecast_by_category_mw?.[key];
      return cats ? sumMaps(supMap(cats.solar), supMap(cats.wind)) : new Map();
    };
    const shared = {
      demand: { smard_day_ahead: blockMap(dem.forecasts?.smard_day_ahead), actual: actualDemand },
      res: { smard_day_ahead: wsOf('smard_day_ahead'), persistence_1d: shiftMap(actualWS, DAY), actual: actualWS },
    };
    const live = { demand: { ...shared.demand }, res: { ...shared.res } };
    const back = { demand: { ...shared.demand }, res: { ...shared.res } };
    DEMAND.forEach(([k]) => {
      if (!(k in live.demand)) live.demand[k] = blockMap(dem.forecasts?.[k]);
      if (!(k in back.demand)) back.demand[k] = blockMap(pr.backtest?.demand?.[k]);
    });
    RENEWABLES.forEach(([k]) => {
      if (!(k in live.res)) live.res[k] = wsOf(k);
      if (!(k in back.res)) back.res[k] = blockMap(pr.backtest?.wind_solar?.[k]);
    });
    inputs = { live, backtest: back };

    const dLabel = Object.fromEntries(DEMAND), rLabel = Object.fromEntries(RENEWABLES);
    combos = DEMAND.flatMap(([d]) => RENEWABLES.map(([r]) => ({
      key: `${d}|${r}`, d, r, label: `${dLabel[d]} × ${rLabel[r]}`, selected: DEFAULT.includes(`${d}|${r}`), cache: {},
    })));
    combos.push({ key: PERSISTENCE, label: 'Price persistence (1 day)', selected: true, cache: {}, color: '#b4b4ae', dashed: true });
    combos.filter((c) => c.selected && c.key !== PERSISTENCE).forEach(assignColor);
    moment = price.end;
  }

  function curveAt(t) {
    let lo = 0, hi = curves.length - 1, best = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (curves[mid].from <= t) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    return curves[best];
  }
  function priceOn(c, gw) {
    const { x, y } = c;
    if (gw <= x[0]) return y[0];
    if (gw >= x.at(-1)) return y.at(-1);
    let lo = 0, hi = x.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (x[mid] <= gw) lo = mid; else hi = mid; }
    return y[lo] + ((gw - x[lo]) / (x[hi] - x[lo])) * (y[hi] - y[lo]);
  }
  // Price forecast series (Map) of a combo in a mode; residual load at t gives the price on the day's curve.
  function series(c, mode) {
    if (c.cache[mode]) return c.cache[mode];
    const out = new Map();
    if (c.key === PERSISTENCE) price.map.forEach((v, t) => out.set(t + DAY, v));
    else {
      const dm = inputs[mode].demand[c.d], rm = inputs[mode].res[c.r];
      dm.forEach((v, t) => { if (t >= price.start - DAY && rm.has(t)) out.set(t, priceOn(curveAt(t), (v - rm.get(t)) / 1000)); });
    }
    c.cache[mode] = out;
    return out;
  }
  function residualOf(c, t) {
    if (c.key === PERSISTENCE) return null;
    const dm = inputs.live.demand[c.d], rm = inputs.live.res[c.r];
    return dm.has(t) && rm.has(t) ? (dm.get(t) - rm.get(t)) / 1000 : null;
  }

  function assignColor(c) {
    const used = new Set(combos.filter((o) => o.color && o !== c && o.key !== PERSISTENCE).map((o) => o.color));
    c.color = c.key === 'actual|actual' ? '#5f5f5a' : PALETTE.find((p) => !used.has(p)) || PALETTE[0];
    c.dashed = c.key === 'actual|actual';
  }
  const shown = () => combos.filter((c) => c.selected);

  // ---- Scoring: same rule as the other pages (intervals shared by every ticked forecast with past data) ----
  function score(pairs) {
    const n = pairs.length;
    if (!n) return null;
    let abs = 0, sq = 0, bias = 0, mean = 0, tot = 0;
    pairs.forEach(([, a]) => { mean += a / n; });
    pairs.forEach(([f, a]) => { const e = f - a; abs += Math.abs(e); sq += e * e; bias += e; tot += (a - mean) ** 2; });
    return { n, r2: 1 - sq / tot, mae: abs / n, rmse: Math.sqrt(sq / n), bias: bias / n };
  }
  function scoreAll() {
    const past = (m) => [...m.keys()].filter((t) => price.map.has(t));
    const scorable = combos.filter((c) => past(series(c, scoreMode)).length);
    const ticked = scorable.filter((c) => c.selected);
    const base = ticked.length ? ticked : scorable;
    let common = base.length ? past(series(base[0], scoreMode)) : [];
    base.slice(1).forEach((c) => { const m = series(c, scoreMode); common = common.filter((t) => m.has(t)); });
    combos.forEach((c) => {
      const m = series(c, scoreMode);
      c.stats = common.length && common.every((t) => m.has(t)) ? score(common.map((t) => [m.get(t), price.map.get(t)])) : null;
    });
    statsNote.textContent = common.length
      ? `${scoreMode === 'backtest' ? 'BACKTEST: DEMAND AND RENEWABLES MODELS TRAINED ONLY ON DATA BEFORE THE WINDOW' : 'LIVE: LATEST FORECAST ISSUED BEFORE EACH INTERVAL'} · ${fmt(common[0], false)} – ${fmt(common.at(-1), false)} · SAME ${common.length.toLocaleString('en-GB')} INTERVALS FOR EVERY CELL WITH A VALUE (– = NOT AVAILABLE FOR ALL OF THEM; UNTICK A FORECAST WITH A SHORT HISTORY TO WIDEN THE WINDOW) · SUPPLY CURVE PER DAY FITTED ON THE ${curveWindow} DAYS ENDING ${curveLag} DAYS BEFORE, LEVEL-SHIFTED BY ITS ERROR OVER THE LAST 3 OF THEM · ACTUAL × ACTUAL = THE CURVE'S OWN ERROR`
      : 'NO OVERLAP OF FORECASTS AND ACTUAL PRICES YET';
    renderScores();
  }

  // ---- Matrix (picker) and stats table ----
  function buildMatrix() {
    matrix.querySelector('thead').innerHTML = `<tr><th scope="col">Demand ↓ &nbsp;Renewables →</th>${RENEWABLES.map(([, l]) => `<th scope="col">${l}</th>`).join('')}</tr>`;
    const body = matrix.querySelector('tbody');
    body.replaceChildren();
    DEMAND.forEach(([d, label]) => {
      const row = document.createElement('tr');
      row.innerHTML = `<th scope="row">${label}</th>`;
      RENEWABLES.forEach(([r]) => {
        const c = combos.find((o) => o.key === `${d}|${r}`);
        const td = document.createElement('td');
        td.innerHTML = `<label class="combo-cell" title="${c.label}"><input type="checkbox" ${c.selected ? 'checked' : ''} /><span class="swatch"></span><span class="mae">–</span></label>`;
        td.querySelector('input').addEventListener('change', (e) => toggle(c, e.target.checked));
        c.cell = td.querySelector('.combo-cell');
        row.append(td);
      });
      body.append(row);
    });
    persistenceBox.addEventListener('change', (e) => toggle(combos.find((c) => c.key === PERSISTENCE), e.target.checked));
  }
  function toggle(c, on) {
    c.selected = on;
    if (c.key !== PERSISTENCE) { if (on) assignColor(c); else c.color = null; }
    scoreAll(); updateSlider(); drawAll();
  }
  function renderScores() {
    const valued = combos.filter((c) => c.stats && c.key !== PERSISTENCE);
    const best = valued.length ? valued.reduce((a, b) => (b.stats.mae < a.stats.mae ? b : a)) : null;
    combos.forEach((c) => {
      if (!c.cell) return;
      c.cell.querySelector('.mae').textContent = c.stats ? `${c.stats.mae.toFixed(1)} €` : '–';
      c.cell.querySelector('.swatch').style.background = c.selected ? c.color : 'transparent';
      c.cell.classList.toggle('is-best', c === best);
    });
    tbody.replaceChildren();
    shown().forEach((c) => {
      const st = c.stats;
      const row = document.createElement('tr');
      const texts = st ? [st.r2.toFixed(3), eur(st.mae), eur(st.rmse), `${st.bias >= 0 ? '+' : '−'}${eur(Math.abs(st.bias))}`, st.n.toLocaleString('en-GB')] : ['–', '–', '–', '–', '0'];
      row.innerHTML = `<td><span class="legend-line${c.dashed ? ' is-dashed' : ''}" style="--line:${c.color}"></span> ${c.label}</td>${texts.map((t) => `<td>${t}</td>`).join('')}`;
      tbody.append(row);
    });
  }

  // ---- Time window (last actual price centred by default) ----
  const lastOf = (c) => { const ts = [...series(c, 'live').keys()]; return ts.length ? Math.max(...ts) : price.end; };
  const centredEnd = () => price.end + (days * DAY) / 2;
  const maxEnd = () => Math.max(centredEnd(), ...shown().map(lastOf));
  const minEnd = () => Math.min(price.start + days * DAY, centredEnd());
  function updateSlider() {
    windowSlider.max = Math.max(0, Math.round((maxEnd() - minEnd()) / HOUR));
    windowSlider.value = Math.round((centredEnd() - minEnd()) / HOUR);
  }
  const windowEnd = () => maxEnd() - (Number(windowSlider.max) - Number(windowSlider.value)) * HOUR;
  const momentMax = () => Math.max(price.end, ...shown().map(lastOf));
  function setMoment(t) {
    moment = Math.max(price.start, Math.min(momentMax(), Math.round(t / STEP) * STEP));
    momentSlider.max = Math.round((momentMax() - price.start) / STEP);
    momentSlider.value = Math.round((moment - price.start) / STEP);
  }

  const size = (c) => ({ w: Math.max(1, Math.round(c.wrap.clientWidth)), h: Math.max(1, Math.round(c.wrap.clientHeight)) });
  function placeTip(c, event) {
    const box = c.svg.getBoundingClientRect();
    const left = event.clientX - box.left;
    c.tip.hidden = false;
    c.tip.style.left = `${left > box.width / 2 ? left - c.tip.offsetWidth - 12 : left + 12}px`;
    c.tip.style.top = '8px';
  }
  const niceStep = (span) => [10, 20, 25, 50, 100, 200, 250, 500].find((s) => span / s <= 7) || 1000;

  // ---- Right: price over time ----
  function drawPrice() {
    const { w, h } = size(pc);
    if (w < 80 || h < 80) return;
    lastSize.price = `${w}x${h}`;
    const { svg } = pc;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();
    pc.tip.hidden = true;
    const t1 = windowEnd(), t0 = t1 - days * DAY;
    windowLabel.textContent = `${fmt(t0)} – ${fmt(t1)}`;
    const lines = shown().map((c) => ({ c, m: series(c, 'live') }));
    const pad = { l: 46, r: 12, t: 14, b: 28 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const times = [];
    for (let t = Math.ceil(t0 / STEP) * STEP; t <= t1; t += STEP) times.push(t);
    const vals = [];
    times.forEach((t) => { if (price.map.has(t)) vals.push(price.map.get(t)); lines.forEach(({ m }) => { if (m.has(t)) vals.push(m.get(t)); }); });
    if (!vals.length) { pc.status.textContent = 'No data in this window'; pc.status.classList.remove('is-hidden'); return; }
    pc.status.classList.add('is-hidden');
    const lo = Math.min(0, ...vals), hi = Math.max(...vals);
    const step = niceStep(hi - lo);
    const yMin = Math.floor(lo / step) * step, yMax = Math.ceil((hi + (hi - lo) * 0.05) / step) * step;
    const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * pw;
    const y = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * ph;
    if (price.end < t1) {
      const xs = Math.max(pad.l, x(price.end));
      svg.append(el('rect', { x: xs, y: pad.t, width: pad.l + pw - xs, height: ph, fill: '#efefeb' }));
    }
    for (let v = yMin; v <= yMax; v += step) {
      svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(v), y2: y(v), stroke: v === 0 ? '#9a9a96' : '#d2d2ce' }));
      svg.append(text(pad.l - 7, y(v) + 3, `${v} €`, { 'text-anchor': 'end' }));
    }
    let tick = { 1: 3, 2: 6, 7: 24, 14: 48 }[days] * HOUR;
    while (pw / ((t1 - t0) / tick) < 70) tick *= 2;
    for (let t = Math.ceil(t0 / tick) * tick; t <= t1; t += tick) {
      svg.append(el('line', { x1: x(t), x2: x(t), y1: pad.t, y2: pad.t + ph, stroke: '#e3e3df' }));
      svg.append(text(x(t), h - 9, tick < DAY ? fmt(t).slice(-5) === '00:00' ? fmt(t, false) : fmt(t).slice(-5) : fmt(t, false), { 'text-anchor': 'middle' }));
    }
    if (price.end >= t0 && price.end <= t1) {
      svg.append(el('line', { x1: x(price.end), x2: x(price.end), y1: pad.t, y2: pad.t + ph, stroke: '#171717', 'stroke-dasharray': '2 3' }));
      svg.append(text(x(price.end) + 5, pad.t + 10, 'LAST ACTUAL'));
    }
    const path = (m) => {
      let d = '', prev = null;
      times.forEach((t) => {
        if (!m.has(t)) { prev = null; return; }
        d += `${prev === null ? 'M' : 'L'}${x(t).toFixed(1)},${y(m.get(t)).toFixed(1)}`;
        prev = t;
      });
      return d;
    };
    [...lines].reverse().forEach(({ c, m }) => svg.append(el('path', {
      d: path(m), fill: 'none', stroke: c.color, 'stroke-width': 1.6, 'stroke-dasharray': c.dashed ? '5 4' : 'none', 'stroke-linejoin': 'round',
    })));
    svg.append(el('path', { d: path(price.map), fill: 'none', stroke: '#111', 'stroke-width': 1.6 }));
    if (moment >= t0 && moment <= t1) {
      svg.append(el('line', { x1: x(moment), x2: x(moment), y1: pad.t, y2: pad.t + ph, stroke: '#171717', 'stroke-width': 1.5 }));
      svg.append(el('circle', { cx: x(moment), cy: pad.t, r: 3.5, fill: '#171717' }));
    }
    svg.append(el('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'none', stroke: '#b8b8b4' }));

    const cross = el('line', { y1: pad.t, y2: pad.t + ph, stroke: '#171717', opacity: 0 });
    const hit = el('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'transparent' });
    svg.append(cross, hit);
    const timeFrom = (event) => {
      const box = svg.getBoundingClientRect();
      const px = (event.clientX - box.left) * (w / box.width);
      return Math.round((t0 + ((px - pad.l) / pw) * (t1 - t0)) / STEP) * STEP;
    };
    hit.addEventListener('pointermove', (event) => {
      const t = timeFrom(event);
      cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t)); cross.setAttribute('opacity', 0.5);
      const a = price.map.get(t);
      const rows = [`<div class="tip-row"><span class="swatch" style="background:#111"></span>Actual<b>${a == null ? '–' : eur(a)}</b></div>`]
        .concat(lines.map(({ c, m }) => {
          const v = m.get(t);
          const err = v != null && a != null ? ` <i>${v >= a ? '+' : '−'}${Math.abs(v - a).toFixed(0)}</i>` : '';
          return `<div class="tip-row"><span class="swatch" style="background:${c.color}"></span>${c.label}<b>${v == null ? '–' : eur(v)}${err}</b></div>`;
        }));
      pc.tip.innerHTML = `<div class="tip-head">${fmt(t)} UTC${t > price.end ? ' · FORECAST' : ''}</div>${rows.join('')}<div class="tip-foot">€/MWH · CLICK FOR SUPPLY CURVE</div>`;
      placeTip(pc, event);
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('opacity', 0); pc.tip.hidden = true; });
    hit.addEventListener('click', (event) => { setMoment(timeFrom(event)); drawAll(); });

    $('#price-legend').innerHTML = '<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Actual day-ahead price</span>'
      + '<span class="legend-item"><span class="legend-shade"></span>Forecast period</span>'
      + '<span class="legend-item"><span class="legend-line" style="--line:#171717;width:2px;height:12px"></span>Supply-curve moment</span>';
  }

  // ---- Left: supply curve at the moment, with the points it was fitted on ----
  function drawCurve() {
    const { w, h } = size(curve);
    if (w < 80 || h < 80) return;
    lastSize.curve = `${w}x${h}`;
    const { svg } = curve;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();
    curve.tip.hidden = true;
    curve.status.classList.add('is-hidden');
    const c = curveAt(moment);
    const fitEnd = c.from - curveLag * DAY, fitStart = fitEnd - curveWindow * DAY;
    const pts = [];
    actualResidual.forEach((r, t) => { if (t >= fitStart && t < fitEnd && price.map.has(t)) pts.push([r, price.map.get(t)]); });
    const actualR = actualResidual.get(moment), actualP = price.map.get(moment);
    const marks = shown().map((o) => ({ o, r: residualOf(o, moment), p: series(o, 'live').get(moment) })).filter((m) => m.p != null);
    momentReadout.textContent = `${fmt(moment)} UTC · ${moment <= price.end ? 'ACTUAL' : 'FORECAST'}`;
    momentLabel.textContent = fmt(moment);

    const xsAll = [...pts.map((p) => p[0]), ...c.x, ...marks.filter((m) => m.r != null).map((m) => m.r)];
    if (actualR != null) xsAll.push(actualR);
    const sortedP = pts.map((p) => p[1]).sort((a, b) => a - b);
    const q = (f) => (sortedP.length ? sortedP[Math.floor(f * (sortedP.length - 1))] : 0);
    // Scale to the bulk of the market (1st-97.5th percentile); rare scarcity spikes run off the top.
    const ysAll = [q(0.01), q(0.975), ...marks.map((m) => m.p)];
    if (actualP != null) ysAll.push(actualP);
    const xMin = Math.floor(Math.min(...xsAll) / 10) * 10, xMax = Math.ceil(Math.max(...xsAll) / 10) * 10;
    const ylo = Math.min(0, ...ysAll), yhi = Math.max(...ysAll);
    const step = niceStep(yhi - ylo);
    const yMin = Math.floor(ylo / step) * step, yMax = Math.ceil((yhi + (yhi - ylo) * 0.04) / step) * step;
    const pad = { l: 46, r: 12, t: 14, b: 28 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const x = (v) => pad.l + ((v - xMin) / (xMax - xMin)) * pw;
    const y = (v) => pad.t + (1 - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * ph;
    for (let v = yMin; v <= yMax; v += step) {
      svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(v), y2: y(v), stroke: v === 0 ? '#9a9a96' : '#d2d2ce' }));
      svg.append(text(pad.l - 7, y(v) + 3, `${v} €`, { 'text-anchor': 'end' }));
    }
    const xStep = pw / ((xMax - xMin) / 10) < 34 ? 20 : 10;
    for (let v = xMin; v <= xMax; v += xStep) {
      svg.append(el('line', { x1: x(v), x2: x(v), y1: pad.t, y2: pad.t + ph, stroke: '#e3e3df' }));
      if (v < xMax && x(xMax) - x(v) < 44) continue;
      svg.append(text(x(v), h - 9, v === xMax ? `${v} GW` : `${v}`, { 'text-anchor': v === xMax ? 'end' : 'middle' }));
    }
    const dots = el('g', { fill: '#8a8a86', 'fill-opacity': 0.22 });
    pts.forEach(([r, p]) => { if (p >= yMin && p <= yMax) dots.append(el('circle', { cx: x(r).toFixed(1), cy: y(p).toFixed(1), r: 1.6 })); });
    svg.append(dots);
    const line = c.x.map((v, i) => `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(c.y[i]).toFixed(1)}`).join('');
    svg.append(el('path', { d: `M${pad.l},${y(c.y[0]).toFixed(1)}L${x(c.x[0]).toFixed(1)},${y(c.y[0]).toFixed(1)}${line.replace(/^M/, 'L')}L${pad.l + pw},${y(c.y.at(-1)).toFixed(1)}`, fill: 'none', stroke: '#111', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    svg.append(el('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'none', stroke: '#b8b8b4' }));
    marks.forEach(({ o, r, p }) => {
      if (r == null) { // price persistence has no residual load: mark the price level only
        svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(p), y2: y(p), stroke: o.color, 'stroke-dasharray': '5 4' }));
        return;
      }
      svg.append(el('circle', { cx: x(r), cy: y(p), r: 5, fill: o.color, stroke: '#fafaf8', 'stroke-width': 1.5 }));
    });
    if (actualR != null && actualP != null) {
      svg.append(el('circle', { cx: x(actualR), cy: y(actualP), r: 6, fill: 'none', stroke: '#111', 'stroke-width': 2 }));
    } else if (actualP != null) {
      svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(actualP), y2: y(actualP), stroke: '#111', 'stroke-dasharray': '2 3' }));
    }
    svg.append(text(pad.l + 6, pad.t + 12, `CURVE FITTED ${fmt(fitStart, false)} – ${fmt(fitEnd - STEP, false)} · SHIFTED ${c.level >= 0 ? '+' : '−'}${Math.abs(c.level).toFixed(0)} € (LAST 3 DAYS)`, { fill: '#111' }));

    // Hover: price on the curve at that residual load.
    const hit = el('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'transparent' });
    svg.append(hit);
    hit.addEventListener('pointermove', (event) => {
      const box = svg.getBoundingClientRect();
      const gwAt = xMin + (((event.clientX - box.left) * (w / box.width) - pad.l) / pw) * (xMax - xMin);
      const rows = marks.map(({ o, r, p }) => `<div class="tip-row"><span class="swatch" style="background:${o.color}"></span>${o.label}<b>${eur(p)}${r == null ? '' : ` @ ${r.toFixed(1)} GW`}</b></div>`).join('');
      curve.tip.innerHTML = `<div class="tip-head">CURVE AT ${gwAt.toFixed(1)} GW: ${eur(priceOn(c, gwAt))}</div>`
        + `${actualP != null ? `<div class="tip-row"><span class="swatch" style="background:#111"></span>Actual<b>${eur(actualP)}${actualR != null ? ` @ ${actualR.toFixed(1)} GW` : ''}</b></div>` : ''}${rows}`
        + '<div class="tip-foot">€/MWH · RESIDUAL LOAD = DEMAND − WIND − SOLAR</div>';
      placeTip(curve, event);
    });
    hit.addEventListener('pointerleave', () => { curve.tip.hidden = true; });

    $('#curve-legend').innerHTML = '<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Fitted supply curve</span>'
      + '<span class="legend-item"><span class="swatch" style="background:#8a8a86;opacity:.5;border-radius:50%"></span>Quarter-hours it was fitted on</span>'
      + '<span class="legend-item"><span class="swatch" style="border:2px solid #111;border-radius:50%;width:8px;height:8px"></span>Actual</span>'
      + '<span class="legend-item"><span class="swatch" style="background:#6b6b68;border-radius:50%"></span>Ticked forecasts</span>';
    $('#curve-note').textContent = 'SHAPE: MEDIAN PRICE PER 1 GW OF RESIDUAL LOAD OVER 28 DAYS, FORCED TO RISE (ISOTONIC FIT) · LEVEL: SHIFTED BY ITS MEDIAN ERROR OVER THE LAST 3 DAYS, SO IT FOLLOWS FUEL AND NEIGHBOURING-MARKET PRICES · REFITTED DAILY · NO ASSUMED PLANT CAPACITIES OR COSTS';
  }

  // Tomorrow at a glance: the auction result once published, else the forecast pair with
  // the lowest backtest error among those covering the whole day.
  function showTomorrow(generatedAt) {
    const when = Tomorrow.day(generatedAt);
    const auction = Tomorrow.stats((t) => price.map.get(t) ?? null, when);
    let st = auction, source = 'DAY-AHEAD AUCTION RESULT', errorNote = 'PUBLISHED PRICES', values = (t) => price.map.get(t);
    if (!auction) {
      // Backtest MAE of every pair on the intervals all of them share.
      const scorable = combos.filter((c) => c.key !== PERSISTENCE && [...series(c, 'backtest').keys()].some((t) => price.map.has(t)));
      let common = scorable.length ? [...series(scorable[0], 'backtest').keys()].filter((t) => price.map.has(t)) : [];
      scorable.slice(1).forEach((c) => { const m = series(c, 'backtest'); common = common.filter((t) => m.has(t)); });
      const mae = (c) => { const m = series(c, 'backtest'); return common.reduce((a, t) => a + Math.abs(m.get(t) - price.map.get(t)), 0) / common.length; };
      const ranked = scorable.map((c) => ({ c, mae: common.length ? mae(c) : Infinity })).sort((a, b) => a.mae - b.mae);
      const pick = ranked.find(({ c }) => Tomorrow.stats((t) => series(c, 'live').get(t) ?? null, when));
      if (!pick) return;
      values = (t) => series(pick.c, 'live').get(t);
      st = Tomorrow.stats((t) => values(t) ?? null, when);
      source = `FORECAST: ${pick.c.label.toUpperCase()} (BEST BACKTEST)`;
      errorNote = Number.isFinite(pick.mae) ? `TYPICAL ERROR ±${pick.mae.toFixed(0)} €/MWH` : '';
    }
    let below = 0;
    for (let t = when.start; t < when.end; t += STEP) { const v = values(t); if (v != null && v < 0) below += 0.25; }
    Tomorrow.render(document.querySelector('#tomorrow'), {
      when,
      source,
      tiles: [
        { label: 'AVERAGE PRICE', value: st.avg.toFixed(0), unit: '€/MWH', sub: errorNote },
        { label: 'PEAK', value: st.max.toFixed(0), unit: '€/MWH', sub: `AT ${Tomorrow.time(st.maxT)} UTC` },
        { label: 'LOW', value: st.min.toFixed(0), unit: '€/MWH', sub: `AT ${Tomorrow.time(st.minT)} UTC` },
        { label: 'NEGATIVE PRICES', value: below % 1 ? below.toFixed(2) : String(below), unit: 'HOURS', sub: below ? 'PRICE BELOW 0 €/MWH' : 'NONE EXPECTED' },
      ],
    });
  }

  function drawAll() {
    if (!price) return;
    drawCurve();
    drawPrice();
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => {
    days = Number(tab.dataset.days);
    tabs.forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
    updateSlider(); drawAll();
  }));
  scoreTabs.forEach((tab) => tab.addEventListener('click', () => {
    scoreMode = tab.dataset.scores;
    scoreTabs.forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
    if (price) scoreAll();
  }));
  windowSlider.addEventListener('input', drawAll);
  momentSlider.addEventListener('input', () => { moment = price.start + Number(momentSlider.value) * STEP; drawAll(); });
  new ResizeObserver(() => {
    if (!price) return;
    const a = size(curve), b = size(pc);
    if (`${a.w}x${a.h}` !== lastSize.curve || `${b.w}x${b.h}` !== lastSize.price) drawAll();
  }).observe(document.querySelector('.pair-page'));

  Promise.all(DATA_URLS.map((url) => fetch(url, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(`Could not load data (${r.status})`); return r.json(); })))
    .then(([pr, dem, sup]) => {
      if (!pr.price?.values_mw?.length || !pr.curves?.length) throw new Error('The data contains no prices yet.');
      prepare(pr, dem, sup);
      buildMatrix();
      scoreAll();
      updateSlider();
      setMoment(moment);
      drawAll();
      showTomorrow(Date.parse(pr.generated_at));
      $('#updated-on').textContent = `LAST UPDATED: ${fmt(Date.parse(pr.generated_at), false)} ${new Date(pr.generated_at).getUTCFullYear()}`;
    })
    .catch((error) => {
      [curve.status, pc.status].forEach((s) => { s.textContent = `Data unavailable — ${error.message}`; });
      console.error(error);
    });
})();
