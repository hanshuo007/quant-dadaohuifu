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

test("register CN and US listings without changing the fixed watchlist or permitting invalid codes",()=>{
  const original = {...Market.watchlist};
  for (const [symbol,name,exchange] of [
    ["600000","浦发银行","SH"],["301611","珂玛科技","SZ"],["920001","纬达光电","BJ"],
    ["NET","Cloudflare","NYSE"],["BRK.B","伯克希尔B","NYSE"],["UUUU","Energy Fuels","AMEX"],
    ["NFLX","奈飞","NASDAQ"],["BABA","阿里巴巴","US"]
  ]) {
    assert.equal(Market.register({symbol,name,exchange}),symbol);
    assert.equal(Market.name(symbol),name);
    assert.equal(Market.isUS(symbol),!/^\d/.test(symbol));
  }
  assert.deepEqual(Market.watchlist,original);
  for(const [symbol,exchange] of [
    ["BTC","US"],["BTC-USD","US"],["ETH","NASDAQ"],["EUR/USD","US"],
    ["BABA","HK"],["123456","SH"],["600012","SZ"],["BRK.B.N","US"],
    ["../AAPL","US"],["NVDA,usTSLA","US"],["__proto__","US"]
  ]) assert.throws(()=>Market.register({symbol,name:"bad",exchange}));
});

test("Beijing IPO uses the extended history endpoint and skips suspended sessions",async t=>{
  const symbol=Market.register({symbol:"920007",name:"酉立智能",exchange:"BJ"});
  substitute(t,url=>{
    assert.match(url,/newfqkline\/get\?param=bj920007,day,,,520,qfq$/);
    const days=sample().data.sh600519.qfqday.slice(-6);
    days[1][5]="0.00";
    return Response.json({code:0,data:{bj920007:{day:days,qt:{bj920007:qt(symbol)}}}});
  });
  const h=await Market.history(symbol);
  assert.equal(h.bars.length,4);
  assert.equal(h.bars[0].volume,654300);
  assert.equal(h.adjustment,"未复权");
});

test("STAR stock volumes are already measured in shares",async t=>{
  const symbol=Market.register({symbol:"688981",name:"中芯国际",exchange:"SH"});
  substitute(t,()=>Response.json({code:0,data:{sh688981:{
    day:sample().data.sh600519.qfqday,qt:{sh688981:qt(symbol)}
  }}}));
  assert.equal((await Market.history(symbol)).bars.at(-1).volume,6543);
});

test("generic US exchange resolves venue while preserving corporate actions",async t=>{
  const symbol=Market.register({symbol:"XYZQ",name:"Class A",exchange:"US"});
  const calls=[];
  const prices=[
    ["2026-12-24","100","100","100","100","400"],
    ["2026-12-28","10","10","10","10","1500",{hgcgContent:"每1股拆分成10股"}],
    ["2026-12-29","20","20","20","20","700",{hgcgContent:"每2股合成1股"}],
    ["2026-12-30","20","20","20","20","700"],
    ["2026-12-31","2","2","2","2","100",{hgcgContent:"每1股拆分成10股"}]
  ];
  substitute(t,url=>{
    calls.push(url);
    const fields=qt(symbol);
    fields[2]="XYZQ.N";
    const code=url.split("param=")[1].split(",")[0];
    return Response.json({code:0,data:{[code]:{
      day:code==="usXYZQ.N"?prices:prices.slice(-1),qt:{[code]:fields}
    }}});
  });
  const h=await Market.history(symbol);
  assert.ok(calls.at(-1).includes("usXYZQ.N,day"));
  assert.equal(h.currency,"USD");
  assert.deepEqual(h.bars.map(b=>b.close),[20,20,20,20]);
  assert.match(h.adjustment,/拆|合/);
});

test("unavailable holdings do not suppress valid quotes, including share class suffixes",async t=>{
  Market.register({symbol:"BRK.B",name:"伯克希尔B",exchange:"NYSE"});
  Market.register({symbol:"XYZT",name:"Suspended",exchange:"US"});
  Market.register({symbol:"920007",name:"酉立智能",exchange:"BJ"});
  substitute(t,url=>{
    const ids=url.split("q=")[1].split(",");
    const rows=ids.filter(id=>id!=="usXYZT").map(id=>{
      const fields=qt(id.slice(2));
      if(id==="usBRK.B")fields[2]="BRK.B.N";
      return 'v_'+id+'="'+fields.join("~")+'";';
    });
    return new Response(rows.join("\n"));
  });
  const result=await Market.quotes(["XYZT","BRK.B","920007","BRK.B"]);
  assert.equal(Object.keys(result).length,18);
  assert.equal(result["920007"].currency,"CNY");
  assert.equal(result["BRK.B"].currency,"USD");
  assert.equal(result.XYZT,undefined);
});

test("preferred series, common classes, Arca and BATS retain their directory keys",async t=>{
  const entries=[
    ["BAC.PB","NYSE","BAC-B","N"],["JPM.PD","NYSE","JPM-D","N"],
    ["BRK.B","NYSE","BRK.B","N"],["SPY","NYSE ARCA","SPY","AM"],
    ["CBOE","BATS","CBOE","AM"],["ETI.P","NYSE","ETI-","N"],
    ["CFR.PB","TXSE","CFR-B","AM"],["SUNC","NYSE Texas","SUNC","AM"]
  ];
  const responses = new Map();
  for (const [symbol,exchange,base,venue] of entries) {
    Market.register({symbol,name:symbol,exchange});
    const fields=qt(symbol);
    fields[2]=base+"."+venue;
    responses.set("us"+base,fields);
  }
  substitute(t,url=>{
    if (url.includes("q=usBAC-B,")) {
      return new Response([...responses].map(([key,fields])=>
        'v_'+key+'="'+fields.join("~")+'";').join("\n"));
    }
    if (url.includes("q="))return new Response(quotes(url.includes("q=us")));
    const code=url.split("param=")[1].split(",")[0];
    const fields=responses.get(code.slice(0,code.lastIndexOf(".")));
    assert.equal(code,"us"+fields[2]);
    return Response.json({code:0,data:{[code]:{
      day:sample().data.sh600519.qfqday.slice(-3),qt:{[code]:fields}
    }}});
  });
  const prices=await Market.quotes(entries.map(([symbol])=>symbol));
  for(const [symbol] of entries) {
    assert.equal(prices[symbol].symbol,symbol);
    const history=await Market.history(symbol);
    assert.equal(history.bars[0].symbol,symbol);
    assert.equal(history.quote.symbol,symbol);
  }
  assert.equal(prices["BAC-B"],undefined);
});
