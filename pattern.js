/* On-device nearest historical regimes. This is a descriptive statistic, not an order signal. */
(() => {
  "use strict";

  const WINDOW = 20, FORWARD = 5, MIN_CASES = 3, MAX_CASES = 10;
  // [t−20,t] supplies 20 daily returns, [t+1,t+5] is reserved for the outcome.
  const SPAN = WINDOW + FORWARD + 1;
  const minimum = WINDOW + 1 + MIN_CASES * SPAN;
  const isoTime = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/;

  function completeOnly(bars, now) {
    const history = [];
    let prevTime = -Infinity, prevDate = "";
    for (const bar of bars) {
      const stamp = bar?.closed_at;
      if (typeof stamp !== "string" || !isoTime.test(stamp)) return null;
      const ms = Date.parse(stamp);
      if (!Number.isFinite(ms)) return null;
      if (ms > now) continue;
      const day = stamp.slice(0,10);
      const wall = Date.parse(day+"T00:00:00Z");
      if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,10) !== day ||
          ms <= prevTime || day <= prevDate || (history.length && bar.symbol !== history[0].symbol) ||
          !Number.isFinite(bar.close) || bar.close <= 0 ||
          (bar.volume !== undefined && !(Number.isFinite(bar.volume) && bar.volume > 0))) return null;
      history.push(bar);
      prevTime = ms;
      prevDate = day;
    }
    return history;
  }

  function features(bars, end) {
    // Use one-pass sample variance to avoid cancellation in low-volatility windows.
    let mean = 0, m2 = 0;
    for (let k = 1; k <= WINDOW; k++) {
      const i = end - WINDOW + k;
      const change = bars[i].close / bars[i-1].close - 1;
      const delta = change - mean;
      mean += delta / k;
      m2 += delta * (change - mean);
    }
    return [
      bars[end].close / bars[end-5].close - 1,
      bars[end].close / bars[end-WINDOW].close - 1,
      Math.sqrt(Math.max(0,m2) / (WINDOW-1) * 252),
    ];
  }

  function scales(candidates) {
    return [0,1,2].map(j => {
      const avg = candidates.reduce((sum,c) => sum+c.values[j],0) / candidates.length;
      const ss = candidates.reduce((sum,c) => sum+(c.values[j]-avg)**2,0);
      return Math.sqrt(ss / (candidates.length-1));
    });
  }

  // Reject a close neighbour if choosing it would leave fewer than three
  // disjoint historical cases in a short series. All windows have equal length.
  function leavesEnough(endpoints, lastEnd) {
    let cursor = WINDOW, capacity = endpoints.length;
    for (const end of endpoints.slice().sort((a,b) => a-b)) {
      capacity += Math.floor((end-cursor) / SPAN);
      cursor = end+SPAN;
    }
    return capacity + Math.max(0, Math.floor((lastEnd-cursor)/SPAN) + 1) >= MIN_CASES;
  }

  function analyze(bars) {
    if (!Array.isArray(bars) || bars.length < minimum) return null;
    const history = completeOnly(bars, Date.now());
    if (!history || history.length < minimum) return null;
    const end = history.length-1, lastEnd = end-SPAN;
    const current = features(history,end);
    if (!current.every(Number.isFinite)) return null;
    const candidates = [];
    for (let i = WINDOW; i <= lastEnd; i++) {
      const values = features(history,i);
      if (!values.every(Number.isFinite)) return null;
      candidates.push({end:i,values});
    }
    // Standardized Euclidean distance. Constant features carry no information.
    const sd = scales(candidates);
    if (!sd.every(Number.isFinite)) return null;
    for (const c of candidates) {
      c.distance = c.values.reduce((s,x,j) =>
        s + (sd[j] > 1e-12 ? ((x-current[j])/sd[j])**2 : 0),0);
      if (!Number.isFinite(c.distance)) return null;
    }
    candidates.sort((a,b) => a.distance-b.distance || b.end-a.end);
    const chosen = [];
    for (const c of candidates) {
      if (chosen.some(i => Math.abs(c.end-i) < SPAN)) continue;
      if (chosen.length < MIN_CASES-1 && !leavesEnough([...chosen,c.end], lastEnd)) continue;
      chosen.push(c.end);
      if (chosen.length === MAX_CASES) break;
    }
    if (chosen.length < MIN_CASES) return null;
    // Only after selection read the five-session target, never as a feature.
    const matches = chosen.map(i => ({
      date:history[i].closed_at.slice(0,10),
      change:history[i+FORWARD].close/history[i].close-1,
    }));
    const outcomes = matches.map(m=>m.change).sort((a,b)=>a-b);
    if (!outcomes.every(Number.isFinite)) return null;
    const count=matches.length, mid=Math.floor(count/2);
    const median=count%2 ? outcomes[mid] : (outcomes[mid-1]+outcomes[mid])/2;
    return {
      asof:history[end].closed_at.slice(0,10),
      count,median,positive:outcomes.filter(value=>value>0).length/count,
      return5:current[0],return20:current[1],vol20:current[2],matches,
    };
  }

  const api=Object.freeze({analyze});
  if(typeof window!=="undefined")window.Pattern=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})();
