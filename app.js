"use strict";
const $=id=>document.getElementById(id);
const pages={overview:"组合总览",lab:"回测实验室",control:"控制遥测",news:"AI 资讯"};
const strategyLabels={pid:"自适应 PID",ma:"双均线",hybrid:"AI 混合策略"};
const reasons={rebalance:"调仓",stop_loss:"止损",take_profit:"止盈",max_drawdown:"回撤熔断",volatility:"波动率限制",position_cap:"仓位上限"};
const money=x=>x.toLocaleString("en-US",{style:"currency",currency:"USD"});
const percent=(x,n=2)=>(100*x).toFixed(n)+"%";
const change=x=>(x>0?"+":"")+percent(x);
const colors=["#5146db","#087f68","#dc831d","#c04256","#3682c7","#73839a"];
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
  el.append(node("div",title,"eyebrow"),node("strong",val,css),node("small",sub));
  const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 100 34");svg.setAttribute("aria-hidden","true");
  const values=data.filter((v,i)=>!(i%Math.ceil(data.length/38))||i===data.length-1);
  const min=Math.min(...values),span=Math.max(...values)-min||1;
  const path=values.map((v,i)=>(i?"L":"M")+i*98/Math.max(1,values.length-1)+","+(31-28*(v-min)/span)).join("");
  for(const fill of [true,false]){
    const p=document.createElementNS(ns,"path");
    p.setAttribute("d",path+(fill?"L98,34 L0,34Z":""));p.setAttribute("stroke-width","1.8");
    p.setAttribute("fill",fill?colors[color]+"14":"none");p.setAttribute("stroke",fill?"none":colors[color]);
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
  const base={automargin:true,tickfont:{size:11,color:"#64718a"},zerolinecolor:"#c7d0df"};
  const layout={
    paper_bgcolor:"white",plot_bgcolor:"white",margin:{l:8,r:12,t:5,b:15},autosize:true,
    font:{family:"Segoe UI, Microsoft YaHei, sans-serif",color:"#24314b"},
    hovermode:"x unified",hoverlabel:{bgcolor:"#fff",bordercolor:"#dfe4ee",font:{size:12}},
    legend:{orientation:"h",x:0,y:1.01,yanchor:"bottom",font:{size:small?11:12}},
    xaxis:{...base,type:"date",anchor:axes.length>1?"y"+axes.length:"y",showgrid:false,nticks:small?4:8,hoverformat:"%Y-%m-%d",rangeslider:{visible:false},
      tickformat:traces[0].x.length<35?"%m-%d":"%y-%m"},
    ...options
  };
  axes.forEach((a,i)=>layout[i?"yaxis"+(i+1):"yaxis"]={...base,gridcolor:"#e9edf4",nticks:5,fixedrange:true,...a});
  Plotly.react(id,traces,layout,{responsive:true,displayModeBar:false,scrollZoom:false,doubleClick:"reset",displaylogo:false});
}
function performanceChart(data,lab=false){
  const dates=data.map(s=>day(s.bar.closed_at)),ys=data.map(s=>s.equity);
  const base=report.settings.initial_cash/report.samples[0].bar.close;
  const bench=data.map(s=>s.bar.close*base);
  const lo=Math.min(...ys,...bench),hi=Math.max(...ys,...bench),pad=(hi-lo)*.1||lo*.01;
  const portfolio=trace("策略权益",dates,ys,0,"$,.2f");
  const traces=[{...portfolio,fill:"tozeroy",fillgradient:{type:"vertical",start:lo-pad,stop:hi,
      colorscale:[[0,"rgba(81,70,219,0.01)"],[1,"rgba(81,70,219,0.19)"]]}},
    trace("买入持有",dates,bench,5,"$,.2f","dot")];
  const equityAxis={tickformat:"$,.0f",range:[lo-pad,hi+pad],domain:lab?[.35,1]:[0,1]};
  if(!lab){plot("overviewCurve",traces,[equityAxis]);return;}
  traces.push({...trace("回撤",dates,data.map(s=>-s.risk.drawdown),3,".2%","solid",2),fill:"tozeroy",fillcolor:"rgba(192,66,86,.11)"});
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
    card("账户权益",money(last.equity),"初始 "+money(cfg.initial_cash).split(".")[0],eq),
    card("累计收益率",change(m.total_return),"已计入费用和滑点",eq,positive?1:3,positive?"up":"down"),
    card("最大回撤",percent(-m.max_drawdown),"熔断线 "+percent(cfg.risk.max_drawdown,1),data.map(s=>-s.risk.drawdown),3,"down"),
    card("夏普比率",m.sharpe==null?"—":m.sharpe.toFixed(2),"年化波动 "+percent(m.annualized_vol,1),data.map(s=>s.risk.annual_vol),4));
  const order=last.risk.order;
  const text=order?(order.side==="BUY"?"买入 ":"卖出 ")+order.quantity+" 股":last.risk.halted?"熔断中":"保持仓位";
  $("position").replaceChildren(row(node("h2","持仓快照"),node("span",day(last.bar.closed_at),"quiet")),
    node("h3",percent(last.exposure)),node("div","DEMO · 当前仓位","eyebrow"),bar(last.exposure),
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
  performanceChart(data,true);
  const prices={type:"candlestick",name:"DEMO",x:data.map(s=>day(s.bar.opened_at)),
    increasing:{line:{color:colors[1]}},decreasing:{line:{color:colors[3]}}};
  for (const field of ["open","high","low","close"])prices[field]=data.map(s=>s.bar[field]);
  const markers=["BUY","SELL"].map((side,i)=>{
    const fills=data.filter(s=>s.fill?.side===side).map(s=>s.fill);
    return {type:"scatter",mode:"markers",x:fills.map(f=>day(f.filled_at)),y:fills.map(f=>f.price),
      name:i?"卖出":"买入",text:fills.map(f=>f.quantity+" 股 · "+reasons[f.reason]),
      hovertemplate:"%{text} · %{y:$,.4f}<extra></extra>",
      marker:{symbol:i?"triangle-down":"triangle-up",size:innerWidth<600?8:11,color:colors[i?3:1],line:{width:1.2,color:"white"}}};
  });
  plot("candles",[prices,...markers],[{tickformat:"$,.2f"}]);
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
    traces.push(trace("快均线",x,series("fast_ma"),1,"$,.2f","solid",2),trace("慢均线",x,series("slow_ma"),0,"$,.2f","dash",2));
  }
  traces.push(trace("日波动率",x,vol,4,".2%","solid",3),
    trace("策略目标",x,data.map(s=>s.signal.target_weight),5,".2%","dot",4),
    trace("风控目标",x,data.map(s=>s.risk.target),0,".2%","dash",4),
    trace("实际仓位",x,data.map(s=>s.exposure),1,".2%","solid",4));
  $("controlTitle").textContent=pid?"PID 控制回路":"均线与仓位";
  $("method").textContent=pid?"误差为收盘价相对自适应均线的偏差。P、I、D 分别表示比例、积分、微分项。控制器按波动率调整增益，并对积分和目标仓位限幅。":"均线预热结束后开始计算偏差。策略可输出负权重，模拟账户只允许持有多头或现金。";
  const labels=[pid?"偏差":"价差",pid?"控制输出":"均线","日波动","仓位"];
  const axes=labels.map((label,i)=>({title:{text:label,font:{size:11},standoff:5},domain:[.80-.265*i,1-.265*i],tickformat:i===1?(pid?".2f":"$,.1f"):".1%"}));
  plot("telemetry",traces,axes);
}
const categories={guidance:"业绩指引",regulatory:"监管动态",product:"产品动态",earnings:"财报"};
function feed(){
  const list=$("feed");list.replaceChildren();
  for(const n of report.signals.slice().reverse()){
    const a=n.analysis,score=a.sentiment_score,kind=score>.05?"up":score<-.05?"down":"flat";
    if($("filter").value!=="all"&&$("filter").value!==kind)continue;
    const item=node("div",null,"story"),left=node("div"),copy=node("div",null,"copy"),right=node("div");
    left.append(node("span",categories[a.catalyst_type]||a.catalyst_type,"badge"),node("time",day(n.available_at)));
    copy.append(node("h3",n.summary),node("div","评分依据 · "+a.reasoning,"reason"));
    right.append(node("b",(score>0?"+":"")+score.toFixed(3),kind),bar(Math.abs(score),score>=0?1:3),node("div","置信度 "+percent(a.confidence,1),"quiet"));
    item.append(left,copy,right);list.append(item);
  }
  if(!list.children.length)list.append(node("p","当前回测区间和筛选条件下没有匹配的资讯。","note"));
}
$("filter").onchange=feed;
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
  $("strategy").value="pid";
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
    report=runTest(source,cfg,$("strategy").value,$("start").value,$("end").value);
    offset=report.samples.length;
    $("filter").value="all";
    $("message").textContent="已完成 "+offset+" 日回测，共模拟成交 "+report.metrics.fills+" 笔。结果同步至所有页面。";
    $("message").className="up";
    render(false);
    $("results").scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
  }catch(error){$("message").textContent=error.message;$("message").className="down";}
};
$("download").onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(report)],{type:"application/json"}));
  const link=node("a");link.href=url;link.download="Vector-DEMO-"+report.strategy+".json";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
};
function render(reset=true){
  if(!source)return;
  stopReplay();
  page=Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):"overview";
  if(reset){scrollTo(0,0);offset=report.samples.length;}
  for(const section of Object.keys(pages))$(section).hidden=section!==page;
  document.querySelectorAll("nav a").forEach(a=>{if(a.hash==="#"+page)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current")});
  document.querySelector("h1").textContent=pages[page];
  $("subtitle").textContent="DEMO · "+strategyLabels[report.strategy]+" · "+day(report.samples[0].bar.closed_at)+" 至 "+day(report.samples.at(-1).bar.closed_at);
  $("replay").hidden=page!=="overview";$("last").hidden=true;
  $("toLab").hidden=page==="lab";$("download").hidden=page!=="lab";
  ({lab:laboratory,overview,news:feed,control:telemetry})[page]();
}
window.addEventListener("hashchange",()=>render());
async function init(){
  try{
    const response=await fetch("demo.json");
    if(!response.ok)throw Error(String(response.status));
    source=await response.json();
    if(source.symbol!=="DEMO"||!source.samples.length||!window.Plotly)throw Error("缺少模拟数据或绘图组件");
    report=source;
    setForm();$("workspace").hidden=false;render();
    $("loading").hidden=true;
  }catch(e){$("workspace").hidden=true;$("loading").textContent="加载失败，请刷新页面重试。"+e.message;}
}
init();
