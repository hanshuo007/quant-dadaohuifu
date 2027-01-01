"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const {runTest}=require('../engine.js');
const settings=require('../settings.json');
const bar=(day,close)=>({bar:{symbol:'600036',open:close-.1,high:close+.5,low:close-.5,close,volume:300000,
 opened_at:'2026-12-'+day+'T09:30:00+08:00',closed_at:'2026-12-'+day+'T15:00:00+08:00'}});
const sample={symbol:'600036',samples:[bar(21,38),bar(22,39),bar(23,40),bar(24,42),bar(25,41)],signals:[
 {symbol:'600036',published_at:'2026-12-22T10:00:00+08:00',available_at:'2026-12-24T08:00:00+08:00',
 analysis:{sentiment_score:-.9,confidence:1,catalyst_type:'业绩'}}
]};
const config=structuredClone(settings);
Object.assign(config.strategy,{fast:2,slow:3,sentiment_weight:1});
test("real symbol flows into results and orders fill next bar",()=>{
 const r=runTest(sample,config,'ma','2026-12-21','2026-12-25');
 assert.equal(r.symbol,sample.symbol);assert.equal(r.samples[2].fill,null);
 assert.equal(r.samples[3].fill.decided_at,r.samples[2].bar.closed_at);
 assert.equal(r.samples[3].fill.symbol,sample.symbol);
});
test("scores must be known before each close, even if the story is older",()=>{
 const r=runTest(sample,config,'hybrid','2026-12-21','2026-12-25');
 assert.equal(r.samples[2].signal.target_weight,1);
 assert.equal(r.samples[3].signal.target_weight,-.9);
 assert.equal(r.samples[4].fill.side,'SELL');
 const early=runTest(sample,config,'hybrid','2026-12-21','2026-12-23');
 assert.equal(early.signals.length,0);
});
test("do not treat old headlines as breaking news when a model first scores them",()=>{
 const old=structuredClone(sample);old.signals[0].published_at='2026-09-01T00:00:00Z';
 assert.equal(runTest(old,config,'hybrid','2026-12-21','2026-12-25').signals.length,0);
});

function replay(source=sample, cfg=config, strategy="hybrid") {
  return runTest(source,cfg,strategy,"2026-12-21","2026-12-25");
}
function near(actual, expected, tolerance=1e-9) {
  assert.ok(Math.abs(actual-expected)<=tolerance, actual+" differs from "+expected);
}

test("open execution ignores that day's closing price and the final decision stays pending",()=>{
  const baseline=replay();
  const changed=structuredClone(sample);
  Object.assign(changed.samples[3].bar,{close:87, high:89, volume:6000000});
  const altered=replay(changed);
  assert.deepEqual(altered.samples.slice(0,3),baseline.samples.slice(0,3));
  assert.deepEqual(altered.samples[3].fill,baseline.samples[3].fill);
  const truncated=runTest(sample,config,"hybrid","2026-12-21","2026-12-24");
  assert.equal(truncated.metrics.fills,1);
  assert.equal(truncated.samples.at(-1).risk.order.side,"SELL");
  assert.ok(truncated.samples.at(-1).account.shares>0);
  for(const [index,point] of baseline.samples.entries()){
    if(!point.fill) continue;
    assert.equal(point.fill.filled_at,point.bar.opened_at);
    assert.equal(point.fill.decided_at,baseline.samples[index-1].bar.closed_at);
    assert.ok(Date.parse(point.fill.decided_at)<Date.parse(point.fill.filled_at));
  }
});

test("first-observed news is eligible exactly at close and expires 72h after publication",()=>{
  assert.equal(config.news_hours,72);
  const source=structuredClone(sample);
  const article=source.signals[0];
  article.published_at="2026-12-22T07:00:00Z";
  article.available_at="2026-12-24T07:00:00Z";
  const exact=replay(source);
  assert.deepEqual(exact.samples.map(s=>s.sentiment),[0,0,0,-0.9,-0.9]);
  assert.equal(exact.signals.length,1);
  article.available_at="2026-12-24T07:00:00.000001Z";
  assert.equal(replay(source).samples[3].sentiment,0);
  article.available_at="2026-12-24T07:00:00.001Z";
  const late=replay(source);
  assert.deepEqual(late.samples.map(s=>s.sentiment),[0,0,0,0,-0.9]);
  article.published_at="2026-12-22T06:59:59.999Z";
  const expired=replay(source);
  assert.equal(expired.signals.length,0);
  assert.deepEqual(expired.samples,replay({...sample,signals:[]}).samples);
});

