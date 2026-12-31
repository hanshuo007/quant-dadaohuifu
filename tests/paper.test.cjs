"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {account, advance, inspectQuote, order, holdings, cancel, pause, read, save, suggestion} = require("../paper.js");

const now = Date.parse("2026-12-31T20:00:00Z"), day = 86400000;
const prices = (price=100,time=now-1000,currency="USD",symbol="XYZ") => ({
  [symbol]:{symbol,name:"Example",price,currency,asof:new Date(time).toISOString()}
});
const buy=(quantity=20,limit=null,symbol="XYZ")=>({symbol,side:"BUY",quantity,limit});
const sell=(quantity=20,limit=null)=>({...buy(quantity,limit),side:"SELL"});
const mockStorage=()=>{
  const data = new Map();
  return {getItem:key=>data.get(key)??null,setItem:(key,val)=>data.set(key,val)};
};

test("market orders use published prices, rounded fees and proportional cost basis",()=>{
  const a=account("USD");
  order(a,buy(100),prices(),now);
  assert.equal(a.fills[0].price,100);
  assert.equal(a.fills[0].fee,3);
  assert.equal(holdings(a).cash,89997);
  order(a,sell(20),prices(110,now),now+1000);
  const book=holdings(a);
  assert.equal(book.realized,198.74);
  assert.equal(book.cash,92196.34);
  assert.equal(book.positions.XYZ.cost,8002.4);
  assert.equal(book.positions.XYZ.quantity,80);
  assert.equal(book.equity,100996.34);
  assert.ok(Math.abs(book.equity-100000-book.realized-book.unrealized)<1e-8);
  order(a,sell(80),prices(110,now),now+2000);
  assert.equal(holdings(a).positions.XYZ,undefined);
  assert.equal(holdings(a).realized,993.7);
});

test("limit matches only a new eligible published snapshot and reload is idempotent",()=>{
  const a=account("USD");
  order(a,buy(20,95),prices(),now);
  assert.equal(holdings(a).reserved,1900.57);
  advance(a,prices(90,now-10),now+1);
  advance(a,prices(89,now+100),now+2);
  advance(a,prices(87,now+1),now+10*day);
  assert.equal(a.fills.length,0);
  advance(a,prices(90,now+10*day),now+10*day+1);
  const b=JSON.parse(JSON.stringify(a));
  advance(b,prices(90,now+10*day),now+10*day+2);
  assert.equal(b.fills.length,1);
  assert.equal(b.fills[0].price,90);
  assert.equal(holdings(b).reserved,0);
  assert.throws(()=>cancel(b,1,now+11*day));
});

test("pause prevents submissions and blocks retroactive matching on resume, cancellation remains available",()=>{
  const a=account("USD");
  order(a,buy(5,97),prices(),now);
  order(a,buy(3,98),prices(),now+1);
  pause(a,true,now+10);
  assert.throws(()=>order(a,buy(2),prices(),now+11));
  advance(a,prices(95,now+20),now+30);
  cancel(a,2,now+31);
  pause(a,false,now+40);
  advance(a,prices(95,now+20),now+50);
  assert.equal(a.fills.length,0);
  advance(a,prices(94,now+51),now+52);
  assert.equal(a.fills.length,1);
  assert.equal(holdings(a).positions.XYZ.quantity,5);
  assert.equal(a.orders[1].status,"cancelled");
});

test("reserved shares, cash, cap, bad inputs, and unavailable quotes",()=>{
  const a=account("USD");
  for(const n of [0,-1,1.5,NaN,Infinity,1e10])assert.throws(()=>order(a,buy(n),prices(),now));
  for(const l of [0,-1,NaN,Infinity])assert.throws(()=>order(a,buy(1,l),prices(),now));
  for(const q of [{},prices(0),prices(-10),prices(100,now+1),prices(100,now-8*day),
    prices(100,now,"CNY"),prices(100,now,"USD","ZZZ")]){
    assert.throws(()=>order(a,buy(1),q,now));
  }
  assert.throws(()=>order(a,sell(1),prices(),now));
  assert.throws(()=>order(a,buy(800),prices(),now));
  order(a,buy(600),prices(),now);
  order(a,sell(450,120),prices(),now+1);
  assert.throws(()=>order(a,sell(151),prices(),now+2));
  assert.throws(()=>order(a,buy(300,95),prices(),now+2));
  assert.throws(()=>order(a,buy(450,null,"BBB"),prices(100,now,"USD","BBB"),now+3));
  assert.equal(a.orders.length,2);
  cancel(a,2,now+5);
  order(a,sell(600),prices(),now+6);
});

test("marketable limit order, mark regression and stale valuations",()=>{
  const a=account("USD");
  order(a,buy(10,110),prices(),now);
  assert.equal(a.fills[0].price,100);
  assert.throws(()=>order(a,buy(10),prices(80,now-2000),now+1));
  assert.equal(holdings(a).equity,99999.7);
  assert.equal(inspectQuote(a,prices(), "XYZ",now+9*day).ok,false);
  assert.throws(()=>order(a,buy(1),prices(),now+9*day));
});

test("storage survives reload, isolates currencies, rejects corruption and stale writes",()=>{
  const storage=mockStorage();
  const s=read(storage,"USD"), stale=read(storage,"USD");
  order(s.ledger,buy(4),prices(),now);
  save(storage,s);
  assert.deepEqual(read(storage,"USD").ledger,s.ledger);
  assert.equal(read(storage,"CNY").ledger.fills.length,0);
  assert.throws(()=>save(storage,stale));
  assert.throws(()=>read({getItem:()=>'{"currency":"USD"}'},"USD"));
  assert.throws(()=>read({getItem:()=>'not-json'},"CNY"));
});

test("strategy proposals size only from a matching signal and never submit",()=>{
  const a=account("USD"),q=prices().XYZ;
  const signal={asof:q.asof,target:.4,strategy:"pid"};
  assert.equal(suggestion(a,q,signal,now).quantity,400);
  assert.equal(suggestion(a,q,{...signal,target:1},now).quantity,799);
  for(const asof of [new Date(now+1).toISOString(),new Date(now-1).toISOString(),new Date(now-8*day).toISOString(),"unknown"]){
    assert.equal(suggestion(a,q,{...signal,asof},now),null);
  }
  assert.equal(a.orders.length,0);
  order(a,buy(4),prices(),now);
  assert.equal(suggestion(a,q,{...signal,target:0},now).side,"SELL");
});

test("A-share close signal is eligible for a later snapshot or the next trading session",()=>{
  const a=account("CNY");
  const signal={asof:"2026-12-25T15:00:00+08:00",target:.25,strategy:"pid"};
  const asof="2026-12-25T16:14:59+08:00";
  const q={symbol:"sh600000",name:"A股",price:10,asof,currency:"CNY"};
  assert.equal(suggestion(a,q,signal,Date.parse(asof)).quantity,2500);
  const later="2026-12-28T10:30:00+08:00";
  assert.equal(suggestion(a,{...q,asof:later},signal,Date.parse(later)).quantity,2500);
  const early="2026-12-25T14:59:59+08:00";
  assert.equal(suggestion(a,{...q,asof:early},signal,Date.parse(asof)),null);
  const expired="2027-01-01T15:00:01+08:00";
  assert.equal(suggestion(a,{...q,asof:expired},signal,Date.parse(expired)),null);
  assert.equal(a.orders.length,0);
});
