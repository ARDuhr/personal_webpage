// Supply curves from price.json: one per day, fitted only on data available before it.
// A price forecast at time t is the price on that day's curve at the residual load
// (demand − wind − solar, GW): linear between points, flat beyond the ends.
window.PriceCurve = (() => {
  const parse = (pr) => (pr.curves || [])
    .map((c) => ({ from: Date.parse(c.from), x: c.x, y: c.y, level: c.level || 0 }))
    .sort((a, b) => a.from - b.from);

  // The latest curve that starts at or before t (curves sorted by `from`).
  function at(curves, t) {
    let lo = 0, hi = curves.length - 1, best = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (curves[mid].from <= t) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    return curves[best];
  }

  function price(curve, gw) {
    const { x, y } = curve;
    if (gw <= x[0]) return y[0];
    if (gw >= x.at(-1)) return y.at(-1);
    let lo = 0, hi = x.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (x[mid] <= gw) lo = mid; else hi = mid; }
    return y[lo] + ((gw - x[lo]) / (x[hi] - x[lo])) * (y[hi] - y[lo]);
  }

  return { parse, at, price };
})();
