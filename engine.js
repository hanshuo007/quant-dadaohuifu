/* Deterministic, whole-share paper replay. No orders leave the browser. */
"use strict";
const total = values => values.reduce((a,b)=>a+b,0);
const mean = values => total(values)/values.length;
function stdev(values) {
  if (values.length < 2) return 0;
  const avg = mean(values);
  return Math.sqrt(total(values.map(v=>(v-avg)**2))/(values.length-1));
}
const clip = (x,a=-1,b=1) => Math.max(a,Math.min(x,b));
const day = iso => iso.slice(0,10);
// Date.parse truncates microseconds. Never backdate a score across the closing instant.
function firstMillisecond(iso){
  const fraction=/\.(\d{3})(\d+)/.exec(iso);
  return Date.parse(iso)+(fraction&&/[1-9]/.test(fraction[2])?1:0);
}
function volatility(prices,window) {
  const p=prices.slice(-window-1);
  return stdev(p.slice(1).map((v,i)=>v/p[i]-1));
}
function strategy(name,prices,ai,c,s) {
  const price=prices.at(-1);
  if (name!=="pid") {
    if (prices.length<c.slow) return {target_weight:0,confidence:0,metadata:{warmup:true}};
    const fast=mean(prices.slice(-c.fast)),slow=mean(prices.slice(-c.slow));
    const spread=Math.abs(fast-slow)<1e-12*Math.max(fast,slow)?0:fast/slow-1;
    const trend=Math.sign(spread);
    const mix=name==="hybrid"?c.sentiment_weight*ai.confidence:0;
    const metadata={fast_ma:fast,slow_ma:slow,spread};
    if(name==="hybrid"&&ai.confidence)Object.assign(metadata,{quant_weight:trend,ai_mix:mix,
      sentiment_score:ai.score,catalyst_type:ai.catalyst});
    return {target_weight:clip((1-mix)*trend+mix*ai.score),
      confidence:clip((1-mix)*Math.min(1,Math.abs(spread)*30)+mix*ai.confidence,0,1),metadata};
  }
  const vol=volatility(prices,c.vol_window),scale=clip(2/(1+vol/c.reference_vol),0.2,1.5);
  const kp=c.kp*scale,ki=c.ki*scale*scale,kd=c.kd*scale;
  const path=prices.slice(-c.slow-1), travel=total(path.slice(1).map((v,i)=>Math.abs(v-path[i])));
  const efficiency=travel?Math.abs(price-path[0])/travel:0;
  const alpha=2/(1+c.slow)+(2/(1+c.fast)-2/(1+c.slow))*efficiency;
  s.eq??=price;
  s.eq+=alpha*(price-s.eq);
  const error=price/s.eq-1,derivative=error-(s.error??error),p=kp*error,d=kd*derivative;
  let integral=clip(s.integral+error,-c.integral_limit,c.integral_limit);
  if(!ki)integral=0;
  else if(integral>s.integral)integral=Math.min(integral,Math.max(s.integral,(1-p-d)/ki));
  else if(integral<s.integral)integral=Math.max(integral,Math.min(s.integral,(-1-p-d)/ki));
  const i=ki*integral,u=p+i+d;
  s.target+=c.smoothing*(clip(u)-s.target);
  s.error=error;s.integral=integral;
  return {target_weight:clip(s.target),confidence:Math.min(1,Math.abs(u)),
    metadata:{kp,ki,kd,realized_vol:vol,gain_scale:scale,alpha,equilibrium:s.eq,error,derivative,integral,
              p_term:p,i_term:i,d_term:d,control_output:u,bounded_output:clip(u)}};
}
function atOpen(order,bar,account,cfg) {
  const buy=order.side==="BUY", sign=buy?1:-1, mid=bar.open;
  const price=mid*(1+sign*cfg.costs.slippage_bps/10000),unitFee=price*cfg.costs.commission_bps/10000;
  const cap=cfg.risk.max_weight;
  const capacity=cap*(account.cash+account.shares*mid)-account.shares*mid;
  const quantity=buy?Math.max(0,Math.min(order.quantity,Math.floor(capacity/(mid+cap*(price-mid+unitFee))),
      Math.floor(account.cash/(price+unitFee)))):Math.min(order.quantity,account.shares);
  if (!quantity) return null;
  const fee=quantity*unitFee,realized=buy?0:quantity*(price-account.basis)-fee;
  if (buy) account.basis=(account.basis*account.shares+price*quantity+fee)/(account.shares+quantity);
  account.shares+=sign*quantity;
  if(!account.shares)account.basis=0;
  account.cash=Math.max(0,account.cash-sign*quantity*price-fee);
  return {...order,filled_at:bar.opened_at,price,quantity,fee,slippage:quantity*Math.abs(price-mid),realized};
}
function runTest(source,cfg,name,start,end) {
  const account={cash:cfg.initial_cash,basis:0,shares:0},controller={integral:0,target:0};
  const prices=[],samples=[],used=new Set(),risk=cfg.risk;
  let order=null,peak=cfg.initial_cash,halted=false;
  for(const {bar} of source.samples) {
    if (day(bar.closed_at)<start || day(bar.closed_at)>end)continue;
    const fill=order?atOpen(order,bar,account,cfg):null;
    const t=Date.parse(bar.closed_at);
    const news=source.signals.filter(n=>{
      const age=t-Date.parse(n.published_at);
      return n.symbol===bar.symbol && firstMillisecond(n.available_at)<=t &&
        age>=0 && age<=cfg.news_hours*3600000;
    });
    news.forEach(n=>used.add(n));
    const confidence=total(news.map(n=>n.analysis.confidence));
    const strongest=news.reduce((best,n)=>!best||n.analysis.confidence>best.analysis.confidence?n:best,null);
    const ai={score:confidence?clip(total(news.map(n=>n.analysis.confidence*n.analysis.sentiment_score))/confidence):0,
      catalyst:strongest?.analysis.catalyst_type,
      confidence:news.length?confidence/news.length:0};
    prices.push(bar.close);
    const signal=strategy(name,prices,ai,cfg.strategy,controller);
    const equity=account.cash+account.shares*bar.close,exposure=account.shares*bar.close/equity;
    peak=Math.max(peak,equity);
    const drawdown=1-equity/peak,annual_vol=volatility(prices,risk.volatility_window)*Math.sqrt(cfg.periods_per_year);
    const cap=annual_vol?Math.min(risk.max_weight,risk.annual_vol_target/annual_vol):risk.max_weight;
    const alerts=[];
    let target=clip(signal.target_weight,0,cap),reason="rebalance";
    if (signal.target_weight>cap)alerts.push(cap<risk.max_weight?"volatility":"position_cap");
    halted ||= drawdown>=risk.max_drawdown-1e-12;
    if (halted)reason="max_drawdown";
    else if(account.shares && bar.close<=account.basis*(1-risk.stop_loss))reason="stop_loss";
    else if(account.shares && bar.close>=account.basis*(1+risk.take_profit))reason="take_profit";
    if(reason!=="rebalance"){target=0;alerts.push(reason);}
    const delta=Math.floor(equity*target/bar.close)-account.shares;
    order=delta&&(target===0||exposure>cap||Math.abs(target-exposure)>=risk.rebalance_band)?
      {symbol:bar.symbol,side:delta>0?"BUY":"SELL",quantity:Math.abs(delta),decided_at:bar.closed_at,reason}:null;
    samples.push({bar,account:{...account},equity,exposure,fill,sentiment:ai.score,
      signal:{...signal,symbol:bar.symbol},risk:{target,drawdown,annual_vol,halted,alerts,order}});
  }
  if(!samples.length)throw Error("所选日期内没有交易日，请重新选择。");
  return {kind:"backtest",symbol:source.symbol,strategy:name,samples,settings:cfg,signals:[...used],
    data_source:source.provider, adjustment:source.adjustment, metrics:metrics(samples,cfg)};
}
if(typeof module!=="undefined" && module.exports)module.exports={runTest};
function metrics(data,cfg) {
  const ending=data.at(-1).equity, fills=data.map(s=>s.fill).filter(Boolean);
  const returns=data.map((s,i)=>s.equity/(i?data[i-1].equity:cfg.initial_cash)-1);
  const sigma=stdev(returns),factor=Math.sqrt(cfg.periods_per_year);
  return {total_return:ending/cfg.initial_cash-1,annualized_vol:sigma*factor,
    sharpe:sigma>1e-12?mean(returns)/sigma*factor:null,max_drawdown:Math.max(...data.map(s=>s.risk.drawdown)),
    fees:total(fills.map(f=>f.fee)),slippage:total(fills.map(f=>f.slippage)),fills:fills.length,
    turnover:total(fills.map(f=>f.price*f.quantity))/mean(data.map(s=>s.equity))};
}
