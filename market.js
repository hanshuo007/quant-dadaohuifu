/* Direct, read-only market data. Quote text is parsed as data and never executed. */
(() => {
  "use strict";

  const watchlist = Object.freeze({
    "600519": "贵州茅台", "000001": "平安银行", "600036": "招商银行",
    "300750": "宁德时代", "002594": "比亚迪", "601318": "中国平安",
    "600900": "长江电力", "000858": "五粮液",
    AAPL: "苹果", MSFT: "微软", TSLA: "特斯拉", NVDA: "英伟达",
    AMZN: "亚马逊", META: "Meta Platforms", GOOGL: "谷歌-A", AMD: "超威半导体"
  });
  const symbols = Object.keys(watchlist);
  const isUS = symbol => symbols.includes(symbol) && /^[A-Z]+$/.test(symbol);
  const dayMs = 86400000;
  const requireData = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  function ticker(symbol) {
    requireData(symbols.includes(symbol), "证券代码不在观察列表中");
    if (isUS(symbol)) return "us" + symbol;
    return (symbol.startsWith("6") ? "sh" : "sz") + symbol;
  }

  async function read(url, parse) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, {
        credentials: "omit", redirect: "error", cache: "no-store", signal: controller.signal
      });
      requireData(response.status === 200, "行情服务返回 HTTP " + response.status);
      const data = await parse(response);
      // Chrome hides Date unless it is exposed by CORS. Never advance the clock
      // on the basis of the server's response timestamp.
      const now = Date.now();
      const server = Date.parse(response.headers.get("Date") || "");
      const cutoff = Number.isFinite(server) ? Math.min(now, server) : now;
      requireData(now - cutoff <= dayMs, "行情服务响应已过期");
      return {data, cutoff};
    } finally {
      clearTimeout(timeout);
    }
  }

  function number(value) {
    requireData(typeof value === "number" ||
      (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)), "行情数值格式错误");
    const n = Number(value);
    requireData(Number.isFinite(n) && n > 0, "行情数值无效");
    return n;
  }

  // US equity sessions never cross the Sunday DST transition. Derive the
  // offset on the trading date itself, independent of the viewer's computer.
  const eastern = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", timeZoneName: "longOffset", hour: "2-digit"
  });
  function offsetFor(day, us) {
    if (!us) return "+08:00";
    const noon = Date.parse(day + "T17:00:00Z");
    requireData(Number.isFinite(noon), "交易日期无效");
    const zone = eastern.formatToParts(noon).find(p => p.type === "timeZoneName")?.value;
    requireData(zone === "GMT-04:00" || zone === "GMT-05:00", "纽约时区无效");
    return zone.slice(3);
  }

  function marketTime(stamp, offset) {
    requireData(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(stamp), "行情时间格式错误");
    const wall = Date.parse(stamp + "Z");
    requireData(Number.isFinite(wall) &&
      new Date(wall).toISOString().slice(0, 19) === stamp, "行情时间无效");
    return Date.parse(stamp + offset);
  }

  function quote(symbol, fields, cutoff) {
    const us = isUS(symbol);
    requireData(Array.isArray(fields) && fields[2] === (us ? symbol+".OQ" : symbol), "报价与证券代码不符");
    const s = fields[30];
    requireData(typeof s === "string" && (us || /^\d{14}$/.test(s)), "缺少行情时间");
    const stamp = us ? s.replace(" ", "T") : s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8) +
      "T" + s.slice(8, 10) + ":" + s.slice(10, 12) + ":" + s.slice(12);
    const offset = offsetFor(stamp.slice(0, 10), us);
    const time = marketTime(stamp, offset);
    requireData(time <= cutoff + 120000 && cutoff - time <= 14 * dayMs, "报价时间异常");
    return {
      symbol, name: watchlist[symbol], currency: us ? "USD" : "CNY",
      price: number(fields[3]), previous: number(fields[4]), asof: stamp + offset
    };
  }

  function completedBars(symbol, rows, cutoff) {
    requireData(Array.isArray(rows), "缺少日线");
    const us = isUS(symbol);
    const bars = [];
    let last = -Infinity;
    for (const row of rows) {
      requireData(Array.isArray(row) && row.length >= 6, "日线格式错误");
      const [day, o, c, h, l, lots] = row;
      const offset = offsetFor(day, us);
      const closeStamp = day + (us ? "T16:00:00" : "T15:00:00");
      const closeTime = marketTime(closeStamp, offset);
      const weekday = new Date(closeTime).getUTCDay();
      requireData(closeTime > last && weekday > 0 && weekday < 6, "交易日重复或顺序错误");
      last = closeTime;
      if (closeTime > cutoff) continue;
      const [open, close, high, low] = [o, c, h, l].map(number);
      requireData(high >= Math.max(open, close) && low <= Math.min(open, close), "价格区间错误");
      const shares = number(lots) * (us ? 1 : 100);
      const volume = Math.round(shares);
      requireData(Number.isSafeInteger(volume) && volume > 0 &&
        Math.abs(shares - volume) < 0.000001, "成交股数无效");
      bars.push({symbol, opened_at: day + "T09:30:00" + offset,
        closed_at: closeStamp + offset, open, high, low, close, volume});
    }
    requireData(bars.length >= 400, "历史行情不完整");
    return bars;
  }

  async function history(symbol) {
    const us = isUS(symbol);
    const code = ticker(symbol) + (us ? ".OQ" : "");
    const url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" + code + ",day,,,520," + (us ? "" : "qfq");
    const {data, cutoff} = await read(url, response => response.json());
    const series = data?.data?.[code];
    requireData(data?.code === 0 && series, "无法读取个股行情");
    const latest = quote(symbol, series.qt?.[code], cutoff);
    const bars = completedBars(symbol, us ? series.day : series.qfqday, Math.min(cutoff, Date.parse(latest.asof)));
    requireData(cutoff - Date.parse(bars[bars.length - 1].closed_at) <= 14 * dayMs, "日线已过期");
    return {
      symbol, name: watchlist[symbol], currency: latest.currency, bars, provider: "腾讯证券",
      source_url: url, adjustment: us ? "未复权" : "前复权", quote: latest
    };
  }

  async function batch(us) {
    const group = symbols.filter(symbol => isUS(symbol) === us);
    const url = "https://qt.gtimg.cn/q=" + group.map(ticker).join(",");
    const {data, cutoff} = await read(url, async response =>
      new TextDecoder("gbk", {fatal: true}).decode(await response.arrayBuffer()));
    const result = {};
    for (const line of data.trim().split(/\r?\n/)) {
      const match = /^v_((?:sh|sz|us)(\d{6}|[A-Z]+))="([^"\r\n]+)";$/.exec(line.trim());
      requireData(match && group.includes(match[2]) && ticker(match[2]) === match[1] &&
        !result[match[2]], "报价格式错误");
      const symbol = match[2];
      result[symbol] = quote(symbol, match[3].split("~"), cutoff);
    }
    requireData(Object.keys(result).length === group.length, "批量报价不完整");
    return result;
  }

  async function quotes() {
    const batches = await Promise.allSettled([batch(false), batch(true)]);
    const valid = batches.filter(x => x.status === "fulfilled");
    if (!valid.length) throw batches[0].reason;
    return Object.assign({}, ...valid.map(x => x.value));
  }

  const api = Object.freeze({watchlist, isUS, history, quotes});
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Market = api;
})();
