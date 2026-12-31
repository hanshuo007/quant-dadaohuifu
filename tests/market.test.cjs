"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const Market = require("../market.js");

// Protocol fixtures only. Production code has no offline quote or price substitutes.
const now = Date.parse("2026-12-31T14:45:08+08:00");
function qt(symbol) {
  const entry = Array(35).fill("");
  entry[2] = Market.isUS(symbol) ? symbol+".OQ" : symbol;
  entry[3] = "18.10";
  entry[4] = "18.29";
  entry[30] = Market.isUS(symbol) ? "2026-12-30 16:01:30" : "20261231144500";
  return entry;
}
function sample() {
  const rows = [];
  for (let i = 650; i >= 0; i--) {
    const d = new Date(now - i * 86400000);
    if (d.getUTCDay() > 0 && d.getUTCDay() < 6) {
      rows.push([d.toISOString().slice(0, 10), "17.8", "18.29", "19", "17.2", "6543.000"]);
    }
  }
  return {code: 0, data: {sh600519: {qfqday: rows, qt: {sh600519: qt("600519")}}}};
}
function substitute(t, respond) {
  t.mock.method(Date, "now", () => now);
  return t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    return respond(url);
  });
}
function ticker(symbol) {
  if (Market.isUS(symbol)) return "us" + symbol;
  return (symbol.startsWith("6") ? "sh" : "sz") + symbol;
}
function group(us) {
  return Object.keys(Market.watchlist).filter(s=>Market.isUS(s)===us);
}
function quotes(us=false) {
  return group(us)
    .map(s => 'v_' + ticker(s) + '="' + qt(s).join("~") + '";').join("\r\n");
}

test("only approved symbols can enter the Tencent URL", async t => {
  const request = substitute(t, () => assert.fail("must reject before I/O"));
  assert.equal(Object.keys(Market.watchlist).length, 16);
  for (const symbol of ["__proto__", "constructor", "FAKE", 600519, "600519,day,,,2,qfq"]) {
    await assert.rejects(Market.history(symbol));
  }
  assert.equal(request.mock.callCount(), 0);
});

test("dated unadjusted quote stays separate from completed qfq bars",async t => {
  substitute(t, url => {
    assert.equal(url,"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh600519,day,,,520,qfq");
    return Response.json(sample());
  });
  const data = await Market.history("600519");
  assert.deepEqual(data.quote,{symbol:"600519",name:"贵州茅台",currency:"CNY",price:18.1,
    previous:18.29,asof:"2026-12-31T14:45:00+08:00"});
  assert.deepEqual(data.bars.at(-1),{symbol:"600519",opened_at:"2026-12-30T09:30:00+08:00",
    closed_at:"2026-12-30T15:00:00+08:00",open:17.8,close:18.29,high:19,low:17.2,volume:654300});
});

test("strict validation rejects corrupt price, time, ticker and volume", async t => {
  let data;
  substitute(t, () => Response.json(data));
  for (const corrupt of [
    s => s.qfqday[0][3] = "NaN",
    s => s.qfqday[0][3] = "1",
    s => s.qfqday[0][5] = "0.001",
    s => s.qfqday[0][0] = "2026-02-30",
    s => s.qfqday[1] = s.qfqday[0],
    s => s.qt.sh600519[2] = "000001",
    s => s.qt.sh600519[30] = "20261231150100",
    s => s.qt.sh600519[30] = "20261131101010",
    s => s.qt.sh600519[3] = true,
  ]) {
    data = sample();
    corrupt(data.data.sh600519);
    await assert.rejects(Market.history("600519"));
  }
});

test("all symbols load via one non-executable quote request per market", async t => {
  const request = substitute(t, url => {
    const us = url.includes("q=us");
    assert.equal(url, "https://qt.gtimg.cn/q="+group(us).map(ticker).join(","));
    return new Response(quotes(us));
  });
  const values = await Market.quotes();
  assert.equal(request.mock.callCount(),2);
  assert.deepEqual(Object.keys(values).sort(),Object.keys(Market.watchlist).sort());
  assert.deepEqual(values.GOOGL,{symbol:"GOOGL",name:"谷歌-A",currency:"USD",
    price:18.1,previous:18.29,asof:"2026-12-30T16:01:30-05:00"});
  assert.deepEqual(values["000001"],{symbol:"000001",name:"平安银行",currency:"CNY",
    price:18.1,previous:18.29,asof:"2026-12-31T14:45:00+08:00"});
});

test("one unavailable market does not discard quotes from the other", async t => {
  substitute(t, url => url.includes("q=us") ? new Response("limit",{status:429}) : new Response(quotes()));
  assert.deepEqual(Object.keys(await Market.quotes()).sort(),group(false).sort());
});

test("US bars use New York DST, share volume and completed sessions only", async t => {
  substitute(t, url => {
    assert.equal(url,"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=usGOOGL.OQ,day,,,520,");
    const day=sample().data.sh600519.qfqday;
    return Response.json({code:0,data:{"usGOOGL.OQ":{day,qt:{"usGOOGL.OQ":qt("GOOGL")}}}});
  });
  const result=await Market.history("GOOGL");
  assert.equal(result.currency,"USD");
  assert.equal(result.bars.at(-1).closed_at,"2026-12-30T16:00:00-05:00");
  assert.equal(result.bars.at(-1).volume,6543);
  assert.equal(result.bars.find(b=>b.opened_at.startsWith("2026-07-08")).opened_at,"2026-07-08T09:30:00-04:00");
});

test("reject unexpected script content, missing symbols, duplicates and HTTP errors",async t => {
  let response;
  substitute(t,()=>response);
  for (response of [
    new Response(quotes()+"\nthrow Error('not data')"),
    new Response(quotes().split("\r\n")[0]),
    new Response(quotes()+"\n"+quotes()),
    new Response("limit",{status:429}),
  ]) {
    await assert.rejects(Market.quotes());
  }
});
