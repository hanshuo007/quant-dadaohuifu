"use strict";
const $=id=>document.getElementById(id);
const pages={overview:"策略总览",paper:"模拟交易",lab:"回测实验室",control:"控制遥测",news:"AI 分析"};
const strategyLabels={pid:"自适应 PID",ma:"双均线",hybrid:"AI 混合策略"};
const reasons={rebalance:"调仓",stop_loss:"止损",take_profit:"止盈",max_drawdown:"回撤熔断",volatility:"波动率限制",position_cap:"仓位上限"};
const currency=()=>Market.isUS(current)?"USD":"CNY";
const money=x=>x.toLocaleString("zh-CN",{style:"currency",currency:currency()});
const percent=(x,n=2)=>(100*x).toFixed(n)+"%";
const change=x=>(x>0?"+":"")+percent(x);
const colors=["#c1f874","#39e3b0","#ffbd60","#ff6686","#bb99ff","#61afff"];
let source,report,page,offset=0,windowCount=0,playing=null;
const node=(tag,text,css)=>{
  const element=document.createElement(tag);
  if(text!=null)element.textContent=text;
  if(css)element.className=css;
  return element;
};
const row=(a,b,cls="row")=>{
  const r=node("div",null,cls);r.append(a,b);return r;
};
const pair=(name,value)=>row(node("span",name),node("div",value),"pair");

