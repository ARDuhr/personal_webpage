// "Tomorrow at a glance" strip shared by the demand, supply and price pages.
// Each page computes its own numbers and calls Tomorrow.render(...). "Tomorrow"
// is the UTC day after the data was generated, like every time on these pages.
window.Tomorrow = (() => {
  const STEP = 15 * 60e3, DAY = 24 * 3600e3;
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const pad2 = (n) => String(n).padStart(2, '0');
  const time = (t) => { const d = new Date(t); return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
  const date = (t) => { const d = new Date(t); return `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}`; };

  // [start, end) of the UTC day after `generatedAt`.
  function day(generatedAt) {
    const d = new Date(generatedAt);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    return { start, end: start + DAY };
  }

  // Summary of value(t) over the day's quarter-hours; null unless (almost) the whole day is covered.
  function stats(value, { start, end }) {
    let sum = 0, n = 0, max = -Infinity, min = Infinity, maxT = null, minT = null;
    for (let t = start; t < end; t += STEP) {
      const v = value(t);
      if (v == null || !Number.isFinite(v)) continue;
      sum += v; n += 1;
      if (v > max) { max = v; maxT = t; }
      if (v < min) { min = v; minT = t; }
    }
    return n >= 92 ? { avg: sum / n, max, maxT, min, minT, n } : null;
  }

  // tiles: [{ label, value, unit, sub }]
  function render(container, { when, source, tiles }) {
    if (!container) return;
    container.innerHTML = `<div class="kpi-head"><span>TOMORROW · ${date(when.start)} (UTC)</span><span>${source}</span></div>`
      + tiles.map((t) => `<div class="kpi-tile"><p class="kpi-label">${t.label}</p>`
        + `<p class="kpi-value">${t.value}<span>${t.unit || ''}</span></p><p class="kpi-sub">${t.sub || ''}</p></div>`).join('');
    container.hidden = false;
  }

  return { STEP, DAY, day, stats, render, time, date };
})();
