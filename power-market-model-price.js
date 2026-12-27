// Overview price panel: actual day-ahead prices for today and tomorrow (UTC) against one
// forecast: the TSOs' demand forecast (SMARD) minus our weather-driven wind & solar forecast
// (SMARD's own only reaches today), priced on the day's fitted supply curve.
// The price page has every demand × renewables pair and their accuracy.
(() => {
  const DATA_URLS = ['data/price.json', 'data/demand.json', 'data/supply.json'];
  const STEP = 15 * 60e3, DAY = 24 * 3600e3;
  const FORECAST_COLOR = '#d64027';
  const ns = 'http://www.w3.org/2000/svg';
  const chart = document.querySelector('#price-chart');
  const status = document.querySelector('#price-status');
  const legend = document.querySelector('#price-legend');
  const note = document.querySelector('#price-note');

  const el = (tag, attrs = {}) => {
    const node = document.createElementNS(ns, tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
    return node;
  };
  const label = (x, y, str, anchor = 'start') => {
    const t = el('text', { x, y, fill: '#777', 'font-size': '10', 'font-family': 'DM Mono, monospace', 'text-anchor': anchor });
    t.textContent = str;
    return t;
  };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const stamp = (t) => { const d = new Date(t); return `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}`; };
  // A 15-minute block { start, values_mw } (nulls for gaps) as Map(time -> value).
  const blockMap = (block) => {
    const map = new Map();
    if (!block) return map;
    const t0 = Date.parse(block.start);
    block.values_mw.forEach((v, i) => { if (v != null) map.set(t0 + i * STEP, v); });
    return map;
  };

  function forecast(pr, dem, sup) {
    const curves = PriceCurve.parse(pr);
    const cats = sup.res?.forecast_by_category_mw?.site_weather_gbm;
    if (!curves.length || !cats) return new Map();
    const solar = blockMap({ start: sup.start, values_mw: cats.solar });
    const wind = blockMap({ start: sup.start, values_mw: cats.wind });
    const out = new Map();
    blockMap(dem.forecasts?.smard_day_ahead).forEach((load, t) => {
      if (!solar.has(t) || !wind.has(t)) return;
      const residualGw = (load - solar.get(t) - wind.get(t)) / 1000;
      out.set(t, PriceCurve.price(PriceCurve.at(curves, t), residualGw));
    });
    return out;
  }

  let view;
  function draw() {
    if (!view) return;
    const { actual, predicted, from, to, tomorrow } = view;
    const inView = (m) => [...m].filter(([t]) => t >= from && t < to);
    const a = inView(actual), f = inView(predicted);
    const values = [...a, ...f].map(([, v]) => v);
    if (!values.length) throw new Error('No prices in the last two days.');
    const step = [25, 50, 100, 200].find((s) => (Math.max(...values) - Math.min(...values)) / s <= 5) || 250;
    const minValue = Math.floor(Math.min(0, ...values) / step) * step;
    const maxValue = Math.ceil(Math.max(...values) / step) * step;
    // Draw in real pixels so text keeps its proportions at any panel size.
    const box = chart.getBoundingClientRect();
    const width = Math.max(Math.round(box.width), 200), height = Math.max(Math.round(box.height), 160);
    const left = 44, right = 8, top = 16, bottom = 26;
    chart.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const x = (t) => left + ((t - from) / (to - from)) * (width - left - right);
    const y = (v) => top + (1 - (v - minValue) / Math.max(maxValue - minValue, 1)) * (height - top - bottom);
    chart.replaceChildren();

    for (let v = minValue; v <= maxValue; v += step) {
      chart.append(el('line', { x1: left, x2: width - right, y1: y(v), y2: y(v), stroke: v === 0 ? '#9a9a96' : '#d2d2ce', 'stroke-width': '1' }));
      chart.append(label(left - 8, y(v) + 3, `${v} €`, 'end'));
    }
    chart.append(el('line', { x1: x(tomorrow), x2: x(tomorrow), y1: top, y2: height - bottom, stroke: '#9a9a96', 'stroke-dasharray': '3 3', 'vector-effect': 'non-scaling-stroke' }));
    chart.append(label(x(tomorrow) + 5, top + 9, 'TOMORROW'));
    [from, tomorrow].forEach((day) => chart.append(label(x(day + DAY / 2), height - 8, stamp(day), 'middle')));

    const path = (points) => points.map(([t, v], i) => {
      const gap = i && t - points[i - 1][0] > STEP; // break the line across missing data
      return `${!i || gap ? 'M' : 'L'}${x(t).toFixed(2)},${y(v).toFixed(2)}`;
    }).join(' ');
    chart.append(el('path', { d: path(f), fill: 'none', stroke: FORECAST_COLOR, 'stroke-width': '1.7', 'vector-effect': 'non-scaling-stroke' }));
    chart.append(el('path', { d: path(a), fill: 'none', stroke: '#111', 'stroke-width': '1.35', 'vector-effect': 'non-scaling-stroke' }));

    const aboutTomorrow = a.some(([t]) => t >= tomorrow);
    legend.innerHTML = '<span class="legend-item"><span class="legend-line" style="--line:#111"></span>Actual day-ahead price</span>'
      + `<span class="legend-item"><span class="legend-line" style="--line:${FORECAST_COLOR}"></span>Forecast: SMARD demand × Site Weather (GBM) wind &amp; solar</span>`;
    note.textContent = `${aboutTomorrow ? "TOMORROW'S AUCTION RESULT IS PUBLISHED · " : ''}FORECAST = DEMAND FORECAST MINUS WIND & SOLAR FORECAST, PRICED ON THE FITTED SUPPLY CURVE (SHAPE FROM 28 DAYS, LEVEL FROM THE LAST 3) · ALL MODEL PAIRS AND THEIR ACCURACY ON THE PRICE PAGE`;
  }

  Promise.all(DATA_URLS.map((url) => fetch(url, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(`Could not load data (${r.status})`); return r.json(); })))
    .then(([pr, dem, sup]) => {
      const generated = new Date(pr.generated_at);
      const tomorrow = Date.UTC(generated.getUTCFullYear(), generated.getUTCMonth(), generated.getUTCDate() + 1);
      view = { actual: blockMap(pr.price), predicted: forecast(pr, dem, sup), from: tomorrow - DAY, to: tomorrow + DAY, tomorrow };
      draw();
      status.classList.add('is-hidden');
      let size = '';
      new ResizeObserver(([entry]) => {
        const next = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
        if (next !== size) { size = next; draw(); }
      }).observe(chart);
    })
    .catch((error) => {
      status.textContent = `Data unavailable — ${error.message}`;
      console.error(error);
    });
})();
