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
  const dayMs = 86400000;
  const requireData = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  // A selected security is separate from the small, permanent default list.
  const registry = new Map();
  const venues = new Map([
    ["NASDAQ", "OQ"], ["NYSE", "N"], ["AMEX", "AM"], ["US", "OQ"],
    ["NYSEAMERICAN", "AM"], ["NYSEARCA", "AM"], ["ARCA", "AM"],
    ["NYSETEXAS", "AM"], ["TXSE", "AM"],
    ["BATS", "AM"], ["CBOE", "AM"], ["CBOEBZX", "AM"], ["BZX", "AM"],
    ["NASDAQGS", "OQ"], ["NASDAQGM", "OQ"], ["NASDAQCM", "OQ"],
    ["XNAS", "OQ"], ["XNYS", "N"], ["XASE", "AM"], ["ARCX","AM"]
  ]);
  const aliases = new Map([["SSE","SH"], ["SZSE","SZ"], ["BSE","BJ"]]);
  const isUS = symbol => registry.get(symbol)?.us === true;
  const name = symbol => registry.get(symbol)?.name ?? symbol;

  function register(listing) {
    const symbol = listing?.symbol;
    requireData(typeof symbol === "string" && typeof listing.name === "string" &&
      listing.name.trim() && listing.name.length <= 320 && !/[\x00-\x1f<>]/.test(listing.name),
      "证券信息无效");
    const raw = String(listing.exchange ?? "").trim().toUpperCase().replace(/[\s_-]/g,"");
    const exchange = aliases.get(raw) ?? raw;
    const us = venues.has(exchange);
    if (us) {
      requireData(/^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$/.test(symbol) &&
        !/^(?:BTC|ETH|XBT|DOGE|XRP)(?:[.-]?USDT?)?$/.test(symbol), "不支持的美股代码");
    } else {
      const expected = /^6(?:0|8)\d{4}$/.test(symbol) ? "SH"
        : /^(?:00|30)\d{4}$/.test(symbol) ? "SZ"
        : /^(?:92\d{4}|[48]\d{5})$/.test(symbol) ? "BJ" : "";
      requireData(expected && exchange === expected, "A 股代码与交易所不符");
    }
    const previous = registry.get(symbol);
    registry.set(symbol, {
      us, name: watchlist[symbol] ?? listing.name.trim(), exchange,
      suffix: previous?.suffix ?? venues.get(exchange),
      // The directory encodes NYSE preferred series as BAC.PB. Tencent uses
      // BAC-B for the same security, while ordinary classes retain BRK.B.
      ticker: us ? "us" + symbol.replace("-", ".").replace(/\.P([A-Z0-9]{0,3})$/, "-$1")
        : exchange.toLowerCase() + symbol
    });
    return symbol;
  }
  for (const symbol of symbols) {
    const exchange = /^[A-Z]/.test(symbol) ? "NASDAQ" : symbol[0] === "6" ? "SH" : "SZ";
    register({symbol, name: watchlist[symbol], exchange});
  }

  function ticker(symbol) {
    requireData(registry.has(symbol), "请先从股票搜索结果选择证券");
    return registry.get(symbol).ticker;
  }

  function quoteVenue(symbol, fields) {
    requireData(Array.isArray(fields) && typeof fields[2] === "string", "报价缺少证券代码");
    if (!isUS(symbol)) {
      requireData(fields[2] === symbol, "报价与证券代码不符");
      return "";
    }
    const prefix = ticker(symbol).slice(2) + ".";
    const suffix = fields[2].slice(prefix.length);
    requireData(fields[2].startsWith(prefix) && ["OQ", "N", "AM"].includes(suffix),
      "报价与美股代码不符");
    return suffix;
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
    const suffix = quoteVenue(symbol, fields);
    const s = fields[30];
    requireData(typeof s === "string" && (us || /^\d{14}$/.test(s)), "缺少行情时间");
    const stamp = us ? s.replace(" ", "T") : s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8) +
      "T" + s.slice(8, 10) + ":" + s.slice(10, 12) + ":" + s.slice(12);
    const offset = offsetFor(stamp.slice(0, 10), us);
    const time = marketTime(stamp, offset);
    requireData(time <= cutoff + 120000 && cutoff - time <= 14 * dayMs, "报价时间异常");
    const result = {
      symbol, name: name(symbol), currency: us ? "USD" : "CNY",
      price: number(fields[3]), previous: number(fields[4]), asof: stamp + offset
    };
    if (us) registry.get(symbol).suffix = suffix;
    return result;
  }

  function completedBars(symbol, rows, cutoff) {
    requireData(Array.isArray(rows), "缺少日线");
    const us = isUS(symbol);
    const bars = [], splits = [];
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
      // Ignore suspended sessions. They cannot supply a price for a fill.
      if (lots === 0 || (typeof lots === "string" && /^0+(?:\.0+)?$/.test(lots))) continue;
      const [open, close, high, low] = [o, c, h, l].map(number);
      requireData(high >= Math.max(open, close) && low <= Math.min(open, close), "价格区间错误");
      const shares = number(lots) * (us || symbol.startsWith("68") ? 1 : 100);
      const volume = Math.round(shares);
      requireData(Number.isSafeInteger(volume) && volume > 0 &&
        Math.abs(shares - volume) < 0.000001, "成交股数无效");
      // Raw US daily series include split information on the effective date.
      // Never infer an action from a price jump, or use one on an unfinished bar.
      const action = us && row[6]?.hgcgContent;
      if (action) {
        const match = /^每(\d+(?:\.\d+)?)股(?:拆分成|合成)(\d+(?:\.\d+)?)股$/.exec(action);
        requireData(match && (!row[6].cqr || row[6].cqr === day), "无法核实拆并股比例");
        splits.push({index:bars.length, ratio:number(match[2]) / number(match[1])});
      }
      bars.push({symbol, opened_at: day + "T09:30:00" + offset,
        closed_at: closeStamp + offset, open, high, low, close, volume});
    }
    requireData(bars.length > 0, "暂无已收盘且有成交的日线");
    // Normalize OHLC to today's share basis. Volume stays as traded.
    for (const {index, ratio} of splits) {
      requireData(Number.isFinite(ratio) && ratio > 0, "拆并股比例无效");
      for (let i=0; i<index; i++) {
        for (const key of ["open","high","low","close"]) bars[i][key] = number(bars[i][key] / ratio);
      }
    }
    return {bars, splitAdjusted:splits.length>0};
  }

  async function history(symbol) {
    const base = ticker(symbol);
    const listing = registry.get(symbol);
    const us = listing.us;
    const venue = listing.suffix;
    const result = await readHistory(symbol, base, venue);
    if (us && result.redirect) return (await readHistory(symbol, base, result.redirect, false)).history;
    return result.history;
  }

  async function readHistory(symbol, base, venue, redirect = true) {
    const us = isUS(symbol);
    const code = base + (us ? "."+venue : "");
    const path = base.startsWith("bj") ? "newfqkline" : "fqkline";
    const url = "https://web.ifzq.gtimg.cn/appstock/app/" + path + "/get?param=" +
      code + ",day,,,520," + (us ? "" : "qfq");
    const {data, cutoff} = await read(url, response => response.json());
    const series = data?.data?.[code];
    requireData(data?.code === 0 && series, "无法读取个股行情");
    const fields = series.qt?.[code];
    const actual = quoteVenue(symbol, fields);
    if (us && actual !== venue) {
      // Tencent can return just a current quote when the market suffix is wrong.
      requireData(redirect, "美股上市地与报价不一致");
      return {redirect: actual};
    }
    const latest = quote(symbol, fields, cutoff);
    const qfq = !us && Array.isArray(series.qfqday) && series.qfqday.length > 0;
    const {bars, splitAdjusted} = completedBars(symbol, qfq ? series.qfqday : series.day,
      Math.min(cutoff, Date.parse(latest.asof)));
    requireData(cutoff - Date.parse(bars[bars.length - 1].closed_at) <= 14 * dayMs, "日线已过期");
    return {history:{
      symbol, name: name(symbol), currency: latest.currency, bars, provider: "腾讯证券",
      source_url: url, adjustment: qfq ? "前复权" : splitAdjusted ? "拆并股调整" : "未复权", quote: latest
    }};
  }

  async function batch(group, partial = false) {
    const url = "https://qt.gtimg.cn/q=" + group.map(ticker).join(",");
    const {data, cutoff} = await read(url, async response =>
      new TextDecoder("gbk", {fatal: true}).decode(await response.arrayBuffer()));
    const result = {};
    const byCode = new Map(group.map(s => [ticker(s),s]));
    for (const line of data.trim().split(/\r?\n/)) {
      const match = /^v_([a-z]{2}[A-Z0-9.-]+)="([^"\r\n]+)";$/.exec(line.trim());
      const symbol = match && byCode.get(match[1]);
      requireData(symbol && !result[symbol], "报价格式错误");
      try {
        result[symbol] = quote(symbol, match[2].split("~"), cutoff);
      } catch (error) {
        if (!partial) throw error;
      }
    }
    requireData(partial || Object.keys(result).length === group.length, "批量报价不完整");
    return result;
  }

  async function quotes(extraSymbols=[]) {
    const extra = [...new Set(extraSymbols)].filter(s=>registry.has(s) && !symbols.includes(s));
    const requests = [];
    for (const us of [false,true]) {
      const sameMarket = symbol => isUS(symbol) === us;
      requests.push(batch(symbols.filter(sameMarket)));
      const more = extra.filter(sameMarket);
      for (let i=0; i<more.length; i+=40) requests.push(batch(more.slice(i,i+40),true));
    }
    const batches = await Promise.allSettled(requests);
    const valid = batches.filter(x => x.status === "fulfilled");
    if (!valid.length) throw batches[0].reason;
    return Object.assign({}, ...valid.map(x => x.value));
  }

  const api = Object.freeze({watchlist, register, name, isUS, history, quotes});
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.Market = api;
})();