test("only eligible stories for the same stock contribute to hybrid sentiment",()=>{
  const source=structuredClone(sample), original=source.signals[0];
  const other={...original,analysis:{sentiment_score:0.6,confidence:0.5,catalyst_type:"宏观"}};
  source.signals.push(other,{...other,symbol:"AAPL"},
    {...other,available_at:"2026-12-31T07:00:00Z"},
    {...other,published_at:"2026-12-31T07:00:00Z"});
  const result=replay(source);
  assert.equal(result.signals.length,2);
  const point=result.samples[3];
  near(point.sentiment,(-0.9+0.6*0.5)/1.5);
  near(point.signal.metadata.ai_mix,0.75);
  near(point.signal.target_weight,0.25+0.75*point.sentiment);
  assert.equal(point.signal.metadata.catalyst_type,"业绩");
  assert.equal(replay(source,config,"ma").samples[3].signal.target_weight,1);
});

test("gap sizing, adverse slippage and both commissions reconcile exactly to flat cash",()=>{
  const cfg=structuredClone(config);
  cfg.costs={commission_bps:10,slippage_bps:20};
  const {samples,metrics}=replay(sample,cfg);
  const entry=samples[3], exit=samples[4], buy=entry.fill, sell=exit.fill;
  assert.equal(metrics.fills,2);
  assert.equal(buy.side,"BUY");
  assert.equal(sell.side,"SELL");
  assert.ok(buy.quantity<samples[2].risk.order.quantity);
  assert.equal(sell.quantity,buy.quantity);
  const q=buy.quantity, buyPx=entry.bar.open*1.002, sellPx=exit.bar.open*0.998;
  near(buy.price,buyPx);
  near(sell.price,sellPx);
  near(buy.fee,q*buyPx*0.001);
  near(sell.fee,q*sellPx*0.001);
  near(entry.account.basis,buyPx*1.001);
  near(metrics.fees,(buyPx+sellPx)*q*0.001);
  near(metrics.slippage,(entry.bar.open+exit.bar.open)*q*0.002);
  const pnl=(sellPx-buyPx)*q-metrics.fees;
  near(sell.realized,pnl);
  assert.equal(exit.account.shares,0);
  assert.equal(exit.account.basis,0);
  near(exit.account.cash,cfg.initial_cash+pnl);
  near(metrics.total_return,pnl/cfg.initial_cash);
});

for(const direction of [-1,1]){
  test("anti-windup reaches saturation then unwinds immediately, direction "+direction,()=>{
    const cfg=structuredClone(config);
    Object.assign(cfg.strategy,{kp:0,ki:100,kd:0,smoothing:0.5,
      reference_vol:0.5,integral_limit:0.02});
    const series=[100,100+direction*3,100+direction*6,100+direction*9,100-direction*10];
    const source={...sample,samples:series.map((price,i)=>bar(i+21,price))};
    const {samples}=replay(source,cfg,"pid");
    for(const [i,row] of samples.entries()){
      const m=row.signal.metadata;
      assert.ok(Math.abs(m.integral)<=cfg.strategy.integral_limit);
      near(m.control_output,m.p_term+m.i_term+m.d_term);
      near(m.i_term,m.integral*m.ki);
      assert.ok(Math.abs(row.signal.target_weight)<=1);
      const previous=i?samples[i-1].signal.target_weight:0;
      near(row.signal.target_weight,0.5*previous+0.5*m.bounded_output);
    }
    for(const row of samples.slice(1,4)){
      near(row.signal.metadata.i_term,direction);
    }
    near(samples.at(-1).signal.metadata.i_term,-direction);
    assert.ok(samples.at(-1).signal.target_weight*direction<0);
  });
}

test("PID freezes the integral during proportional saturation and attenuates all gains",()=>{
  const cfg=structuredClone(config);
  cfg.strategy.kp=1000;
  const path=prices=>replay({...sample,samples:prices.map((v,i)=>bar(i+21,v))},cfg,"pid").samples;
  const quiet=path([100,100.1,100,100.1,100]).at(-1).signal.metadata;
  const volatile=path([100,112,88,112,88]);
  const noisy=volatile.at(-1).signal.metadata;
  assert.ok(noisy.realized_vol>quiet.realized_vol);
  for(const key of ["kp","ki","kd"])assert.ok(noisy[key]>0&&noisy[key]<quiet[key]);
  for(const row of volatile.slice(1)){
    assert.ok(Math.abs(row.signal.metadata.p_term)>1);
    assert.equal(row.signal.metadata.integral,0);
  }
});
