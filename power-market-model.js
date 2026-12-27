const snapshotUrl = 'data/demand.json';
const chart = document.querySelector('#demand-chart');
const statusText = document.querySelector('#chart-status');
const modelChoices = document.querySelector('#demand-model-choices');
const legend = document.querySelector('#demand-legend');
const updatedText = document.querySelector('#snapshot-updated');
const dataWindow = document.querySelector('#data-window');
const ns = 'http://www.w3.org/2000/svg';
// Same names, order and colours as the demand page; the TSOs' forecast is the dashed benchmark.
const MODELS = [
  ['level_seasonality_trend_weather_ext_holidays', 'Level Seasonality Trend + Extended Weather + Holidays', '#a6611a'],
  ['level_seasonality_trend_weather_holidays', 'Level Seasonality Trend + Weather + Holidays', '#6b3fa0'],
  ['level_seasonality_trend_weather', 'Level Seasonality Trend + Weather', '#d64027'],
  ['level_seasonality_trend', 'Level Seasonality Trend', '#1b69a5'],
  ['smard_day_ahead', 'SMARD Day-Ahead (TSOs)', '#5f5f5a'],
];
const SHOWN_BY_DEFAULT = new Set(['level_seasonality_trend_weather_ext_holidays', 'smard_day_ahead']);
const BENCHMARK = 'smard_day_ahead';
const FALLBACK_COLORS = ['#c2185b', '#5d6d7e', '#0097a7'];
let modelInfo = {};
let dashboard;

function makeSvg(tag, attributes = {}) {
  const node = document.createElementNS(ns, tag);
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
  return node;
}

function formatDate(value) {
  return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(value);
}

function formatTimestamp(value) {
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC'
  }).format(value).replace(',', ' ·');
}

