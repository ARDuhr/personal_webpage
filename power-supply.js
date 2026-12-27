// Supply page: supply curve at a chosen moment, and renewable supply (solar + wind +
// biomass & hydro) actuals vs. the forecasts ticked in the table. Generation data:
// SMARD (DE-LU). The supply curve is the one the price page uses: price vs residual
// load (demand − wind − solar), fitted on recent market data (price.json). At a given
// moment, that moment's wind and solar come first at zero cost and shift the rest
// of the market's curve to the right; demand crosses it at the implied price.
(() => {
  const DATA_URLS = ['data/supply.json', 'data/demand.json', 'data/price.json'];
  const HOUR = 3600e3, DAY = 24 * HOUR, STEP = 15 * 60e3;
  const ns = 'http://www.w3.org/2000/svg';

  // Renewables forecasts: most complex first, benchmarks last (dashed).
  const LABELS = {
    weather_trend: 'Weather + Trend',
    level_seasonality_trend: 'Level Seasonality Trend',
    smard_day_ahead: 'SMARD Day-Ahead (TSOs)',
    persistence_1d: 'Persistence (1 Day)',
  };
  const ORDER = ['weather_trend', 'level_seasonality_trend', 'smard_day_ahead', 'persistence_1d'];
  const COLOR = { weather_trend: '#d64027', level_seasonality_trend: '#1b69a5', smard_day_ahead: '#5f5f5a', persistence_1d: '#b4b4ae' };
  const BENCHMARKS = new Set(['smard_day_ahead', 'persistence_1d']);
  const COLORS = ['#c2185b', '#5d6d7e', '#0097a7'];
  const PERSISTENCE = 'persistence_1d';
  const RES = ['solar', 'wind', 'bio_hydro'];

  const SOLAR = '#eda100', WIND = '#2a78d6';
  // Demand for the curve: the actual, else the best available demand forecast.
  const DEMAND_ORDER = ['level_seasonality_trend_weather_ext_holidays', 'level_seasonality_trend_weather_holidays',
    'level_seasonality_trend_weather', 'level_seasonality_trend', 'smard_day_ahead'];
  const DEMAND_LABELS = {
    level_seasonality_trend_weather_ext_holidays: 'LST + EXT. WEATHER + HOLIDAYS', level_seasonality_trend_weather_holidays: 'LST + WEATHER + HOLIDAYS',
    level_seasonality_trend_weather: 'LST + WEATHER', level_seasonality_trend: 'LEVEL SEASONALITY TREND', smard_day_ahead: 'SMARD DAY-AHEAD',
  };

  const $ = (sel) => document.querySelector(sel);
  const curve = {
    wrap: $('#curve-panel .chart-wrap'), svg: $('#curve-chart'), tip: $('#curve-panel .chart-tip'), status: $('#curve-status'),
  };
  const resc = {
    wrap: $('#res-panel .chart-wrap'), svg: $('#res-chart'), tip: $('#res-panel .chart-tip'), status: $('#res-status'),
  };
  const tabs = [...document.querySelectorAll('#res-panel .view-tabs button')];
  const windowSlider = $('#window-slider');
  const windowLabel = $('#window-label');
  const momentSlider = $('#moment-slider');
  const momentLabel = $('#moment-label');
  const momentReadout = $('#moment-readout');
  const curveLegend = $('#curve-legend');
  const curveNote = $('#curve-note');
  const resLegend = $('#res-legend');
  const tbody = $('#model-table tbody');
  const statsNote = $('#stats-note');
  const scoreTabs = [...document.querySelectorAll('.score-tabs button')];

  let grid;            // { start, n, actualEnd } of the supply series (UTC ms)
  let actual;          // { total: Float64Array, cats: { solar, wind, bio_hydro } } MW, NaN = missing
  let models = [];     // { key, label, color, dashed, total, cats, first, last, selected, stats }
  let demand;          // { start, values, end, forecast: Map, forecastLabel }
  let days = 2;
  let curves = [], curveWindow = 28, curveLag = 2; // fitted supply curves (price.json)
  let actualPrice = new Map();                       // day-ahead price (EUR/MWh) by time
  let backtest = null;  // precomputed backtest accuracy from the export
  let scoreMode = 'live';
  let moment;          // UTC ms of the supply-curve moment
  const lastSize = { curve: '', res: '' };

  const el = (tag, attrs = {}) => {
    const node = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
    return node;
  };
  const text = (x, y, str, attrs = {}) => { const t = el('text', { x, y, class: 'axis-text', ...attrs }); t.textContent = str; return t; };
  const gw = (mw) => `${(mw / 1000).toFixed(1)} GW`;
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmt = (t, withTime = true) => {
    const d = new Date(t);
    const date = `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}`;
    return withTime ? `${date} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` : date;
  };
  const label = (key) => key.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const toArray = (values) => Float64Array.from(values || [], (v) => (v == null ? NaN : v));
  const index = (t) => Math.round((t - grid.start) / STEP);
  const at = (arr, t) => { const i = index(t); return i >= 0 && i < arr.length ? arr[i] : NaN; };
  const timeOf = (i) => grid.start + i * STEP;
  // A regular 15-minute block { start, values_mw } (nulls for gaps) as Map(time -> MW).
  const blockMap = (block) => {
    const map = new Map();
    if (!block) return map;
    const t0 = Date.parse(block.start);
    block.values_mw.forEach((v, i) => { if (v != null) map.set(t0 + i * STEP, v); });
    return map;
  };

  function prepare(sup, data, pr) {
    curves = (pr?.curves || []).map((c) => ({ from: Date.parse(c.from), x: c.x, y: c.y, level: c.level || 0 })).sort((a, b) => a.from - b.from);
    curveWindow = pr?.curve_window_days || 28; curveLag = pr?.curve_lag_days || 2;
    actualPrice = blockMap(pr?.price);
    const res = sup.res || {};
    backtest = sup.backtest || null;
    grid = { start: Date.parse(sup.start), n: (res.actual_mw || []).length, actualEnd: Date.parse(sup.actual_end) };
    actual = {
      total: toArray(res.actual_mw),
      cats: Object.fromEntries(RES.map((c) => [c, toArray(sup.actual_mw[c]).map((v, i) => (timeOf(i) <= grid.actualEnd ? v : NaN))])),
    };
    const byCat = res.forecast_by_category_mw || {};
    models = Object.entries(res.forecast_mw || {}).map(([key, values]) => ({
      key, label: LABELS[key] || label(key), total: toArray(values),
      cats: byCat[key] ? Object.fromEntries(RES.map((c) => [c, toArray(byCat[key][c])])) : null,
    }));
    // Benchmark: the same quarter-hour one day earlier (forecast up to a day past the last actual).
    const shift = (arr) => arr.map((_, i) => (i >= 96 ? arr[i - 96] : NaN));
    models.push({
      key: PERSISTENCE, label: LABELS[PERSISTENCE], total: shift(actual.total),
      cats: Object.fromEntries(RES.map((c) => [c, shift(actual.cats[c])])),
    });

    const rank = (key) => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length - 2.5);
    models.sort((a, b) => rank(a.key) - rank(b.key));
    let extra = 0;
    models.forEach((m) => {
      const known = [...m.total.keys()].filter((i) => Number.isFinite(m.total[i]));
      m.color = COLOR[m.key] || COLORS[extra++ % COLORS.length];
      m.dashed = BENCHMARKS.has(m.key);
      m.first = known.length ? timeOf(known[0]) : grid.actualEnd;
      m.last = known.length ? timeOf(known.at(-1)) : grid.actualEnd;
      m.selected = true;
    });

    const d = data.actuals;
    const values = toArray(d.values_mw);
    let last = values.length - 1;
    while (last > 0 && Number.isNaN(values[last])) last -= 1;
    const forecastKey = DEMAND_ORDER.find((k) => data.forecasts?.[k]?.values_mw?.length) || Object.keys(data.forecasts || {})[0];
    demand = {
      forecastLabel: DEMAND_LABELS[forecastKey] || String(forecastKey).replaceAll('_', ' ').toUpperCase(),
      start: Date.parse(d.start), values, end: Date.parse(d.start) + last * STEP,
      forecast: blockMap(data.forecasts?.[forecastKey]),
    };
    moment = grid.actualEnd;
  }

  // ---- Model table (same scoring rule as the demand page) ----
  function scoreModels() {
    if (scoreMode === 'backtest') return showBacktest();
    const past = (i) => timeOf(i) <= grid.actualEnd && Number.isFinite(actual.total[i]);
    const scorable = (m) => m.total.some((v, i) => Number.isFinite(v) && past(i));
    const ticked = models.filter((m) => m.selected && scorable(m));
    const base = ticked.length ? ticked : models.filter(scorable);
    const common = [];
    if (base.length) for (let i = 0; i < grid.n; i += 1) if (past(i) && base.every((m) => Number.isFinite(m.total[i]))) common.push(i);
    models.forEach((m) => {
      m.stats = common.length && common.every((i) => Number.isFinite(m.total[i]))
        ? score(common.map((i) => [m.total[i], actual.total[i]])) : null;
    });
    statsNote.textContent = common.length
      ? `ACCURACY OVER ${fmt(timeOf(common[0]), false)} – ${fmt(timeOf(common.at(-1)), false)} · SAME ${common.length.toLocaleString('en-GB')} INTERVALS FOR EVERY TICKED FORECAST WITH PAST DATA (– = NO PAST FORECASTS YET) · LATEST FORECAST ISSUED BEFORE EACH INTERVAL · PERSISTENCE = SAME TIME ONE DAY EARLIER · SMARD = DAY-AHEAD WIND & SOLAR FORECAST OF THE GERMAN TSOS, BIOMASS & HYDRO FROM ONE DAY EARLIER`
      : 'NO OVERLAP OF FORECASTS AND ACTUALS YET';
    fillRows((m) => m.stats);
  }

  // Each model's latest backtest (trained only on data before the window), scored
  // on the intervals all models share. Precomputed by the export; ticking does not change it.
  function showBacktest() {
    statsNote.textContent = backtest
      ? `BACKTEST OVER ${fmt(Date.parse(backtest.start), false)} – ${fmt(Date.parse(backtest.end), false)} · EACH MODEL TRAINED ONLY ON DATA BEFORE THE WINDOW · WEATHER MODELS USE ARCHIVED WEATHER FORECASTS, NOT OBSERVATIONS · SAME ${backtest.scores[Object.keys(backtest.scores)[0]].n.toLocaleString('en-GB')} INTERVALS FOR EVERY ROW · SMARD = PUBLISHED DAY-AHEAD WIND & SOLAR FORECAST, BIOMASS & HYDRO FROM ONE DAY EARLIER · PERSISTENCE = SAME TIME ONE DAY EARLIER`
      : 'NO BACKTEST AVAILABLE YET';
    fillRows((m) => backtest?.scores[m.key] || null);
  }

  function fillRows(statsOf) {
    tbody.querySelectorAll('tr').forEach((row, i) => {
      const st = statsOf(models[i]);
      const texts = st
        ? [st.r2.toFixed(3), gw(st.mae), gw(st.rmse), `${st.mape.toFixed(1)}%`, `${st.bias >= 0 ? '+' : '−'}${gw(Math.abs(st.bias))}`, st.n.toLocaleString('en-GB')]
        : ['–', '–', '–', '–', '–', '0'];
      [...row.children].slice(1).forEach((td, j) => { td.textContent = texts[j]; });
    });
  }

  function score(pairs) {
    const n = pairs.length;
    if (!n) return null;
    let abs = 0, sq = 0, pct = 0, bias = 0, mean = 0, tot = 0;
    pairs.forEach(([, a]) => { mean += a / n; });
    pairs.forEach(([f, a]) => {
      const e = f - a;
      abs += Math.abs(e); sq += e * e; pct += Math.abs(e) / a; bias += e; tot += (a - mean) ** 2;
    });
    return { n, r2: 1 - sq / tot, mae: abs / n, rmse: Math.sqrt(sq / n), mape: 100 * pct / n, bias: bias / n };
  }

  function buildTable() {
    tbody.replaceChildren();
    models.forEach((m) => {
      const row = document.createElement('tr');
      const name = document.createElement('td');
      name.innerHTML = `<label class="model-choice"><input type="checkbox" ${m.selected ? 'checked' : ''} />`
        + `<span class="legend-line${m.dashed ? ' is-dashed' : ''}" style="--line:${m.color}"></span>${m.label}</label>`;
      name.querySelector('input').addEventListener('change', (e) => { m.selected = e.target.checked; scoreModels(); updateSlider(); drawAll(); });
      row.append(name);
      for (let j = 0; j < 6; j += 1) { const td = document.createElement('td'); td.textContent = '–'; row.append(td); }
      tbody.append(row);
    });
  }

  // ---- Time window (same behaviour as the demand page: last actual centred by default) ----
  const selectedModels = () => models.filter((m) => m.selected);
  const centredEnd = () => grid.actualEnd + (days * DAY) / 2;
  const maxEnd = () => Math.max(centredEnd(), ...selectedModels().map((m) => m.last));
  const minEnd = () => Math.min(grid.start + days * DAY, centredEnd());
  function updateSlider() {
    windowSlider.max = Math.max(0, Math.round((maxEnd() - minEnd()) / HOUR));
    windowSlider.value = Math.round((centredEnd() - minEnd()) / HOUR);
  }
  const windowEnd = () => maxEnd() - (Number(windowSlider.max) - Number(windowSlider.value)) * HOUR;

  function setMoment(t) {
    moment = Math.max(grid.start, Math.min(timeOf(grid.n - 1), t));
    momentSlider.value = index(moment);
  }

  const size = (c) => ({ w: Math.max(1, Math.round(c.wrap.clientWidth)), h: Math.max(1, Math.round(c.wrap.clientHeight)) });
  function placeTip(c, event, w) {
    const box = c.svg.getBoundingClientRect();
    const left = event.clientX - box.left;
    c.tip.hidden = false;
    c.tip.style.left = `${left > box.width / 2 ? left - c.tip.offsetWidth - 12 : left + 12}px`;
    c.tip.style.top = '8px';
    return w;
  }

  // ---- Right: renewables actual vs forecasts ----
  function drawRes() {
    const { w, h } = size(resc);
    if (w < 80 || h < 80) return;
    lastSize.res = `${w}x${h}`;
    const { svg } = resc;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();
    resc.tip.hidden = true;

    const t1 = windowEnd(), t0 = t1 - days * DAY;
    windowLabel.textContent = `${fmt(t0)} – ${fmt(t1)}`;
    const shown = selectedModels();
    const pad = { l: 46, r: 12, t: 14, b: 28 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const i0 = Math.max(0, Math.ceil((t0 - grid.start) / STEP)), i1 = Math.min(grid.n - 1, Math.floor((t1 - grid.start) / STEP));
    const vals = [];
    for (let i = i0; i <= i1; i += 1) [actual.total, ...shown.map((m) => m.total)].forEach((a) => { if (Number.isFinite(a[i])) vals.push(a[i]); });
    if (!vals.length) { resc.status.textContent = 'No data in this window'; resc.status.classList.remove('is-hidden'); return; }
    resc.status.classList.add('is-hidden');
    const yMax = Math.ceil((Math.max(...vals) * 1.06) / 10000) * 10000, yMin = 0;
    const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * pw;
    const y = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * ph;

    if (grid.actualEnd < t1) {
      const xs = Math.max(pad.l, x(grid.actualEnd));
      svg.append(el('rect', { x: xs, y: pad.t, width: pad.l + pw - xs, height: ph, fill: '#efefeb' }));
    }
    const gridStep = yMax / 10000 > 6 ? 20000 : 10000;
    for (let v = yMin; v <= yMax; v += gridStep) {
      svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(v), y2: y(v), stroke: '#d2d2ce' }));
      svg.append(text(pad.l - 7, y(v) + 3, `${v / 1000} GW`, { 'text-anchor': 'end' }));
    }
    let tick = { 1: 3, 2: 6, 7: 24, 14: 48 }[days] * HOUR;
    while (pw / ((t1 - t0) / tick) < 70) tick *= 2;
    for (let t = Math.ceil(t0 / tick) * tick; t <= t1; t += tick) {
      svg.append(el('line', { x1: x(t), x2: x(t), y1: pad.t, y2: pad.t + ph, stroke: '#e3e3df' }));
      svg.append(text(x(t), h - 9, tick < DAY ? fmt(t).slice(-5) === '00:00' ? fmt(t, false) : fmt(t).slice(-5) : fmt(t, false), { 'text-anchor': 'middle' }));
    }
    if (grid.actualEnd >= t0 && grid.actualEnd <= t1) {
      svg.append(el('line', { x1: x(grid.actualEnd), x2: x(grid.actualEnd), y1: pad.t, y2: pad.t + ph, stroke: '#171717', 'stroke-dasharray': '2 3' }));
      svg.append(text(x(grid.actualEnd) + 5, pad.t + 10, 'LAST ACTUAL'));
    }

    const path = (arr) => {
      let d = '', pen = false;
      for (let i = i0; i <= i1; i += 1) {
        if (!Number.isFinite(arr[i])) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${x(timeOf(i)).toFixed(1)},${y(arr[i]).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    [...shown].reverse().forEach((m) => svg.append(el('path', {
      d: path(m.total), fill: 'none', stroke: m.color, 'stroke-width': 1.6, 'stroke-dasharray': m.dashed ? '5 4' : 'none',
    })));
    svg.append(el('path', { d: path(actual.total), fill: 'none', stroke: '#111', 'stroke-width': 1.6 }));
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
      return Math.round((t0 + ((px - pad.l) / pw) * (t1 - t0) - grid.start) / STEP) * STEP + grid.start;
    };
    hit.addEventListener('pointermove', (event) => {
      const t = timeFrom(event);
      cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t)); cross.setAttribute('opacity', 0.5);
      const a = at(actual.total, t);
      const rows = [`<div class="tip-row"><span class="swatch" style="background:#111"></span>Actual<b>${Number.isFinite(a) ? gw(a) : '–'}</b></div>`]
        .concat(shown.map((m) => {
          const v = at(m.total, t);
          const err = Number.isFinite(v) && Number.isFinite(a) ? ` <i>${v >= a ? '+' : '−'}${(Math.abs(v - a) / 1000).toFixed(1)}</i>` : '';
          return `<div class="tip-row"><span class="swatch" style="background:${m.color}"></span>${m.label}<b>${Number.isFinite(v) ? gw(v) : '–'}${err}</b></div>`;
        }));
      resc.tip.innerHTML = `<div class="tip-head">${fmt(t)} UTC${t > grid.actualEnd ? ' · FORECAST' : ''}</div>${rows.join('')}<div class="tip-foot">CLICK FOR SUPPLY CURVE</div>`;
      placeTip(resc, event);
    });
    hit.addEventListener('pointerleave', () => { cross.setAttribute('opacity', 0); resc.tip.hidden = true; });
    hit.addEventListener('click', (event) => { setMoment(timeFrom(event)); drawAll(); });

    resLegend.innerHTML = '<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Actual renewables</span>'
      + '<span class="legend-item"><span class="legend-shade"></span>Forecast period</span>'
      + '<span class="legend-item"><span class="legend-line" style="--line:#171717;width:2px;height:12px"></span>Supply-curve moment</span>';
  }

  // ---- Left: supply curve at the chosen moment ----
  function renewablesAt(t) {
    if (t <= grid.actualEnd) {
      const v = RES.map((c) => at(actual.cats[c], t));
      if (v.every(Number.isFinite)) return { source: 'ACTUAL', values: v };
    }
    for (const m of selectedModels()) {
      if (!m.cats) continue;
      const v = RES.map((c) => at(m.cats[c], t));
      if (v.every(Number.isFinite)) return { source: m.label.toUpperCase(), model: m, values: v };
    }
    return null;
  }
  function demandAt(t) {
    if (t <= demand.end) {
      const v = demand.values[Math.round((t - demand.start) / STEP)];
      if (Number.isFinite(v)) return { value: v, forecast: false };
    }
    const f = demand.forecast.get(t);
    return f == null ? null : { value: f, forecast: true };
  }

  function curveAt(t) {
    let best = curves[0];
    curves.forEach((c) => { if (c.from <= t) best = c; });
    return best;
  }
  function priceOn(c, gw) { // linear between breakpoints, flat beyond the ends
    const { x, y } = c;
    if (gw <= x[0]) return y[0];
    if (gw >= x.at(-1)) return y.at(-1);
    let i = 1;
    while (x[i] < gw) i += 1;
    return y[i - 1] + ((gw - x[i - 1]) / (x[i] - x[i - 1])) * (y[i] - y[i - 1]);
  }
  const niceStep = (span) => [25, 50, 100, 200, 250, 500].find((v) => span / v <= 6) || 1000;

  function drawCurve() {
    const { w, h } = size(curve);
    if (w < 80 || h < 80) return;
    lastSize.curve = `${w}x${h}`;
    const { svg } = curve;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();
    curve.tip.hidden = true;

    const ren = renewablesAt(moment);
    const dem = demandAt(moment);
    const isPast = moment <= grid.actualEnd && ren?.source === 'ACTUAL';
    momentReadout.textContent = `${fmt(moment)} UTC · ${isPast ? 'ACTUAL' : 'FORECAST'}`;
    momentLabel.textContent = fmt(moment);
    const c = curves.length ? curveAt(moment) : null;
    if (!c || !ren) {
      curve.status.textContent = !c ? 'No supply curve yet' : 'No renewables data for this moment — tick a forecast';
      curve.status.classList.remove('is-hidden');
      return;
    }
    curve.status.classList.add('is-hidden');

    const solar = ren.values[0] / 1000, wind = ren.values[1] / 1000, ws = solar + wind;
    const demandGw = dem ? dem.value / 1000 : null;
    const priceAt = (gw) => priceOn(c, gw - ws); // the rest of the market starts after wind & solar
    const price = demandGw == null ? null : priceAt(demandGw);
    const pad = { l: 46, r: 12, t: 14, b: 28 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const maxX = Math.min(Math.ceil((ws + c.x.at(-1)) / 10) * 10, Math.ceil(Math.max((demandGw ?? 0) + 20, ws + 15, 60) / 10) * 10);
    const samples = [];
    for (let i = 0; i <= 200; i += 1) { const g = (i / 200) * maxX; samples.push([g, priceAt(g)]); }
    const lo = Math.min(0, ...samples.map((p) => p[1]));
    const hi = Math.max(150, (price ?? 0) * 1.5);
    const step = niceStep(hi - lo);
    const yMin = Math.floor(lo / step) * step, yMax = Math.ceil(hi / step) * step;
    const x = (v) => pad.l + (v / maxX) * pw;
    const y = (v) => pad.t + (1 - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * ph;
    for (let v = yMin; v <= yMax; v += step) {
      svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(v), y2: y(v), stroke: v === 0 ? '#9a9a96' : '#d2d2ce' }));
      svg.append(text(pad.l - 7, y(v) + 3, `${v} €`, { 'text-anchor': 'end' }));
    }
    const xStep = pw / (maxX / 10) < 30 ? 20 : 10;
    for (let v = 0; v <= maxX; v += xStep) {
      svg.append(el('line', { x1: x(v), x2: x(v), y1: pad.t, y2: pad.t + ph, stroke: '#e3e3df' }));
      if (v < maxX && x(maxX) - x(v) < 44) continue; // keep clear of the end label
      svg.append(text(x(v), h - 9, v === maxX ? `${v} GW` : `${v}`, { 'text-anchor': v === maxX ? 'end' : 'middle' }));
    }

    // Wind and solar: zero marginal cost, first in the merit order.
    const base = y(0);
    [[0, solar, SOLAR, 'Solar'], [solar, ws, WIND, 'Wind']].forEach(([a, b, color, name]) => {
      if (b - a < 0.05) return;
      const r = el('rect', { x: x(a), y: base - 6, width: Math.max(x(b) - x(a) - 1, 1), height: 6, fill: color, 'fill-opacity': isPast ? 0.92 : 0.6, rx: 1 });
      r.addEventListener('pointermove', (event) => {
        curve.tip.innerHTML = `<div class="tip-head">${name.toUpperCase()}</div><div class="tip-row">Output<b>${(b - a).toFixed(1)} GW</b></div><div class="tip-foot">${isPast ? 'ACTUAL' : `FORECAST: ${ren.source}`} · ZERO MARGINAL COST</div>`;
        placeTip(curve, event);
      });
      r.addEventListener('pointerleave', () => { curve.tip.hidden = true; });
      svg.append(r);
    });
    // The rest of the market: the fitted curve, shifted right by wind & solar. Dashed where
    // it is extended beyond the residual loads seen in its fitting window (flat).
    const line = samples.map(([g, p], i) => `${i ? 'L' : 'M'}${x(g).toFixed(1)},${y(p).toFixed(1)}`).join('');
    svg.append(el('path', { d: `${line}L${x(maxX).toFixed(1)},${base.toFixed(1)}L${x(0).toFixed(1)},${base.toFixed(1)}Z`, fill: '#6b6b68', 'fill-opacity': 0.1, stroke: 'none' }));
    const seen = (g) => g - ws >= c.x[0] && g - ws <= c.x.at(-1);
    let segment = [], inside = null;
    const flush = () => {
      if (segment.length > 1) {
        svg.append(el('path', {
          d: segment.map(([g, p], i) => `${i ? 'L' : 'M'}${x(g).toFixed(1)},${y(p).toFixed(1)}`).join(''),
          fill: 'none', stroke: '#111', 'stroke-width': inside ? 2 : 1.2, 'stroke-dasharray': inside ? 'none' : '4 4', 'stroke-linejoin': 'round',
        }));
      }
    };
    samples.forEach((pt) => {
      const now = seen(pt[0]);
      if (inside !== null && now !== inside) { segment.push(pt); flush(); segment = [pt]; } else segment.push(pt);
      inside = now;
    });
    flush();
    if (ws > 0.05) svg.append(el('line', { x1: x(ws), x2: x(ws), y1: pad.t, y2: pad.t + ph, stroke: WIND, 'stroke-dasharray': '2 3' }));
    svg.append(el('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'none', stroke: '#b8b8b4', 'pointer-events': 'none' }));
    if (demandGw != null) {
      svg.append(el('line', { x1: x(demandGw), x2: x(demandGw), y1: pad.t, y2: pad.t + ph, stroke: '#111', 'stroke-width': 2, 'stroke-dasharray': dem.forecast ? '5 4' : 'none', 'pointer-events': 'none' }));
      const right = x(demandGw) > pad.l + pw * 0.6;
      svg.append(text(x(demandGw) + (right ? -6 : 6), pad.t + 12, `DEMAND ${demandGw.toFixed(1)} GW${dem.forecast ? ' (FC)' : ''}`, { fill: '#111', 'text-anchor': right ? 'end' : 'start' }));
      svg.append(el('line', { x1: pad.l, x2: x(demandGw), y1: y(price), y2: y(price), stroke: '#111', 'stroke-dasharray': '2 3', 'pointer-events': 'none' }));
      svg.append(el('circle', { cx: x(demandGw), cy: y(price), r: 4.5, fill: '#111', stroke: '#fafaf8', 'stroke-width': 2, 'pointer-events': 'none' }));
      svg.append(text(pad.l + 6, y(price) - 6, `≈ ${price.toFixed(0)} €/MWh`, { fill: '#111' }));
      const known = actualPrice.get(moment);
      if (known != null) {
        svg.append(el('circle', { cx: x(demandGw), cy: y(known), r: 6, fill: 'none', stroke: '#111', 'stroke-width': 2, 'pointer-events': 'none' }));
        const below = y(known) > y(price);
        svg.append(text(x(demandGw) + 9, y(known) + (below ? 12 : -6), `ACTUAL ${known.toFixed(0)} €`, { fill: '#111' }));
      }
    }
    // Hover anywhere above the bars: price on the curve at that total supply.
    const hit = el('rect', { x: pad.l, y: pad.t, width: pw, height: base - 8 - pad.t, fill: 'transparent' });
    svg.append(hit);
    hit.addEventListener('pointermove', (event) => {
      const box = svg.getBoundingClientRect();
      const g = (((event.clientX - box.left) * (w / box.width) - pad.l) / pw) * maxX;
      curve.tip.innerHTML = `<div class="tip-head">SUPPLY ${g.toFixed(1)} GW</div><div class="tip-row">Price on the curve<b>${priceAt(g).toFixed(1)} €</b></div>`
        + `<div class="tip-row">Wind & solar<b>${ws.toFixed(1)} GW</b></div><div class="tip-foot">€/MWH · RESIDUAL LOAD ${(g - ws).toFixed(1)} GW</div>`;
      placeTip(curve, event);
    });
    hit.addEventListener('pointerleave', () => { curve.tip.hidden = true; });

    curveLegend.innerHTML = `<span class="legend-item"><span class="swatch" style="background:${SOLAR}"></span>Solar</span>`
      + `<span class="legend-item"><span class="swatch" style="background:${WIND}"></span>Wind</span>`
      + '<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Rest of the market (fitted curve; dashed = extended)</span>'
      + '<span class="legend-item"><span class="swatch" style="border:2px solid #111;border-radius:50%;width:8px;height:8px"></span>Actual price</span>'
      + `<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Demand${dem?.forecast ? ' (forecast, dashed)' : ''}</span>`;
    const fitEnd = c.from - curveLag * DAY;
    curveNote.textContent = `CURVE FITTED ON PRICES VS RESIDUAL LOAD, ${fmt(fitEnd - curveWindow * DAY, false)} – ${fmt(fitEnd - STEP, false)} (SAME AS THE PRICE PAGE), LEVEL SHIFTED ${c.level >= 0 ? '+' : '−'}${Math.abs(c.level).toFixed(0)} € BY THE LAST 3 DAYS, AND SHIFTED RIGHT BY WIND & SOLAR · RENEWABLES: ${ren.source} · DEMAND: ${dem ? (dem.forecast ? `FORECAST (${demand.forecastLabel})` : 'ACTUAL') : '—'}`;
  }

  // Tomorrow at a glance: the most complex ticked renewables model covering the whole day.
  function showTomorrow(generatedAt) {
    const when = Tomorrow.day(generatedAt);
    const covers = (m) => m.cats && Tomorrow.stats((t) => { const v = at(m.total, t); return Number.isFinite(v) ? v : null; }, when);
    const m = selectedModels().find((o) => !BENCHMARKS.has(o.key) && covers(o)) || models.find((o) => !BENCHMARKS.has(o.key) && covers(o)) || models.find(covers);
    if (!m) return;
    const val = (arr) => (t) => { const v = at(arr, t); return Number.isFinite(v) ? v : null; };
    const wind = Tomorrow.stats(val(m.cats.wind), when);
    const sol = Tomorrow.stats(val(m.cats.solar), when);
    if (!wind || !sol) return;
    const dem = (t) => demandAt(t)?.value ?? null;
    const residual = Tomorrow.stats((t) => { const d = dem(t), w = at(m.cats.wind, t), so = at(m.cats.solar, t); return d == null || !Number.isFinite(w + so) ? null : d - w - so; }, when);
    let resSum = 0, demSum = 0;
    for (let t = when.start; t < when.end; t += Tomorrow.STEP) {
      const r = at(m.total, t), d = dem(t);
      if (Number.isFinite(r) && d != null) { resSum += r; demSum += d; }
    }
    const g = (mw) => (mw / 1000).toFixed(1);
    Tomorrow.render(document.querySelector('#tomorrow'), {
      when,
      source: `RENEWABLES: ${m.label.toUpperCase()} · DEMAND: ${demand.forecastLabel}`,
      tiles: [
        { label: 'WIND', value: g(wind.avg), unit: 'GW AVG', sub: `PEAK ${g(wind.max)} GW AT ${Tomorrow.time(wind.maxT)} UTC` },
        { label: 'SOLAR', value: g(sol.avg), unit: 'GW AVG', sub: `PEAK ${g(sol.max)} GW AT ${Tomorrow.time(sol.maxT)} UTC` },
        { label: 'RENEWABLES SHARE', value: demSum ? (100 * resSum / demSum).toFixed(0) : '–', unit: '% OF DEMAND', sub: 'SOLAR + WIND + BIOMASS & HYDRO' },
        { label: 'RESIDUAL LOAD', value: residual ? g(residual.avg) : '–', unit: 'GW AVG', sub: residual ? `PEAK ${g(residual.max)} GW AT ${Tomorrow.time(residual.maxT)} UTC · SETS THE PRICE` : '' },
      ],
    });
  }

  function drawAll() {
    if (!grid) return; // data not loaded yet
    drawCurve();
    drawRes();
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => {
    days = Number(tab.dataset.days);
    tabs.forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
    updateSlider();
    drawAll();
  }));
  windowSlider.addEventListener('input', drawAll);
  scoreTabs.forEach((tab) => tab.addEventListener('click', () => {
    scoreMode = tab.dataset.scores;
    scoreTabs.forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
    if (grid) scoreModels();
  }));
  momentSlider.addEventListener('input', () => { moment = timeOf(Number(momentSlider.value)); drawAll(); });
  new ResizeObserver(() => {
    if (!grid) return;
    const c = size(curve), r = size(resc);
    if (`${c.w}x${c.h}` !== lastSize.curve || `${r.w}x${r.h}` !== lastSize.res) drawAll();
  }).observe(document.querySelector('.pair-page'));

  Promise.all(DATA_URLS.map((url) => fetch(url, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(`Could not load data (${r.status})`); return r.json(); })))
    .then(([sup, data, pr]) => {
      if (!sup.res?.actual_mw?.length) throw new Error('The data contains no supply data.');
      prepare(sup, data, pr);
      momentSlider.max = grid.n - 1;
      setMoment(moment);
      buildTable();
      scoreModels();
      updateSlider();
      drawAll();
      showTomorrow(Date.parse(sup.generated_at));
      $('#updated-on').textContent = `LAST UPDATED: ${fmt(Date.parse(sup.generated_at), false)} ${new Date(sup.generated_at).getUTCFullYear()}`;
    })
    .catch((error) => {
      [curve.status, resc.status].forEach((s) => { s.textContent = `Data unavailable — ${error.message}`; });
      console.error(error);
    });
})();
