"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const Pattern = require("../pattern.js");

// Deterministic unit-test data only. All production inputs come from actual completed bars.
function history(length) {
  const result=[];
  for(let d=Date.UTC(2021,0,4,21);result.length<length;d+=86400000) {
    if([0,6].includes(new Date(d).getUTCDay()))continue;
    const i=result.length;
    result.push({symbol:"SAMPLE",closed_at:new Date(d).toISOString(),volume:1000,
      close:100+i/40+Math.sin(i/8)+3*Math.cos(i/15)});
  }
  return result;
}
function approx(value,expect){
  assert.ok(Math.abs(value-expect)<1e-12, value+" != "+expect);
}
const date=b=>b.closed_at.slice(0,10);

test("twenty-session sample volatility and returns come only from prior session closes",()=>{
  const bars=history(520);
  const original=JSON.stringify(bars);
  const report=Pattern.analyze(bars);
  assert.equal(report.asof,date(bars.at(-1)));
  approx(report.return5,bars.at(-1).close/bars.at(-6).close-1);
  approx(report.return20,bars.at(-1).close/bars.at(-21).close-1);
  const last=bars.slice(-21);
  const ret=last.slice(1).map((b,i)=>b.close/last[i].close-1);
  const avg=ret.reduce((x,y)=>x+y,0)/20;
  approx(report.vol20,Math.sqrt(ret.reduce((s,x)=>s+(x-avg)**2,0)/19*252));
  assert.equal(JSON.stringify(bars),original);
});

test("each outcome uses exactly five subsequent sessions, independent of the query and every other case",()=>{
  for(const n of [99,100,127,170,220,520]){
    const bars=history(n);
    const {matches,count,median,positive}=Pattern.analyze(bars);
    assert.equal(matches.length,count);
    assert.ok(count>=3&&count<=10);
    if(n===520)assert.equal(count,10);
    const endpoints=matches.map(m=>bars.findIndex(b=>date(b)===m.date));
    for(const [j,i] of endpoints.entries()){
      assert.ok(i>=20&&i+5<n-21);
      for(const other of endpoints.slice(j+1))assert.ok(Math.abs(i-other)>=26);
      approx(matches[j].change,bars[i+5].close/bars[i].close-1);
    }
    const outcomes=matches.map(m=>m.change).sort((a,b)=>a-b);
    approx(median,(outcomes[Math.floor((count-1)/2)]+outcomes[Math.floor(count/2)])/2);
    approx(positive,outcomes.filter(x=>x>0).length/count);
  }
});

test("an exact historical regime stays nearest regardless of the subsequent outcome",()=>{
  const bars=history(420),end=156;
  for(let j=0;j<21;j++)bars[end-j].close=bars.at(-1-j).close;
  for(const multiplier of [.7,1.5]){
    bars[end+5].close=bars[end].close*multiplier;
    const first=Pattern.analyze(bars).matches[0];
    assert.equal(first.date,date(bars[end]));
    approx(first.change,multiplier-1);
  }
});

test("flat features yield stable ties, zero return is not a gain",()=>{
  const bars=history(520).map(b=>({...b,close:10}));
  const analysis=Pattern.analyze(bars);
  assert.deepEqual(analysis,Pattern.analyze(bars));
  assert.equal(analysis.vol20,0);
  assert.equal(analysis.positive,0);
  assert.equal(analysis.median,0);
  assert.equal(analysis.matches[0].date,date(bars.at(-27)));
});

test("unfinished and future observations cannot influence current features, selection or outcomes",t=>{
  const bars=history(360);
  t.mock.method(Date,"now",()=>Date.parse(bars[300].closed_at)-1);
  const known=Pattern.analyze(bars.slice(0,300));
  assert.ok(known);
  for(const b of bars.slice(300))b.close=5000;
  assert.deepEqual(Pattern.analyze(bars),known);
});

test("insufficient or invalid history fails closed",()=>{
  for(const bad of [null,[],history(98)])assert.equal(Pattern.analyze(bad),null);
  for(const patch of [{close:NaN},{close:0},{close:-1},{symbol:"OTHER"},{volume:0},
    {closed_at:"2021-02-30T15:00:00Z"},{closed_at:"2021-12-21T16:00:00"},{closed_at:history(1)[0].closed_at}]){
    const bars=history(380);
    bars[80]={...bars[80],...patch};
    assert.equal(Pattern.analyze(bars),null);
  }
});
