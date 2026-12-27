// Supply page: supply curve (merit order) at a chosen moment, and renewable supply
// (solar + wind + biomass & hydro) actuals vs. the forecasts ticked in the table.
// Generation data: SMARD (DE-LU). Capacities and costs of dispatchable plants are
// illustrative assumptions, so the implied price is illustrative too.
(() => {
  const DATA_URLS = ['data/supply.json', 'data/demand.json'];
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

  // Supply curve blocks.
  const CAT = {
    solar: ['Solar', '#eda100'], wind: ['Wind', '#2a78d6'], bio_hydro: ['Biomass & hydro', '#1baf7a'],
    lignite: ['Lignite', '#a0612a'], hard_coal: ['Hard coal', '#6250d6'], gas: ['Gas', '#d95926'],
    net_imports: ['Net imports', '#008300'], other: ['Other & storage', '#e87ba4'],
  };
  const RES_COST = { solar: 0, wind: 0, bio_hydro: 12 }; // EUR/MWh
  const THERMAL = [ // illustrative available capacity (GW) and short-run cost (EUR/MWh)
    { key: 'lignite', gw: 8, cost: 78 }, { key: 'lignite', gw: 6, cost: 92 },
    { key: 'gas', gw: 10, cost: 88 }, { key: 'gas', gw: 8, cost: 102 }, { key: 'gas', gw: 7, cost: 140 },
    { key: 'hard_coal', gw: 5, cost: 96 }, { key: 'hard_coal', gw: 5, cost: 112 },
    { key: 'net_imports', gw: 12, cost: 108 },
    { key: 'other', gw: 5, cost: 130 }, { key: 'other', gw: 3, cost: 185 },
  ];
  // Demand for the curve: the actual, else the best available demand forecast.
  const DEMAND_ORDER = ['level_seasonality_trend_weather_ext_holidays', 'level_seasonality_trend_weather_holidays',
    'level_seasonality_trend_weather', 'level_seasonality_trend', 'smard_day_ahead'];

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

  function prepare(sup, data) {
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
    const forecastKey = DEMAND_ORDER.find((k) => data.forecasts?.[k]?.length) || Object.keys(data.forecasts || {})[0];
    demand = {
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
    curve.status.classList.add('is-hidden');

    const blocks = [
      ...(ren ? RES.map((key, k) => ({ key, gw: ren.values[k] / 1000, cost: RES_COST[key] })) : []),
      ...THERMAL,
    ].filter((b) => b.gw > 0.05).sort((a, b) => a.cost - b.cost);
    const total = blocks.reduce((a, b) => a + b.gw, 0);
    const pad = { l: 46, r: 12, t: 14, b: 28 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const maxX = Math.ceil(Math.max(total, (dem?.value ?? 0) / 1000) / 20) * 20, maxY = 200;
    const x = (v) => pad.l + (v / maxX) * pw;
    const y = (v) => pad.t + (1 - v / maxY) * ph;
    for (let v = 0; v <= maxY; v += 50) {
      svg.append(el('line', { x1: pad.l, x2: pad.l + pw, y1: y(v), y2: y(v), stroke: '#d2d2ce' }));
      svg.append(text(pad.l - 7, y(v) + 3, `${v} €`, { 'text-anchor': 'end' }));
    }
    const xStep = pw / (maxX / 10) < 30 ? 20 : 10;
    for (let v = 0; v <= maxX; v += xStep) {
      svg.append(el('line', { x1: x(v), x2: x(v), y1: pad.t, y2: pad.t + ph, stroke: '#e3e3df' }));
      if (v < maxX && x(maxX) - x(v) < 44) continue; // keep clear of the end label
      svg.append(text(x(v), h - 9, v === maxX ? `${v} GW` : `${v}`, { 'text-anchor': v === maxX ? 'end' : 'middle' }));
    }
    if (!ren) {
      svg.append(text(pad.l + pw / 2, pad.t + ph / 2, 'NO RENEWABLES DATA FOR THIS MOMENT — TICK A FORECAST', { 'text-anchor': 'middle' }));
    }

    const demandGw = dem ? dem.value / 1000 : null;
    let cum = 0, price = null;
    blocks.forEach((b) => {
      const x0 = x(cum), x1 = x(cum + b.gw), top = y(b.cost), base = y(0);
      const hgt = Math.max(base - top, 3);
      const r = el('rect', {
        x: x0, y: base - hgt, width: Math.max(x1 - x0 - 1.5, 1), height: hgt, fill: CAT[b.key][1], rx: 1.5,
        'fill-opacity': RES.includes(b.key) && !isPast ? 0.6 : 0.92,
      });
      r.addEventListener('pointermove', (event) => {
        curve.tip.innerHTML = `<div class="tip-head">${CAT[b.key][0].toUpperCase()}</div>`
          + `<div class="tip-row">Capacity<b>${b.gw.toFixed(1)} GW</b></div><div class="tip-row">Cost<b>${b.cost} €/MWh</b></div>`
          + `<div class="tip-foot">${RES.includes(b.key) ? (isPast ? 'ACTUAL GENERATION' : `FORECAST: ${ren.source}`) : 'ILLUSTRATIVE'}</div>`;
        placeTip(curve, event);
      });
      r.addEventListener('pointerleave', () => { curve.tip.hidden = true; });
      svg.append(r);
      if (price == null && demandGw != null && cum + b.gw >= demandGw) price = b.cost;
      cum += b.gw;
    });
    svg.append(el('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'none', stroke: '#b8b8b4', 'pointer-events': 'none' }));
    if (demandGw != null) {
      svg.append(el('line', { x1: x(demandGw), x2: x(demandGw), y1: pad.t, y2: pad.t + ph, stroke: '#111', 'stroke-width': 2, 'stroke-dasharray': dem.forecast ? '5 4' : 'none', 'pointer-events': 'none' }));
      const right = x(demandGw) > pad.l + pw * 0.6;
      svg.append(text(x(demandGw) + (right ? -6 : 6), pad.t + 12, `DEMAND ${demandGw.toFixed(1)} GW${dem.forecast ? ' (FC)' : ''}`, { fill: '#111', 'text-anchor': right ? 'end' : 'start' }));
      if (price != null) {
        svg.append(el('line', { x1: pad.l, x2: x(demandGw), y1: y(price), y2: y(price), stroke: '#111', 'stroke-dasharray': '2 3', 'pointer-events': 'none' }));
        svg.append(el('circle', { cx: x(demandGw), cy: y(price), r: 4.5, fill: '#111', stroke: '#fafaf8', 'stroke-width': 2 }));
        svg.append(text(pad.l + 6, y(price) - 6, `≈ ${price} €/MWh`, { fill: '#111' }));
      } else if (ren) {
        svg.append(text(pad.l + 6, pad.t + 12, 'DEMAND ABOVE ILLUSTRATIVE CAPACITY', { fill: '#111' }));
      }
    }

    const present = new Set(blocks.map((b) => b.key));
    curveLegend.innerHTML = Object.entries(CAT).filter(([k]) => present.has(k))
      .map(([, [name, color]]) => `<span class="legend-item"><span class="swatch" style="background:${color}"></span>${name}</span>`).join('')
      + `<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Demand${dem?.forecast ? ' (forecast, dashed)' : ''}</span>`;
    curveNote.textContent = `RENEWABLES: ${ren ? ren.source : '—'} · COAL, GAS, IMPORTS & OTHER: ILLUSTRATIVE CAPACITIES & COSTS, SO THE PRICE IS ILLUSTRATIVE TOO`;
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
  }).observe(document.querySelector('#supply-page'));

  Promise.all(DATA_URLS.map((url) => fetch(url, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(`Could not load data (${r.status})`); return r.json(); })))
    .then(([sup, data]) => {
      if (!sup.res?.actual_mw?.length) throw new Error('The data contains no supply data.');
      prepare(sup, data);
      momentSlider.max = grid.n - 1;
      setMoment(moment);
      buildTable();
      scoreModels();
      updateSlider();
      drawAll();
      $('#updated-on').textContent = `LAST UPDATED: ${fmt(Date.parse(sup.generated_at), false)} ${new Date(sup.generated_at).getUTCFullYear()}`;
    })
    .catch((error) => {
      [curve.status, resc.status].forEach((s) => { s.textContent = `Data unavailable — ${error.message}`; });
      console.error(error);
    });
})();