function formatModelName(name) {
  return modelInfo[name]?.label || name.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function buildActuals(actuals) {
  const start = new Date(actuals.start);
  const step = actuals.interval_minutes * 60 * 1000;
  return actuals.values_mw.map((value, index) => ({ timestamp: new Date(start.getTime() + index * step), value }));
}

function drawChart() {
  const allActuals = buildActuals(dashboard.actuals);
  const availableForecasts = Object.values(dashboard.forecasts).flat().map((point) => ({ timestamp: new Date(point.timestamp), value: point.load_mw }));
  const forecastEnd = Math.max(...availableForecasts.map((point) => point.timestamp.getTime()));
  const actualEnd = allActuals.at(-1).timestamp.getTime();
  const halfWindow = 24 * 60 * 60 * 1000;
  const viewStart = actualEnd - halfWindow;
  const viewEnd = actualEnd + halfWindow;
  const actuals = Number.isFinite(forecastEnd)
    ? allActuals.filter((point) => point.timestamp.getTime() >= viewStart && point.timestamp.getTime() <= viewEnd)
    : allActuals;
  const actualSampleEvery = Math.max(1, Math.ceil(actuals.length / 1200));
  const visibleActuals = actuals.filter((_, index) => index % actualSampleEvery === 0 || index === actuals.length - 1);
  const selected = [...modelChoices.querySelectorAll('input:checked')].map((input) => input.value);
  const series = selected.map((name) => ({ name, points: dashboard.forecasts[name]
    .map((point) => ({ timestamp: new Date(point.timestamp), value: point.load_mw }))
    .filter((point) => point.timestamp.getTime() >= viewStart && point.timestamp.getTime() <= viewEnd) }));
  const allPoints = [...visibleActuals, ...series.flatMap((item) => item.points)];
  const values = allPoints.map((point) => point.value).filter(Number.isFinite);
  const minTime = Number.isFinite(forecastEnd) ? viewStart : Math.min(...allPoints.map((point) => point.timestamp.getTime()));
  const maxTime = Number.isFinite(forecastEnd) ? viewEnd : Math.max(...allPoints.map((point) => point.timestamp.getTime()));
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const range = Math.max(rawMax - rawMin, 1);
  const minValue = Math.floor((rawMin - range * .08) / 1000) * 1000;
  const maxValue = Math.ceil((rawMax + range * .08) / 1000) * 1000;
  // Draw in real pixels so text keeps its proportions at any panel size.
  const box = chart.getBoundingClientRect();
  const width = Math.max(Math.round(box.width), 200), height = Math.max(Math.round(box.height), 160);
  const left = 44, right = 8, top = 16, bottom = 26;
  chart.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  const x = (time) => left + ((time - minTime) / Math.max(maxTime - minTime, 1)) * plotWidth;
  const y = (value) => top + (1 - (value - minValue) / Math.max(maxValue - minValue, 1)) * plotHeight;
  chart.replaceChildren();

  for (let i = 0; i <= 4; i += 1) {
    const value = minValue + (maxValue - minValue) * i / 4;
    const yPos = y(value);
    chart.append(makeSvg('line', { x1: left, x2: width - right, y1: yPos, y2: yPos, stroke: '#d2d2ce', 'stroke-width': '1' }));
    const label = makeSvg('text', { x: left - 8, y: yPos + 3, fill: '#777', 'font-size': '10', 'font-family': 'DM Mono, monospace', 'text-anchor': 'end' });
    label.textContent = `${Math.round(value / 1000)} GW`;
    chart.append(label);
  }
  [[0, 'start'], [1, 'end']].forEach(([position, anchor]) => {
    const date = new Date(minTime + (maxTime - minTime) * position);
    const label = makeSvg('text', { x: x(date.getTime()), y: height - 8, fill: '#777', 'font-size': '10', 'font-family': 'DM Mono, monospace', 'text-anchor': anchor });
    label.textContent = formatTimestamp(date);
    chart.append(label);
  });
  const pathFor = (points) => points.filter((point) => Number.isFinite(point.value)).map((point, index) => `${index ? 'L' : 'M'}${x(point.timestamp.getTime()).toFixed(2)},${y(point.value).toFixed(2)}`).join(' ');
  chart.append(makeSvg('path', { d: pathFor(visibleActuals), fill: 'none', stroke: '#111', 'stroke-width': '1.35', 'vector-effect': 'non-scaling-stroke' }));
  series.forEach((item) => chart.append(makeSvg('path', {
    d: pathFor(item.points), fill: 'none', stroke: modelInfo[item.name].color, 'stroke-width': '1.7', 'vector-effect': 'non-scaling-stroke',
    ...(item.name === BENCHMARK ? { 'stroke-dasharray': '5 3' } : {}),
  })));

  if (Number.isFinite(forecastEnd)) dataWindow.textContent = `48H VIEW: ${formatTimestamp(new Date(viewStart)).toUpperCase()} — ${formatTimestamp(new Date(viewEnd)).toUpperCase()}`;

}

// The black actual line is the only fixed legend entry; each model's colour sits next to its checkbox.
function lineKey(color, dashed) {
  const line = document.createElement('span');
  line.className = `legend-line${dashed ? ' is-dashed' : ''}`;
  line.style.setProperty('--line', color);
  return line;
}

function prepareControls() {
  const available = Object.keys(dashboard.forecasts || {});
  const known = MODELS.map(([name]) => name);
  const names = [...known.filter((name) => available.includes(name)), ...available.filter((name) => !known.includes(name))];
  modelInfo = Object.fromEntries(MODELS.map(([name, label, color]) => [name, { label, color }]));
  names.filter((name) => !modelInfo[name]).forEach((name, i) => { modelInfo[name] = { color: FALLBACK_COLORS[i % FALLBACK_COLORS.length] }; });
  const actual = document.createElement('span');
  actual.className = 'legend-item';
  actual.append(lineKey('#111'), 'Actual demand');
  legend.replaceChildren(actual);
  names.forEach((name) => {
    const label = document.createElement('label');
    label.className = 'model-choice';
    const box = document.createElement('input');
    box.type = 'checkbox'; box.name = 'demand-model'; box.value = name;
    box.checked = SHOWN_BY_DEFAULT.has(name) || !known.includes(name);
    box.addEventListener('change', drawChart);
    label.append(box, lineKey(modelInfo[name].color, name === BENCHMARK), document.createTextNode(formatModelName(name)));
    modelChoices.append(label);
  });
  if (!names.length) modelChoices.insertAdjacentText('beforeend', 'No forecasting models available yet');
}

async function loadDashboard() {
  try {
    const response = await fetch(snapshotUrl, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Could not load data (${response.status})`);
    dashboard = await response.json();
    // Forecasts arrive as 15-minute blocks { start, values_mw }; this page uses point lists.
    dashboard.forecasts = Object.fromEntries(Object.entries(dashboard.forecasts || {}).map(([name, b]) => [name, b.values_mw.flatMap((v, i) => (v == null ? [] : [{ timestamp: new Date(Date.parse(b.start) + i * 900e3).toISOString(), load_mw: v }]))]));
    if (!dashboard.actuals?.values_mw?.length) throw new Error('The dashboard snapshot contains no demand data.');
    prepareControls();
    drawChart();
    statusText.classList.add('is-hidden');
    let size = '';
    new ResizeObserver(([entry]) => {
      const next = `${Math.round(entry.contentRect.width)}x${Math.round(entry.contentRect.height)}`;
      if (next !== size) { size = next; drawChart(); }
    }).observe(chart);
    const updated = new Date(dashboard.generated_at);
    updatedText.textContent = `LAST UPDATED: ${formatDate(updated).toUpperCase()}`;
  } catch (error) {
    statusText.textContent = `Data unavailable — ${error.message}`;
    console.error(error);
  }
}

loadDashboard();