function card(title,val,sub,data,color=0,css=""){
  const el=node("article",null,"panel stat");
  el.style.setProperty("--metric",colors[color]);
  el.append(node("div",title,"eyebrow"),node("strong",val,css),node("small",sub));
  const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 100 34");svg.setAttribute("aria-hidden","true");
  const values=data.filter((v,i)=>!(i%Math.ceil(data.length/38))||i===data.length-1);
  const min=Math.min(...values),span=Math.max(...values)-min||1;
  const path=values.map((v,i)=>(i?"L":"M")+i*98/Math.max(1,values.length-1)+","+(31-28*(v-min)/span)).join("");
  for(const fill of [true,false]){
    const p=document.createElementNS(ns,"path");
    p.setAttribute("d",path+(fill?"L98,34 L0,34Z":""));p.setAttribute("stroke-width","1.8");
    p.setAttribute("fill",fill?colors[color]+"20":"none");p.setAttribute("stroke",fill?"none":colors[color]);
    p.setAttribute("stroke-linejoin","round");svg.append(p);
  }
  el.append(svg);return el;
}
function bar(value,index=0){
  const wrap=node("div",null,"bar"),inner=node("i");
  inner.style.width=percent(value);inner.style.background=colors[index];wrap.append(inner);return wrap;
}
function trace(name,x,y,color=0,fmt=".2%",dash="solid",axis=1) {
  return {type:"scatter",name,x,y,yaxis:axis===1?"y":"y"+axis,mode:x.length>1?"lines":"markers",
    marker:{color:colors[color]},line:{color:colors[color],width:2,dash},hovertemplate:"%{y:"+fmt+"}<extra></extra>"};
}
function plot(id,traces,axes,options={}){
  const small=$(id).clientWidth<500;
  const base={automargin:true,tickfont:{size:11,color:"#9da7b5"},zerolinecolor:"#3c424b"};
  const layout={
    paper_bgcolor:"rgba(0,0,0,0)",plot_bgcolor:"rgba(0,0,0,0)",margin:{l:8,r:12,t:5,b:15},autosize:true,
    font:{family:"Segoe UI, Microsoft YaHei, sans-serif",color:"#d5dce6"},
    hovermode:"x unified",hoverlabel:{bgcolor:"#20242b",bordercolor:"#414956",font:{size:12,color:"#edf2fa"}},
    legend:{orientation:"h",x:0,y:1.01,yanchor:"bottom",font:{size:small?11:12}},
    xaxis:{...base,type:"date",anchor:axes.length>1?"y"+axes.length:"y",showgrid:false,nticks:small?4:8,hoverformat:"%Y-%m-%d",rangeslider:{visible:false},
      tickformat:traces[0].x.length<35?"%m-%d":"%y-%m"},
    ...options
  };
  axes.forEach((a,i)=>layout[i?"yaxis"+(i+1):"yaxis"]={...base,gridcolor:"#262a30",nticks:5,fixedrange:true,...a});
  Plotly.react(id,traces,layout,{responsive:true,displayModeBar:false,scrollZoom:false,doubleClick:"reset",displaylogo:false});
}
function performanceChart(data,lab=false){
  const dates=data.map(s=>day(s.bar.closed_at)),ys=data.map(s=>s.equity);
  const base=report.settings.initial_cash/report.samples[0].bar.close;
  const bench=data.map(s=>s.bar.close*base);
  const lo=Math.min(...ys,...bench),hi=Math.max(...ys,...bench),pad=(hi-lo)*.1||lo*.01;
  const portfolio=trace("策略权益 / "+currency(),dates,ys,0,",.2f");
  const traces=[{...portfolio,fill:"tozeroy",fillgradient:{type:"vertical",start:lo-pad,stop:hi,
      colorscale:[[0,"rgba(175,248,95,0.01)"],[1,"rgba(175,248,95,0.19)"]]}},
    trace("买入持有",dates,bench,5,",.2f","dot")];
  const equityAxis={tickformat:",.0f",range:[lo-pad,hi+pad],domain:lab?[.35,1]:[0,1]};
  if(!lab){plot("overviewCurve",traces,[equityAxis]);return;}
  traces.push({...trace("回撤",dates,data.map(s=>-s.risk.drawdown),3,".2%","solid",2),fill:"tozeroy",fillcolor:"rgba(255,102,134,.11)"});
  plot("performance",traces,[equityAxis,{domain:[0,.24],range:[-Math.max(.01,report.metrics.max_drawdown*1.09),0],tickformat:".1%",nticks:3}]);
}
function trades(data){
  const fills=data.filter(s=>s.fill).reverse();
  $("count").textContent=fills.length+" 笔";
  const holder=node("div",null,"scroll"),table=node("table"),head=table.createTHead().insertRow(),body=table.createTBody();
  ["成交日","方向","数量","成交价","手续费","已实现盈亏","原因"].forEach(t=>head.append(node("th",t)));
  for(const {fill:f} of fills){
    const tr=body.insertRow(),buy=f.side==="BUY";
    [day(f.filled_at),buy?"买入":"卖出",f.quantity,money(f.price),money(f.fee),buy?"—":money(f.realized),reasons[f.reason]].forEach((v,i)=>
        tr.append(node("td",v,i===1?(buy?"up":"down"):"")));
  }
  holder.append(table);
  $("trades").replaceChildren(fills.length?holder:node("p","当前区间暂无成交。","note"));
  const events=data.flatMap(s=>s.risk.alerts.map(reason=>({s,reason}))).reverse();
  $("eventCount").textContent=events.length+" 条";$("alerts").replaceChildren();
  for(const {s,reason} of events){
    const info=node("div",reasons[reason]),item=node("div",null,"event");
    info.append(node("small","调整后目标 "+percent(s.risk.target,1)));
    item.append(node("i","!"),info,node("span",day(s.bar.closed_at),"quiet"));
    $("alerts").append(item);
  }
  if(!events.length)$("alerts").append(node("p","当前区间未触发风控限制。","note"));
}
function overview(){
  const data=report.samples.slice(0,offset),last=data.at(-1),cfg=report.settings,m=metrics(data,cfg);
  const eq=data.map(s=>s.equity),positive=m.total_return>=0;
  $("headline").replaceChildren(
    card("回测权益",money(last.equity),"初始 "+money(cfg.initial_cash).split(".")[0],eq),
    card("累计收益率",change(m.total_return),"已计入费用和滑点",eq,positive?1:3,positive?"up":"down"),
    card("最大回撤",percent(-m.max_drawdown),"熔断线 "+percent(cfg.risk.max_drawdown,1),data.map(s=>-s.risk.drawdown),3,"down"),
    card("夏普比率",m.sharpe==null?"—":m.sharpe.toFixed(2),"年化波动 "+percent(m.annualized_vol,1),data.map(s=>s.risk.annual_vol),4));
  const order=last.risk.order;
  const text=order?(order.side==="BUY"?"买入 ":"卖出 ")+order.quantity+" 股":last.risk.halted?"熔断中":"保持仓位";
  $("position").replaceChildren(row(node("h2","持仓快照"),node("span",day(last.bar.closed_at),"quiet")),
    node("h3",percent(last.exposure)),node("div",report.symbol+" · 当前仓位","eyebrow"),bar(last.exposure),
    pair("目标仓位",percent(last.risk.target)),node("hr"),pair("持有股数",last.account.shares.toLocaleString("zh-CN")+" 股"),
    pair("收盘价",money(last.bar.close)),pair("持仓市值",money(last.bar.close*last.account.shares)),
    pair("可用现金",money(last.account.cash)),row(node("span","下次开盘模拟"),node("b",text),"pending"));
  $("replayTrack").hidden=offset>=report.samples.length;
  $("replayTrack").firstElementChild.style.width=percent(offset/report.samples.length);
  $("last").hidden=offset===report.samples.length;
  $("replay").disabled=report.samples.length<2;
  $("replay").querySelector("span").textContent=playing?"暂停回放":offset<report.samples.length?"继续回放":"回放交易";
  performanceChart(data.slice(-windowCount));trades(data);
}
function stopReplay(){
  clearInterval(playing);playing=null;
}
$("replay").onclick=()=>{
  if(playing)stopReplay();
  else {
    if(offset>=report.samples.length)offset=1;
    playing=setInterval(()=>{
      offset=Math.min(offset+Math.max(1,Math.ceil(report.samples.length/95)),report.samples.length);
      if(offset===report.samples.length)stopReplay();
      overview();
    },340);
  }
  overview();
};
$("last").onclick=()=>{stopReplay();offset=report.samples.length;overview()};
document.querySelectorAll("[data-n]").forEach(b=>b.onclick=()=>{
  windowCount=Number(b.dataset.n);
  document.querySelectorAll("[data-n]").forEach(x=>x.setAttribute("aria-pressed",String(x===b)));
  performanceChart(report.samples.slice(0,offset).slice(-windowCount));
});

