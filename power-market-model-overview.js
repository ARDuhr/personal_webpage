// Power market overview: price, renewables supply and demand, actual vs forecast, all
// over the same timeframe (ending with tomorrow, UTC), chosen with the buttons on top.
// Price forecasts: the best pair of our own demand × renewables models (lowest price
// backtest error) and SMARD demand × SMARD wind & solar, both priced on the day's
// fitted supply curve. The detail pages have every model and their accuracy.
(() => {
  const STEP = 15 * 60e3, DAY = 24 * 3600e3;
  const ns = 'http://www.w3.org/2000/svg';
  const $ = (sel) => document.querySelector(sel);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const stamp = (t) => { const d = new Date(t); return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()].toUpperCase()}`; };

  // Same names, order and colours as the detail pages; SMARD is the dashed benchmark.
  const DEMAND = [
    ['level_seasonality_trend_weather_ext_holidays', 'LST + Ext. Weather + Holidays', '#a6611a'],
    ['level_seasonality_trend_weather_holidays', 'LST + Weather + Holidays', '#6b3fa0'],
    ['level_seasonality_trend_weather', 'LST + Weather', '#d64027'],
    ['level_seasonality_trend', 'Level Seasonality Trend', '#1b69a5'],
    ['smard_day_ahead', 'SMARD Day-Ahead (TSOs)', '#5f5f5a'],
  ];
  const RENEWABLES = [
    ['site_weather_gbm', 'Site Weather (GBM)', '#0c7d5a'],
    ['weather_trend', 'Weather + Trend', '#d64027'],
    ['level_seasonality_trend', 'Level Seasonality Trend', '#1b69a5'],
    ['smard_day_ahead', 'SMARD Day-Ahead (TSOs)', '#5f5f5a'],
  ];
  const SHOWN = { demand: ['level_seasonality_trend_weather_ext_holidays', 'smard_day_ahead'], supply: ['site_weather_gbm', 'smard_day_ahead'] };
  const BENCHMARK = 'smard_day_ahead';
  const SPANS = { 1: '1 DAY', 2: '2 DAYS', 7: '1 WEEK', 14: '2 WEEKS' };
  let span = 7;
  let tomorrow; // start of tomorrow (UTC) as of the data update
  const panels = [];

  // ---- data helpers ----
  const blockMap = (block, start) => { // { start, values_mw } or (array, start) -> Map(time -> MW)
    const map = new Map();
    const values = Array.isArray(block) ? block : block?.values_mw;
    if (!values) return map;
    const t0 = Date.parse(Array.isArray(block) ? start : block.start);
    values.forEach((v, i) => { if (v != null) map.set(t0 + i * STEP, v); });
    return map;
  };
  const sumMaps = (a, b) => { const out = new Map(); a.forEach((v, t) => { if (b.has(t)) out.set(t, v + b.get(t)); }); return out; };

  // ---- drawing ----
  const el = (tag, attrs = {}) => { const n = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); return n; };
  const text = (x, y, str, anchor = 'start') => { const t = el('text', { x, y, fill: '#777', 'font-size': '10', 'font-family': 'DM Mono, monospace', 'text-anchor': anchor }); t.textContent = str; return t; };
  const niceStep = (range) => {
    const raw = Math.max(range, 1e-9) / 5, p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
  };
  function lineKey(color, dashed) {
    const line = document.createElement('span');
    line.className = `legend-line${dashed ? ' is-dashed' : ''}`;
    line.style.setProperty('--line', color);
    return line;
  }
  function legendItem(color, dashed, label) {
    const item = document.createElement('span');
    item.className = 'legend-item';
    item.append(lineKey(color, dashed), label);
    return item;
  }
  function shadeItem() { // the grey forecast-period key, as on the detail pages
    const item = document.createElement('span');
    item.className = 'legend-item';
    const box = document.createElement('span');
    box.className = 'legend-shade';
    item.append(box, 'Forecast period');
    return item;
  }

  // series: [{ map, color, dashed, actual }] (actual: ends the shading-free part); scale: { factor, unit, zero, title }
  function drawChart(svg, series, scale) {
    const from = tomorrow + DAY - span * DAY, to = tomorrow + DAY;
    const points = series.map((s) => ({ ...s, pts: [...s.map].filter(([t]) => t >= from && t < to).sort((a, b) => a[0] - b[0]) }));
    const values = points.flatMap((s) => s.pts.map(([, v]) => v / scale.factor));
    if (scale.zero) values.push(0);
    if (!values.length) values.push(0, 1);
    const step = niceStep(Math.max(...values) - Math.min(...values));
    const lo = Math.floor(Math.min(...values) / step) * step, hi = Math.ceil(Math.max(...values) / step) * step || step;
    const box = svg.getBoundingClientRect(); // draw in real pixels so text keeps its proportions
    const width = Math.max(Math.round(box.width), 200), height = Math.max(Math.round(box.height), 160);
    const left = 44, right = 8, top = 16, bottom = 26;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const x = (t) => left + ((t - from) / (to - from)) * (width - left - right);
    const y = (v) => top + (1 - (v - lo) / Math.max(hi - lo, 1e-9)) * (height - top - bottom);
    svg.replaceChildren();
    // Forecast period (after the last actual) shaded, as on the detail pages.
    const lastActual = Math.max(...(series.find((s) => s.actual)?.map.keys() || []));
    if (lastActual < to) {
      const xs = Math.max(left, x(lastActual));
      svg.append(el('rect', { x: xs, y: top, width: width - right - xs, height: height - top - bottom, fill: '#efefeb' }));
    }

    for (let v = lo; v <= hi + step / 2; v += step) {
      svg.append(el('line', { x1: left, x2: width - right, y1: y(v), y2: y(v), stroke: Math.abs(v) < step / 2 && scale.zero ? '#9a9a96' : '#d2d2ce', 'stroke-width': '1' }));
      svg.append(text(left - 8, y(v) + 3, `${+v.toFixed(1)} ${scale.unit}`, 'end'));
    }
    // Day labels (dd Mon, about 38 px wide): placed from the last day backwards, skipping any
    // that would overlap the one after it; light lines at midnight.
    for (let d = from + DAY; d < to; d += DAY) svg.append(el('line', { x1: x(d), x2: x(d), y1: top, y2: height - bottom, stroke: '#e4e4e0', 'stroke-width': '1' }));
    let limit = width - right;
    for (let d = to - DAY; d >= from; d -= DAY) {
      const centre = span <= 2 ? x(d + DAY / 2) : Math.min(x(d) + 21, width - right - 19);
      if (centre + 19 > limit || centre - 19 < left) continue;
      svg.append(text(centre, height - 8, stamp(d), 'middle'));
      limit = centre - 19 - 8;
    }
    if (lastActual >= from && lastActual <= to) {
      svg.append(el('line', { x1: x(lastActual), x2: x(lastActual), y1: top, y2: height - bottom, stroke: '#171717', 'stroke-dasharray': '2 3' }));
      const nearEnd = x(lastActual) + 80 > width - right;
      svg.append(text(x(lastActual) + (nearEnd ? -5 : 5), top + 9, 'LAST ACTUAL', nearEnd ? 'end' : 'start'));
    }
    points.forEach((s) => {
      const d = s.pts.map(([t, v], i) => `${!i || t - s.pts[i - 1][0] > STEP ? 'M' : 'L'}${x(t).toFixed(1)},${y(v / scale.factor).toFixed(1)}`).join(' ');
      svg.append(el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 1.6, 'stroke-linejoin': 'round', ...(s.dashed ? { 'stroke-dasharray': '5 4' } : {}) }));
    });
    if (scale.title) { // dark label in the top-left corner, one line lower if LAST ACTUAL sits there
      const crowded = lastActual >= from && x(lastActual) - left < 110;
      const ty = top + (crowded ? 22 : 9);
      svg.append(el('rect', { x: left + 2, y: ty - 10, width: scale.title.length * 6.2 + 8, height: 14, fill: '#fafaf8', stroke: '#111', 'stroke-width': 1 }));
      const t = text(left + 6, ty + 1, scale.title);
      t.setAttribute('fill', '#111');
      svg.append(t);
    }
  }

  // A chart panel redrawn on resize and on timeframe changes.
  function panel(svg, status, draw) {
    const p = { draw: () => { try { draw(); status.classList.add('is-hidden'); } catch (e) { status.textContent = `Data unavailable — ${e.message}`; status.classList.remove('is-hidden'); console.error(e); } } };
    panels.push(p);
    let size = '';
    new ResizeObserver(([entry]) => {
      const next = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
      if (next !== size) { size = next; p.draw(); }
    }).observe(svg);
    return p;
  }

  // Checkbox list of forecasting models (as on the demand panel).
  function modelChoices(fieldset, models, shown, onChange) {
    const boxes = models.map(([key, label, color]) => {
      const row = document.createElement('label');
      row.className = 'model-choice';
      const box = document.createElement('input');
      box.type = 'checkbox'; box.value = key; box.checked = shown.includes(key);
      box.addEventListener('change', onChange);
      row.append(box, lineKey(color, key === BENCHMARK), document.createTextNode(label));
      fieldset.append(row);
      return box;
    });
    return () => boxes.filter((b) => b.checked).map((b) => b.value);
  }

  // ---- panels ----
  function demandPanel(dem) {
    const actual = blockMap(dem.actuals);
    const models = DEMAND.filter(([k]) => dem.forecasts?.[k]);
    const maps = Object.fromEntries(models.map(([k]) => [k, blockMap(dem.forecasts[k])]));
    $('#demand-legend').replaceChildren(legendItem('#111', false, 'Actual demand'), shadeItem());
    const p = panel($('#demand-chart'), $('#chart-status'), () => {
      const series = selected().map((k) => { const [, , color] = DEMAND.find(([m]) => m === k); return { map: maps[k], color, dashed: k === BENCHMARK }; });
      drawChart($('#demand-chart'), [...series, { map: actual, color: '#111', actual: true }], { factor: 1000, unit: 'GW' });
    });
    const selected = modelChoices($('#demand-model-choices'), models, SHOWN.demand, () => p.draw());
  }

  function supplyPanel(sup) {
    const res = sup.res || {};
    const actual = blockMap(res.actual_mw, sup.start);
    actual.forEach((_, t) => { if (t > Date.parse(sup.actual_end)) actual.delete(t); });
    const models = RENEWABLES.filter(([k]) => res.forecast_mw?.[k]);
    const maps = Object.fromEntries(models.map(([k]) => [k, blockMap(res.forecast_mw[k], sup.start)]));
    $('#supply-legend').replaceChildren(legendItem('#111', false, 'Actual renewables'), shadeItem());
    const p = panel($('#supply-chart'), $('#supply-status'), () => {
      const series = selected().map((k) => { const [, , color] = RENEWABLES.find(([m]) => m === k); return { map: maps[k], color, dashed: k === BENCHMARK }; });
      drawChart($('#supply-chart'), [...series, { map: actual, color: '#111', actual: true }], { factor: 1000, unit: 'GW', zero: true, title: 'RENEWABLES ONLY' });
      $('#supply-note').textContent = `EXCLUDES FOSSIL PLANTS, STORAGE AND IMPORTS · ACTUALS FROM SMARD, TO ${stamp(Date.parse(sup.actual_end)).toUpperCase()} (PUBLISHED WITH ABOUT 2 DAYS' DELAY)`;
    });
    const selected = modelChoices($('#supply-model-choices'), models, SHOWN.supply, () => p.draw());
  }

  function pricePanel(pr, dem, sup) {
    const curves = PriceCurve.parse(pr);
    if (!curves.length) throw new Error('No supply curves.');
    const actual = blockMap(pr.price);
    const toPrice = (demand, renewables) => {
      const out = new Map();
      demand.forEach((load, t) => { if (renewables.has(t)) out.set(t, PriceCurve.price(PriceCurve.at(curves, t), (load - renewables.get(t)) / 1000)); });
      return out;
    };
    const windSolar = (key) => { const c = sup.res?.forecast_by_category_mw?.[key]; return c ? sumMaps(blockMap(c.solar, sup.start), blockMap(c.wind, sup.start)) : new Map(); };

    // Best own pair: lowest price backtest error (MAE) on the intervals every own pair covers.
    const back = pr.backtest || {};
    const pairs = DEMAND.filter(([d]) => d !== BENCHMARK && back.demand?.[d] && dem.forecasts?.[d])
      .flatMap((d) => RENEWABLES.filter(([r]) => r !== BENCHMARK && back.wind_solar?.[r] && sup.res?.forecast_by_category_mw?.[r]).map((r) => ({ d, r })));
    pairs.forEach((p) => { p.backtest = toPrice(blockMap(back.demand[p.d[0]]), blockMap(back.wind_solar[p.r[0]])); });
    let common = pairs.length ? [...pairs[0].backtest.keys()].filter((t) => actual.has(t)) : [];
    pairs.slice(1).forEach((p) => { common = common.filter((t) => p.backtest.has(t)); });
    pairs.forEach((p) => { p.mae = common.reduce((a, t) => a + Math.abs(p.backtest.get(t) - actual.get(t)), 0) / Math.max(common.length, 1); });
    const best = pairs.sort((a, b) => a.mae - b.mae)[0];

    const forecasts = [];
    if (best) forecasts.push({ map: toPrice(blockMap(dem.forecasts[best.d[0]]), windSolar(best.r[0])), color: '#a6611a',
      label: `Best own models: ${best.d[1]} × ${best.r[1]} (backtest MAE ${best.mae.toFixed(1)} €)` });
    forecasts.push({ map: toPrice(blockMap(dem.forecasts?.smard_day_ahead), windSolar('smard_day_ahead')), color: '#5f5f5a', dashed: true,
      label: 'SMARD demand × SMARD wind & solar' });
    $('#price-legend').replaceChildren(legendItem('#111', false, 'Actual day-ahead price'), ...forecasts.map((f) => legendItem(f.color, f.dashed, f.label)), shadeItem());
    $('#price-note').textContent = 'FORECAST = DEMAND FORECAST MINUS WIND & SOLAR FORECAST, PRICED ON THE FITTED SUPPLY CURVE (SHAPE FROM 28 DAYS, LEVEL FROM THE LAST 3) · SMARD WIND & SOLAR ONLY REACH TODAY · ALL MODEL PAIRS ON THE PRICE PAGE';
    panel($('#price-chart'), $('#price-status'), () => drawChart($('#price-chart'), [...forecasts, { map: actual, color: '#111', actual: true }], { factor: 1, unit: '€', zero: true }));
  }

  // ---- timeframe ----
  function timeframe() {
    const group = $('#timeframe');
    Object.entries(SPANS).forEach(([days, label]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label; b.dataset.days = days;
      b.setAttribute('aria-pressed', String(+days === span));
      b.addEventListener('click', () => {
        span = +days;
        group.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        refresh();
      });
      group.append(b);
    });
  }
  function refresh() {
    panels.forEach((p) => p.draw());
  }

  const load = (url) => fetch(url, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(`Could not load data (${r.status})`); return r.json(); });
  Promise.all(['data/price.json', 'data/demand.json', 'data/supply.json'].map(load))
    .then(([pr, dem, sup]) => {
      const generated = new Date(dem.generated_at);
      tomorrow = Date.UTC(generated.getUTCFullYear(), generated.getUTCMonth(), generated.getUTCDate() + 1);
      $('#snapshot-updated').textContent = `LAST UPDATED: ${new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(generated).toUpperCase()}`;
      timeframe();
      [[() => pricePanel(pr, dem, sup), '#price-status'], [() => supplyPanel(sup), '#supply-status'], [() => demandPanel(dem), '#chart-status']]
        .forEach(([build, status]) => { try { build(); } catch (e) { $(status).textContent = `Data unavailable — ${e.message}`; console.error(e); } });
      refresh();
    })
    .catch((error) => {
      ['#price-status', '#supply-status', '#chart-status'].forEach((s) => { $(s).textContent = `Data unavailable — ${error.message}`; });
      console.error(error);
    });
})();
