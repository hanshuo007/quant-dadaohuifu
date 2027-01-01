"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const Search=require("../search.js"),Market=require("../market.js");
const {tokens}=require("../finbert.js");
const {tracked,account,save,order}=require("../paper.js");
const Analysis=require("../analysis.js");
const stocks=require("../catalog.json").stocks;
const d=Search.directory(stocks);

test("each listed symbol is selectable, not added to the static quote strip",()=>{
  assert.equal(d.byId.size,stocks.length);
  assert.ok(stocks.length>10000);
  for(const s of stocks){
    const rec=d.byId.get(s.symbol);
    assert.equal(Market.register({...rec,name:Search.pretty(rec)}),s.symbol);
    assert.equal(Market.isUS(s.symbol),rec.country==="US");
  }
  assert.equal(Object.keys(Market.watchlist).length,16);
});

test("Chinese and English full names, class codes, prefixes and leading zeroes",()=>{
  for(const [query,code] of Object.entries({
    "浦发银行":"600000","sh600000":"600000","中芯国际":"688981","平安银行":"000001",
    "000001.SZ":"000001","阿里巴巴":"BABA","Taiwan Semiconductor":"TSM",
    "brk-b":"BRK.B","BRK.B":"BRK.B","KO":"KO","可口可乐":"KO","ＩＮＴＣ":"INTC",
    "apple":"AAPL","BJ920000":"920000","甲骨文":"ORCL","F":"F"
  })){
    assert.equal(d.search(query)[0]?.symbol,code,query);
  }
  assert.equal(Search.pretty(d.byId.get("BABA")),"阿里巴巴");
  assert.deepEqual(d.search(""),[]);
  assert.deepEqual(d.search("zzxxnope-void"),[]);
  assert.deepEqual(d.search("<script>"),[]);
});

test("device sentiment preserves score availability and rejects future and invalid scores",()=>{
  const row={symbol:"KO",published_at:"2025-05-01T00:00:00Z",title:"公司的业绩新闻",publisher:"公司新闻",link:"https://finance.eastmoney.com/a/1.html"};
  const s=Analysis.score(row,[.2,.7,.1],"2025-05-02T00:00:00Z");
  assert.equal(s.analysis.sentiment_score,.6);
  assert.throws(()=>Analysis.score(row,[.4,.7,.1],s.available_at));
  assert.throws(()=>Analysis.score(row,[.2,.7,.1],"2025-04-01T12:00:00Z"));
  assert.throws(()=>Analysis.score(row,[.2,.7,.1],"2099-04-01T12:00:00Z"));
  assert.deepEqual(Analysis.merge([{...s,symbol:"KOF"},{...s,available_at:"2025-05-03T12:00:00Z"},s],"KO"),[s]);
});

test("browser tokenizer handles Chinese, punctuation, mixed-case WordPiece and truncation",()=>{
  const map=new Map([["中",704],["国",1744],["，",16],["A",1],["##bc",2]]);
  assert.deepEqual([...tokens("中国，Abc abc",map)],[101,704,1744,16,1,2,100,102]);
  assert.equal(tokens("中".repeat(600),map).length,512);
});

test("paper refresh follows off-list holdings and open orders by currency after restart",()=>{
  const values=new Map(),storage={getItem:key=>values.get(key)??null,setItem:(k,v)=>values.set(k,v)};
  const ledger=account("USD"),now=Date.now();
  for(const symbol of ["TSM","BRK.B"]){
    const q={symbol,currency:"USD",price:200,asof:new Date(now-1).toISOString()};
    order(ledger,{symbol,quantity:1,side:"BUY",limit:symbol==="TSM"?null:100},{[symbol]:q},now);
  }
  save(storage,{ledger,raw:null});
  assert.deepEqual(tracked(storage,"USD"),["TSM","BRK.B"]);
  assert.deepEqual(tracked(storage,"CNY"),[]);
});