function laboratory(){
  const data=report.samples,m=report.metrics,first=data[0],last=data.at(-1);
  $("applied").textContent=strategyLabels[report.strategy]+" · "+data.length+" 日";
  $("kpis").replaceChildren(
    pair("期末权益",money(last.equity)),pair("策略收益",change(m.total_return)),
    pair("买入持有",change(last.bar.close/first.bar.close-1)),pair("年化波动率",percent(m.annualized_vol)),
    pair("夏普比率",m.sharpe===null?"—":m.sharpe.toFixed(3)),pair("最大回撤",percent(-m.max_drawdown)),
    pair("模拟成交",m.fills+" 笔"),pair("换手倍数",m.turnover.toFixed(2)+"×"),pair("手续费",money(m.fees)),pair("滑点成本",money(m.slippage)),
    pair("风控状态",last.risk.halted?"已熔断":"正常"));
  $("chartSymbol").textContent=symbolName(report.symbol)+" · "+source.adjustment+"日线 · "+currency();
  $("coverage").textContent=coverage();
  performanceChart(data,true);
  const prices={type:"candlestick",name:report.symbol,x:data.map(s=>day(s.bar.opened_at)),
    increasing:{line:{color:colors[1]}},decreasing:{line:{color:colors[3]}}};
  for (const field of ["open","high","low","close"])prices[field]=data.map(s=>s.bar[field]);
  const markers=["BUY","SELL"].map((side,i)=>{
    const fills=data.filter(s=>s.fill?.side===side).map(s=>s.fill);
    return {type:"scatter",mode:"markers",x:fills.map(f=>day(f.filled_at)),y:fills.map(f=>f.price),
      name:i?"卖出":"买入",text:fills.map(f=>f.quantity+" 股 · "+reasons[f.reason]),
      hovertemplate:"%{text} · %{y:,.4f}<extra></extra>",
      marker:{symbol:i?"triangle-down":"triangle-up",size:innerWidth<600?8:11,color:colors[i?3:1],line:{width:1.2,color:"#101216"}}};
  });
  plot("candles",[prices,...markers],[{tickformat:",.2f"}]);
}
function telemetry(){
  const data=report.samples,x=data.map(s=>day(s.bar.closed_at)),pid=report.strategy==="pid",latest=data.at(-1);
  const series=k=>data.map(s=>s.signal.metadata[k]??null),vol=pid?series("realized_vol"):data.map(s=>s.risk.annual_vol/Math.sqrt(report.settings.periods_per_year));
  const a=pid?series("error"):series("spread"),b=pid?series("control_output"):data.map(s=>s.signal.target_weight);
  $("controllerStats").replaceChildren(
    card(pid?"价格偏差 e(t)":"均线偏差",a.at(-1)==null?"—":percent(a.at(-1)),"期末读数",a),
    card(pid?"控制输出 u(t)":"策略信号",b.at(-1).toFixed(3),pid?"限幅前":"有符号目标",b,1),
    card("滚动日波动率",percent(vol.at(-1)),"收盘价收益序列",vol,4),
    card("最终目标仓位",percent(latest.risk.target),"持仓 "+percent(latest.exposure),data.map(s=>s.risk.target),2)
  );
  const traces=[trace(pid?"偏差 e(t)":"均线偏差",x,a)];
  if(pid){
    [["P","p_term",1],["I","i_term",2],["D","d_term",3],["输出 u(t)","control_output",0]].forEach(([name,key,color])=>
      traces.push(trace(name,x,series(key),color,".4f",color?"solid":"dash",2)));
  } else {
    traces.push(trace("快均线",x,series("fast_ma"),1,",.2f","solid",2),trace("慢均线",x,series("slow_ma"),0,",.2f","dash",2));
  }
  traces.push(trace("日波动率",x,vol,4,".2%","solid",3),
    trace("策略目标",x,data.map(s=>s.signal.target_weight),5,".2%","dot",4),
    trace("风控目标",x,data.map(s=>s.risk.target),0,".2%","dash",4),
    trace("实际仓位",x,data.map(s=>s.exposure),1,".2%","solid",4));
  $("controlTitle").textContent=pid?"PID 控制回路":"均线与仓位";
  $("method").textContent=pid?"误差为收盘价相对自适应均线的偏差。P、I、D 分别表示比例、积分、微分项。控制器按波动率调整增益，并对积分和目标仓位限幅。":"均线预热结束后开始计算偏差。策略可输出负权重，模拟账户只允许持有多头或现金。";
  const labels=[pid?"偏差":"价差",pid?"控制输出":"均线","日波动","仓位"];
  const axes=labels.map((label,i)=>({title:{text:label,font:{size:11},standoff:5},domain:[.80-.265*i,1-.265*i],tickformat:i===1?(pid?".2f":",.1f"):".1%"}));
  plot("telemetry",traces,axes);
}
const fields=[
  ["strategy","fast","快线周期 / 日",2,1999],["strategy","slow","慢线周期 / 日",3,2000],
  ["strategy","kp","比例增益 Kp",0,1000,"pid"],["strategy","ki","积分增益 Ki",0,1000,"pid"],
  ["strategy","kd","微分增益 Kd",0,1000,"pid"],["strategy","integral_limit","积分限幅",.001,10,"pid"],
  ["strategy","smoothing","平滑系数",.001,1,"pid"],["strategy","vol_window","波动窗口 / 日",2,1000,"pid"],
  ["strategy","sentiment_weight","AI 权重 / %",0,100,"hybrid"],
  ["risk","max_weight","最大仓位 / %",.01,100],["risk","stop_loss","止损 / %",.01,99.99],
  ["risk","take_profit","止盈 / %",.01,1000],["risk","max_drawdown","回撤熔断 / %",.01,99.99],
  ["risk","annual_vol_target","目标年化波动 / %",.01,1000],["risk","rebalance_band","调仓阈值 / %",0,99.99],
  ["costs","commission_bps","手续费 / 基点",0,500],["costs","slippage_bps","滑点 / 基点",0,500]];
function setForm(){
  const cfg=source.settings;
  $("unit").textContent=currency();
  $("strategy").value="pid";$("publishedMode").checked=false;
  for(const id of ["start","end"]){
    const input=$(id);
    input.min=day(source.samples[0].bar.closed_at);input.max=day(source.samples.at(-1).bar.closed_at);
    input.value=id==="start"?input.min:input.max;
  }
  $("initial_cash").value=cfg.initial_cash;
  $("params").replaceChildren();$("limits").replaceChildren();
  for(const [group,key,title,min,max] of fields){
    const label=node("label",title),input=node("input");
    const value=cfg[group][key]*(title.includes("%")?100:1);
    Object.assign(input,{type:"number",id:key,min,max,value:+value.toFixed(8),required:true,step:title.includes("/ 日")?1:"any"});
    label.append(input);$(group==="strategy"?"params":"limits").append(label);
  }
  showParams();
}
function showParams(){
  $("hybridCoverage").textContent="当前股票已评分 "+signalRows().length+" 条。每次运行都会重新读取可用评分。";
  $("hybridInfo").hidden=$("strategy").value!=="hybrid";
  for(const [,key,,,,strategy] of fields){
    const hidden=!!strategy&&strategy!==$("strategy").value;
    $(key).parentElement.hidden=hidden;
    $(key).disabled=hidden;
  }
}
$("strategy").onchange=showParams;
$("reset").onclick=()=>{setForm();$("message").className="quiet";$("message").textContent="已恢复默认参数，点击运行回测更新结果。"};
$("parameters").oninput=()=>{$("message").className="quiet";$("message").textContent="参数已修改，点击运行回测更新结果。"};
$("parameters").addEventListener("invalid",event=>{if($("limits").contains(event.target))$("limits").parentElement.open=true;},true);
$("parameters").onsubmit=event=>{
  event.preventDefault();
  try{
    if($("end").value<$("start").value)throw Error("结束日期不能早于起始日期。");
    if(Number($("fast").value)>=Number($("slow").value))throw Error("快线周期必须小于慢线周期。");
    const cfg=structuredClone(source.settings);
    cfg.initial_cash=Number($("initial_cash").value);
    for(const [group,key,title] of fields){
      if(!$(key).disabled)cfg[group][key]=Number($(key).value)/(title.includes("%")?100:1);
    }
    report=experiment(cfg,$("strategy").value,$("start").value,$("end").value);
    offset=report.samples.length;
    $("filter").value="all";
    $("message").textContent="已完成 "+offset+" 日回测，共模拟成交 "+report.metrics.fills+" 笔。"+coverage();
    $("message").className="up";
    render(false);
    $("results").scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
  }catch(error){$("message").textContent=error.message;$("message").className="down";}
};
$("download").onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(report)],{type:"application/json"}));
  const link=node("a");link.href=url;link.download="Vector-"+report.symbol+"-"+report.strategy+".json";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
};
const cnTime=iso=>new Date(Date.parse(iso)+28800000).toISOString().slice(0,19).replace("T"," ");
const symbolName=s=>Market.name(s)+" · "+s;
let catalog;
const savedWatch=Object.keys(Market.watchlist);
function select(s){
  const stock=catalog?.byId.get(s);
  if(!stock){warning("当前目录没有收录该代码，请按名称或现行代码搜索。");return;}
  try{
    Market.register({...stock,name:StockSearch.pretty(stock)});
    const locationURL=new URL(location.href);
    locationURL.searchParams.set("symbol",s);
    history.replaceState(null,"",locationURL.href);
  }catch(error){warning("无法选择该股票。"+error.message);return;}
  if(s!==current||!report)load(s);
}
const book={};
let current="600036",generation=0,settings=null,index=null,fetching=false;
const link=(title,url)=>{
  const origin=new URL(url);
  if(origin.protocol!=="https:"||!(origin.hostname.endsWith(".sina.com.cn")||origin.hostname.endsWith(".sina.cn")||
    /^(?:finance|stock|hk|forex|bond|insurance|bank|money|futures|biz|global|fund|usa)\.eastmoney\.com$/.test(origin.hostname)||
    ["data.eastmoney.com","huggingface.co"].includes(origin.hostname)))return node("span",title);
  const a=node("a",title);
  a.href=url;a.target="_blank";a.rel="noopener noreferrer";return a;
};
function experiment(cfg,name,start,end,published=name==="hybrid"&&$("publishedMode").checked){
  source.signals=signalRows();
  const signals=published?source.signals.map(s=>({...s,scored_at:s.available_at,available_at:s.published_at})):source.signals;
  const result=runTest({...source,signals},cfg,name,start,end);
  result.news_basis=published?"publication_reconstruction":"first_observed";
  result.model=index?.model||"yiyanghkust/finbert-tone-chinese";result.currency=currency();
  return result;
}
function coverage(){
  if(report.strategy!=="hybrid")return "";
  const n=report.samples.filter(s=>s.signal.metadata.ai_mix>0).length;
  const basis=report.news_basis==="first_observed"?"按首次评分时间":"事后研究 · 按发布时间";
  return basis+"，"+n+" 个交易日使用了情绪信号。"+(n?"":"该区间实际仅使用双均线。");
}
function signalRows(){
  return Analysis.merge([...(index?.stories||[]),...Analysis.record(current).scores.values()],current);
}
function patterns(){
  const host=$("patterns"),r=source?.symbol===current?Pattern.analyze(source.samples.map(s=>s.bar)):null;
  host.replaceChildren();
  if(!r){
    host.append(node("p","相似走势需要至少 99 个有效收盘价。可继续查看下方新闻、公告与标题情绪。","note"));return;
  }
  const summary=node("div",null,"comparison");
  const measure=(label,value,style)=>{
    const block=node("div");block.append(node("span",label,"quiet"),node("strong",value,style));summary.append(block);
  };
  measure("近 5 日涨跌",change(r.return5),r.return5>=0?"up":"down");
  measure("近 20 日涨跌",change(r.return20),r.return20>=0?"up":"down");
  measure("相似期后 5 日收益中位数",change(r.median),r.median>=0?"up":"down");
  measure("相似期后 5 日上涨次数",Math.round(r.positive*r.count)+" / "+r.count,"violet");
  const detail=node("details"),grid=node("div",null,"sampleGrid");
  for(const sample of r.matches)grid.append(pair(sample.date,change(sample.change)));
  detail.append(node("summary","查看 "+r.count+" 个相似区间的结束日期和后续表现"),grid);
  host.append(summary,node("p","截至 "+r.asof+"，按 5 日、20 日涨跌与 20 日波动率，在该股历史中寻找互不重叠的相似区间。下列样本仅描述过去表现，不代表未来的上涨概率。","note"),detail);
}
function digest(){
  const lookback=Number($("lookback").value),now=Date.now(),interval=lookback*86400000;
  const data=signalRows().filter(s=>now-Date.parse(s.published_at)<=interval);
  const host=$("digest");host.replaceChildren();
  const items=data.map(s=>({s,w:s.analysis.confidence*2**(-2*(now-Date.parse(s.published_at))/interval)}));
  const weights=total(items.map(o=>o.w));
  const score=weights?total(items.map(o=>o.w*o.s.analysis.sentiment_score))/weights:null;
  const top=items.sort((a,b)=>b.w*Math.abs(b.s.analysis.sentiment_score)-a.w*Math.abs(a.s.analysis.sentiment_score))[0]?.s;
  const counts=[0,0,0];
  data.forEach(s=>{const x=s.analysis.probabilities;counts[x.indexOf(Math.max(...x))]++});
  const scorePanel=node("div",null,"verdict");
  scorePanel.append(node("span","加权情绪","quiet"),node("strong",score===null?"—":(score>0?"+":"")+score.toFixed(3),
    score>.05?"up":score<-.05?"down":""),node("div",data.length+" 条 · 近 "+lookback+" 天","quiet"));
  const detail=node("div",null,"digestText");
  if(top){
    detail.append(node("h3","正面 "+counts[1]+"　中性 "+counts[0]+"　负面 "+counts[2]));
    const stack=node("div",null,"distribution");
    [1,0,2].forEach(i=>{const seg=node("i");seg.style.width=percent(counts[i]/data.length);
      seg.style.background=colors[[5,1,3][i]];stack.append(seg)});
    const lead=node("div","影响最大的标题　","note");
    lead.append(link(top.title,top.link));detail.append(stack,lead);
  }else detail.append(node("p","所选时间窗口暂无已评分的标题。可分析下方新闻或扩大统计窗口。","quiet"));
  host.append(scorePanel,detail);
  const at=index?.updated?.[current];
  $("modelNote").replaceChildren(link("中文 FinBERT","https://huggingface.co/yiyanghkust/finbert-tone-chinese"),
    document.createTextNode(" 对中文标题分类，按置信度与发布时间加权，半衰期为窗口的一半。统计仅含已评分标题。"+
      (at?"云端归档 "+cnTime(at)+"（北京）。":"")));
}
function feed(){
  patterns();
  if(Analysis.record(current).status==="idle")fetchStories(current);
  newsTable();
}
function newsTable(){
  digest();
  const state=Analysis.record(current),scored=signalRows(),pending=Analysis.unscored(current,scored);
  const job=Analysis.active(),button=$("scoreNow");
  const summary=pending.length+" 条待分析 · "+scored.length+" 条已评分";
  $("newsStatus").textContent=job?.symbol===current?job.status:
    state.status==="loading"?"正在读取 "+current+" 的新闻与公告…":state.status==="failed"?
    "个股资讯更新失败，已保留上次结果。":summary;
  button.hidden=!job&&!pending.length&&state.status!=="failed";
  button.disabled=!!job&&job.symbol!==current;
  button.textContent=job?(job.symbol===current?"停止分析":job.symbol+" 正在分析"):pending.length?"分析 "+pending.length+" 条新闻":"重试资讯";
  $("analyzeHelp").textContent=state.error||(state.storageFailed?"浏览器存储不足，本次新评分仅本页有效。":
    pending.length?"首次使用本机 FinBERT 需加载约 116 MB，后续可复用。计算在浏览器内完成。":
    state.status==="loading"?"行情分析和资讯分别加载。":scored.length?"本机评分保存在当前浏览器，回测默认按首次评分时间使用。":"当前没有匹配这只股票的中文报道。");
  const list=$("feed");list.replaceChildren();
  for(const n of [...scored,...pending].sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at))){
    const a=n.analysis,ps=a?.probabilities,kind=a?["flat","up","down"][ps.indexOf(Math.max(...ps))]:"pending";
    if($("filter").value!=="all"&&$("filter").value!==kind)continue;
    const item=node("div",null,"story"),left=node("div"),copy=node("div",null,"copy"),right=node("div");
    left.append(node("span",a?.catalyst_type||(n.publisher.includes("公告")?"公司公告":"公司新闻"),"badge"),node("time",cnTime(n.published_at).slice(0,16)));
    const h=node("h3");h.append(link(n.title,n.link));
    copy.append(h,node("div",n.publisher+(a?"　·　"+(n.model?"本机 INT8":"云端")+"首次评分 "+cnTime(n.available_at).slice(0,16):""),"quiet"));
    if(a){
      const score=a.sentiment_score;
      copy.append(node("div",a.reasoning,"reason"));
      right.append(node("b",(score>0?"+":"")+score.toFixed(3),kind),bar(Math.abs(score),score>=0?1:3),
        node("div","置信度 "+percent(a.confidence,1),"quiet"));
    }else right.append(node("span","待分析","quiet"));
    item.append(left,copy,right);list.append(item);
  }
  if(!list.children.length)list.append(node("p","暂无符合条件的新闻或公告。","note"));
}
async function fetchStories(symbol,refresh=false){
  const item=catalog.byId.get(symbol);
  if(!item)return;
  await Analysis.read(item,refresh);
  if(current===symbol&&page==="news"&&!fetching)newsTable();
}
$("scoreNow").onclick=()=>{
  if(Analysis.active()){Analysis.stop();newsTable();return;}
  const symbol=current,rows=Analysis.unscored(symbol,signalRows());
  if(!rows.length){fetchStories(symbol,true);newsTable();return;}
  Analysis.start(symbol,rows,()=>{
    if(page==="news"&&!fetching)newsTable();
    else if(current===symbol&&page==="lab"&&!Analysis.active())showParams();
  });
};
$("filter").onchange=newsTable;
$("lookback").onchange=digest;
const lastSelected={cn:"600036",us:"AAPL"};
const nyTime=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York",dateStyle:"short",timeStyle:"medium"});
function exchangeTime(q){
  return Market.isUS(q.symbol)?nyTime.format(new Date(q.asof)):cnTime(q.asof);
}
function switchStock(){
  const us=Market.isUS(current),group=us?"us":"cn";
  lastSelected[group]=current;
  for(const id of ["cn","us"])$(id).setAttribute("aria-pressed",id===group);
  if($("watch").dataset.market!==group){
    const list=Object.keys(Market.watchlist).filter(s=>Market.isUS(s)===us);
    $("watch").dataset.market=group;
    $("watch").replaceChildren(...list.map(s=>{
      const b=node("button");
      b.dataset.symbol=s;b.onclick=()=>{if(current!==s)select(s)};
      b.append(node("strong",us?s:Market.watchlist[s]),node("span"),node("small"));
      return b;
    }));
    $("watch").scrollLeft=0;
  }
  const item=catalog.byId.get(current);
  $("company").textContent=Market.name(current);
  $("company").title=item.name;
  $("listing").textContent=item.exchange+" · "+current;
  for(const b of $("watch").children){
    const active=b.dataset.symbol===current;
    b.setAttribute("aria-pressed",active);
    if(active){
      const bounds=b.getBoundingClientRect(),outer=$("watch").getBoundingClientRect();
      if(bounds.right>outer.right||bounds.left<outer.left)$("watch").scrollLeft+=bounds.left-outer.left;
    }
  }
}
function paintQuote(){
  for(const b of $("watch").children){
    const s=b.dataset.symbol,x=book[s],delta=x?x.price/x.previous-1:0;
    b.title=symbolName(s)+(x?" · "+exchangeTime(x):"");
    b.children[1].textContent=x?x.price.toFixed(2):"—";
    b.lastChild.textContent=x?change(delta):"—";
    b.lastChild.className=delta>0?"up":delta<0?"down":"quiet";
  }
  const q=book[current];
  $("price").textContent=q?money(q.price):"—";
  const diff=q?q.price/q.previous-1:0;
  $("delta").textContent=q?change(diff):"暂无报价";
  $("delta").className=diff>0?"up":diff<0?"down":"quiet";
  $("stamp").textContent=q?"腾讯证券 · "+exchangeTime(q):"腾讯证券 · 等待更新";
  $("quoteNote").textContent=(Market.isUS(current)?"美东时间":"北京时间")+" · "+(q&&Date.now()-Date.parse(q.asof)>86400000?"上次发布的报价":"行情可能延迟");
}
function applyQuote(q){
  const prior=book[q.symbol];
  if(!prior||Date.parse(q.asof)>Date.parse(prior.asof))book[q.symbol]=q;
}
function warning(message=""){
  $("notice").textContent=message;$("notice").hidden=!message;
}
function paper(){
  const last=report?.samples.at(-1);
  const latest=source?.samples.at(-1);
  const eligible=last&&last.bar.closed_at===latest.bar.closed_at&&report.news_basis==="first_observed";
  PaperDesk.render($("paper"),{symbol:current,name:Market.name(current),currency:currency(),select,
    quotes:{...book},signal:eligible?{target:last.risk.target,asof:last.bar.closed_at,strategy:strategyLabels[report.strategy]}:null,
    refresh:async()=>{await refreshPrices(true)}});
}
function quoteSymbols(){
  const symbols=[current];
  if(location.hash!=="#paper")return symbols;
  try{
    for(const s of PaperDesk.tracked(localStorage,currency())){
      const item=catalog.byId.get(s);
      if(item)symbols.push(Market.register({...item,name:StockSearch.pretty(item)}));
    }
  }catch{/* The paper desk reports storage errors independently. */}
  return symbols;
}
async function refreshPrices(remount=false){
  const version=generation;
  try{
    const received=await Market.quotes(quoteSymbols());
    if(version!==generation)return;
    for(const q of Object.values(received))applyQuote(q);
    paintQuote();
    if(!received[current])throw Error("当前市场暂无更新");
    warning();
    if(remount&&page==="paper")paper();
  }catch(e){
    if(version!==generation)return;
    warning("批量报价更新失败，已保留各标的最后一次成功报价。请核对报价时间。");
    if(remount)throw e;
  }
}
function render(reset=true){
  stopReplay();
  page=Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):"overview";
  if(fetching)return;
  const usesReport=!["paper","news"].includes(page);
  const blocked=usesReport&&!report;
  $("loading").hidden=!blocked;$("workspace").hidden=blocked;
  if(blocked){
    $("loading").textContent="无法读取该标的的已收盘日线。请刷新行情或切换标的，也可以查看 AI 分析和模拟交易。";
    return;
  }
  if(reset){scrollTo(0,0);offset=report?.samples.length||0;}
  for(const section of Object.keys(pages))$(section).hidden=section!==page;
  document.querySelectorAll("nav a").forEach(a=>{if(a.hash==="#"+page)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current")});
  document.querySelector("h1").textContent=pages[page];
  $("subtitle").textContent=symbolName(current)+" · "+(usesReport?
    strategyLabels[report.strategy]+" · "+day(report.samples[0].bar.closed_at)+" 至 "+day(report.samples.at(-1).bar.closed_at):
    page==="paper"?"个人模拟账本":"相似走势与新闻情绪 · 新闻时间按北京时间显示");
  $("replay").hidden=page!=="overview";$("last").hidden=true;
  $("toLab").hidden=page==="lab";$("download").hidden=page!=="lab";
  ({lab:laboratory,overview,news:feed,control:telemetry,paper})[page]();
}
async function localJSON(file){
  const r=await fetch(file,{cache:"no-cache",signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error("无法加载 "+file);
  return r.json();
}
async function load(symbol){
  const id=++generation,previousReport=report,old=source;
  if(current!==symbol){$("filter").value="all";windowCount=0;
    for(const b of $("ranges").children)b.setAttribute("aria-pressed",b.dataset.n==="0");}
  current=symbol;switchStock();fetching=true;stopReplay();warning();paintQuote();
  $("update").disabled=true;$("workspace").hidden=true;$("loading").hidden=false;
  $("loading").textContent="正在读取 "+symbolName(symbol)+" 的日线和资讯…";
  if(location.hash==="#news")fetchStories(symbol,true);
  const [daily,quotes,news,config]=await Promise.allSettled([Market.history(symbol),Market.quotes(quoteSymbols()),index&&old?.symbol!==symbol?index:localJSON("news.json"),settings||localJSON("settings.json")]);
  if(id!==generation)return;
  const warnings=[];
  if(config.status==="fulfilled")settings=config.value;
  if(quotes.status==="fulfilled")Object.values(quotes.value).forEach(applyQuote);
  if(!quotes.value?.[current])warnings.push("批量报价更新失败，其他持仓可能沿用上次价格。");
  if(news.status==="fulfilled"&&Array.isArray(news.value.stories))index=news.value;
  else warnings.push("资讯未能刷新，请稍后重试。");
  if(index&&Date.now()-Date.parse(index.updated[symbol])>48*3600000)warnings.push("资讯采集已超过 48 小时，请核对发布时间。");
  const saved=old?.symbol===symbol&&previousReport;
  try{
    if(daily.status!=="fulfilled")throw daily.reason;
    const history=daily.value;
    applyQuote(history.quote);
    if(!settings||!window.Plotly)throw Error("配置或图表组件不可用");
    source={symbol,settings:{...settings,periods_per_year:Market.isUS(symbol)?252:244},provider:history.provider,adjustment:history.adjustment,
      samples:history.bars.map(bar=>({bar})),signals:signalRows()};
    setForm();
    if(saved){
      $("strategy").value=saved.strategy;showParams();
      $("initial_cash").value=saved.settings.initial_cash;
      $("publishedMode").checked=saved.news_basis==="publication_reconstruction";
      for(const [group,key,label] of fields){
        $(key).value=+(saved.settings[group][key]*(label.includes("%")?100:1)).toFixed(8);
      }
      const begin=day(saved.samples[0].bar.closed_at),finish=day(saved.samples.at(-1).bar.closed_at);
      if(begin>$("start").min&&begin<=$("start").max)$("start").value=begin;
      if(finish<day(old.samples.at(-1).bar.closed_at)&&finish>=$("start").value)$("end").value=finish;
    }
    report=experiment(saved?.settings||source.settings,$("strategy").value,$("start").value,$("end").value);
    $("message").textContent="收盘决策，下一交易日开盘模拟成交。仅模拟整股多头。";
    $("message").className="quiet";
  }catch(e){
    source=saved?old:null;report=saved||null;
    warnings.push("日线更新失败"+(saved?"，沿用上次回测。":"。")+e.message);
  }
  paintQuote();warning(warnings.join(" "));fetching=false;$("update").disabled=false;
  render();
}
window.addEventListener("hashchange",()=>{
  if(!catalog)return;
  if(location.hash==="#paper"&&!fetching){load(current);return;}
  render();
});
$("update").onclick=()=>load(current);
for(const id of ["cn","us"])$(id).onclick=()=>{
  if(catalog&&$(id).getAttribute("aria-pressed")!=="true")select(lastSelected[id]);
};
async function initialize(){
  $("update").disabled=true;
  const defaults=savedWatch.map(symbol=>({symbol,name:Market.watchlist[symbol],exchange:
    Market.isUS(symbol)?"NASDAQ":symbol.startsWith("6")?"SH":"SZ"}));
  let stocks=[];
  try{
    const data=await localJSON("catalog.json");
    if(!Array.isArray(data.stocks)||data.stocks.length<9000)throw Error("目录不完整");
    stocks=data.stocks;
  }catch{
    $("catalogStatus").hidden=false;
    $("catalogStatus").textContent="股票目录暂时无法加载，当前只显示快捷自选。请重新加载页面重试。";
  }
  catalog=StockSearch.directory([...stocks,...defaults]);
  StockSearch.mount({catalog,current:()=>current,onSelect:select,hotlist:savedWatch});
  const initial=new URL(location.href).searchParams.get("symbol")?.toUpperCase();
  if(initial&&catalog.byId.has(initial))select(initial);
  else load(current);
}
initialize();
// Leave the ledger and the review form untouched while a user is editing orders.
setInterval(()=>{
  if(!catalog||document.hidden||fetching||page==="paper")return;
  const now=new Date((Market.isUS(current)?nyTime.format(new Date()).replace(" ","T"):cnTime(new Date().toISOString()).replace(" ","T"))+"Z");
  const m=now.getUTCHours()*60+now.getUTCMinutes();
  if(now.getUTCDay()%6!==0&&(Market.isUS(current)?m>=565&&m<=970:(m>=565&&m<=695)||(m>=775&&m<=910)))refreshPrices();
},60000);
