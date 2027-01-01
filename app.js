"use strict";
const $=id=>document.getElementById(id);
const pages={overview:"策略总览",paper:"模拟交易",lab:"回测实验室",control:"控制遥测",news:"舆情信号"};
const strategyLabels={pid:"自适应 PID",ma:"双均线",hybrid:"AI 混合策略"};
const reasons={rebalance:"调仓",stop_loss:"止损",take_profit:"止盈",max_drawdown:"回撤熔断",volatility:"波动率限制",position_cap:"仓位上限"};
const currency=()=>Market.isUS(current)?"USD":"CNY";
const money=x=>x.toLocaleString("zh-CN",{style:"currency",currency:currency()});
const percent=(x,n=2)=>(100*x).toFixed(n)+"%";
const change=x=>(x>0?"+":"")+percent(x);
// Quotes, P&L and candlesticks share the selected market's gain/loss convention.
const theme=getComputedStyle(document.documentElement);
const color=token=>theme.getPropertyValue("--"+token).trim();
const movement=x=>x>0?"up":x<0?"down":"";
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

function metric(title,val,sub,css=""){
  const el=node("div",null,"stat");
  el.append(node("span",title),node("strong",val,css),node("small",sub));
  return el;
}
function bar(value){
  const wrap=node("div",null,"bar"),inner=node("i");
  inner.style.width=percent(value);wrap.append(inner);return wrap;
}
function trace(name,x,y,tone="ink",fmt=".2%",dash="solid",axis=1,width=1.4) {
  const stroke=color(tone);
  return {type:"scatter",name,x,y,yaxis:axis===1?"y":"y"+axis,mode:x.length>1?"lines":"markers",
    marker:{color:stroke},line:{color:stroke,width,dash},hovertemplate:"%{y:"+fmt+"}<extra></extra>"};
}
function plot(id,traces,axes,options={}){
  const small=$(id).clientWidth<500;
  const base={automargin:true,tickfont:{size:11,color:color("muted")},zeroline:false,
    showspikes:true,spikemode:"across",spikesnap:"cursor",spikethickness:1,spikedash:"dot",spikecolor:"#49525E"};
  const font={family:color("mono"),size:11,color:color("ink")};
  const layout={
    paper_bgcolor:color("panel"),plot_bgcolor:color("panel"),margin:{l:12,r:56,t:12,b:28},autosize:true,font,
    hovermode:"x unified",hoverlabel:{bgcolor:color("bg"),bordercolor:"#30363D",font},
    legend:{orientation:"h",x:0,y:1.01,yanchor:"bottom",font:{size:11,color:"#AEB6C1"}},
    xaxis:{...base,type:"date",anchor:axes.length>1?"y"+axes.length:"y",showgrid:false,nticks:small?4:8,hoverformat:"%Y-%m-%d",rangeslider:{visible:false},
      tickformat:traces[0].x.length<35?"%m-%d":"%y-%m"},
    ...options
  };
  axes.forEach((a,i)=>layout[i?"yaxis"+(i+1):"yaxis"]={...base,side:"right",
    gridcolor:"#1D2127",gridwidth:1,nticks:5,fixedrange:true,...a});
  Plotly.react(id,traces,layout,{responsive:true,displayModeBar:false,scrollZoom:false,doubleClick:"reset",displaylogo:false});
}
function performanceChart(data,lab=false){
  const dates=data.map(s=>day(s.bar.closed_at)),ys=data.map(s=>s.equity);
  const base=report.settings.initial_cash/report.samples[0].bar.close;
  const bench=data.map(s=>s.bar.close*base);
  const lo=Math.min(...ys,...bench),hi=Math.max(...ys,...bench),pad=(hi-lo)*.1||lo*.01;
  const traces=[trace("策略权益 / "+currency(),dates,ys,"ink",",.2f","solid",1,1.5),
    trace("买入持有",dates,bench,"benchmark",",.2f","dash",1,1)];
  const equityAxis={tickformat:",.0f",range:[lo-pad,hi+pad],domain:lab?[.35,1]:[0,1]};
  if(!lab){plot("overviewCurve",traces,[equityAxis]);return;}
  traces.push({...trace("回撤",dates,data.map(s=>-s.risk.drawdown),"down",".2%","solid",2),
    fill:"tozeroy",fillcolor:color("drawdown-fill")});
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
        tr.append(node("td",v,i===5&&!buy?movement(f.realized):"")));
  }
  holder.append(table);
  $("trades").replaceChildren(fills.length?holder:node("p","当前区间暂无成交。","note"));
  const events=data.flatMap(s=>s.risk.alerts.map(reason=>({s,reason}))).reverse();
  $("eventCount").textContent=events.length+" 条";
  const log=node("table"),labels=log.createTHead().insertRow(),records=log.createTBody();
  ["触发日","风控规则","调整后目标"].forEach(t=>labels.append(node("th",t)));
  for(const {s,reason} of events){
    const tr=records.insertRow();
    tr.append(node("td",day(s.bar.closed_at)),node("td",reasons[reason]),node("td",percent(s.risk.target,1)));
  }
  $("alerts").replaceChildren(events.length?log:node("p","当前区间未触发风控限制。","note"));
}
function overview(){
  const data=report.samples.slice(0,offset),last=data.at(-1),cfg=report.settings,m=metrics(data,cfg);
  $("headline").replaceChildren(
    metric("回测权益",money(last.equity),"初始 "+money(cfg.initial_cash).split(".")[0]),
    metric("累计收益率",change(m.total_return),"已计入费用和滑点",movement(m.total_return)),
    metric("最大回撤",percent(-m.max_drawdown),"熔断线 "+percent(cfg.risk.max_drawdown,1),movement(-m.max_drawdown)),
    metric("夏普比率",m.sharpe==null?"—":m.sharpe.toFixed(2),"年化波动 "+percent(m.annualized_vol,1)));
  const order=last.risk.order;
  const text=order?(order.side==="BUY"?"买入 ":"卖出 ")+order.quantity+" 股":last.risk.halted?"熔断中":"保持仓位";
  $("position").replaceChildren(row(node("h2","持仓快照"),node("span",day(last.bar.closed_at),"quiet")),
    row(node("span",report.symbol+" · 当前仓位"),node("strong",percent(last.exposure)),"exposure"),bar(last.exposure),
    pair("目标仓位",percent(last.risk.target)),pair("持有股数",last.account.shares.toLocaleString("zh-CN")+" 股"),
    pair("每股成本",last.account.shares?money(last.account.basis):"—"),
    pair("收盘价",money(last.bar.close)),pair("持仓市值",money(last.bar.close*last.account.shares)),
    pair("可用现金",money(last.account.cash)),row(node("span","下次开盘模拟"),node("b",text),"pair pending"));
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
    increasing:{line:{color:color("up"),width:1}},decreasing:{line:{color:color("down"),width:1}}};
  for (const field of ["open","high","low","close"])prices[field]=data.map(s=>s.bar[field]);
  const markers=["BUY","SELL"].map((side,i)=>{
    const fills=data.filter(s=>s.fill?.side===side).map(s=>s.fill);
    return {type:"scatter",mode:"markers",x:fills.map(f=>day(f.filled_at)),y:fills.map(f=>f.price),
      name:i?"卖出":"买入",text:fills.map(f=>f.quantity+" 股 · "+reasons[f.reason]),
      hovertemplate:"%{text} · %{y:,.4f}<extra></extra>",
      marker:{symbol:i?"triangle-down":"triangle-up",size:8,color:color(i?"sell":"buy"),line:{width:1,color:color("panel")}}};
  });
  plot("candles",[prices,...markers],[{tickformat:",.2f"}]);
}
function telemetry(){
  const data=report.samples,x=data.map(s=>day(s.bar.closed_at)),pid=report.strategy==="pid",latest=data.at(-1);
  const series=k=>data.map(s=>s.signal.metadata[k]??null),vol=pid?series("realized_vol"):data.map(s=>s.risk.annual_vol/Math.sqrt(report.settings.periods_per_year));
  const a=pid?series("error"):series("spread"),b=pid?series("control_output"):data.map(s=>s.signal.target_weight);
  $("controllerStats").replaceChildren(
    metric(pid?"价格偏差 e(t)":"均线偏差",a.at(-1)==null?"—":percent(a.at(-1)),"期末读数"),
    metric(pid?"控制输出 u(t)":"策略信号",b.at(-1).toFixed(3),pid?"限幅前":"有符号目标"),
    metric("滚动日波动率",percent(vol.at(-1)),"收盘价收益序列"),
    metric("最终目标仓位",percent(latest.risk.target),"持仓 "+percent(latest.exposure))
  );
  const traces=[trace(pid?"偏差 e(t)":"均线偏差",x,a)];
  if(pid){
    [["P","p_term","proportional"],["I","i_term","integral"],["D","d_term","derivative"],["输出 u(t)","control_output","ink"]].forEach(([name,key,tone])=>
      traces.push(trace(name,x,series(key),tone,".4f",key==="control_output"?"dash":"solid",2)));
  } else {
    traces.push(trace("快均线",x,series("fast_ma"),"proportional",",.2f","solid",2),trace("慢均线",x,series("slow_ma"),"ink",",.2f","dash",2));
  }
  traces.push(trace("日波动率",x,vol,"proportional",".2%","solid",3),
    trace("策略目标",x,data.map(s=>s.signal.target_weight),"derivative",".2%","dot",4),
    trace("风控目标",x,data.map(s=>s.risk.target),"ink",".2%","dash",4),
    trace("实际仓位",x,data.map(s=>s.exposure),"proportional",".2%","solid",4));
  $("controlTitle").textContent=pid?"PID 控制回路":"均线与仓位";
  $("method").textContent=pid?"误差为收盘价相对自适应均线的偏差。P、I、D 分别表示比例、积分、微分项。控制器按波动率调整增益，并对积分和目标仓位限幅。":"均线预热结束后开始计算偏差。策略可输出负权重，模拟账户只允许持有多头或现金。";
  const labels=[pid?"偏差":"价差",pid?"控制输出":"均线","日波动","仓位"];
  const axes=labels.map((label,i)=>({title:{text:label,font:{size:11},standoff:5},domain:[.80-.265*i,1-.265*i],tickformat:i===1?(pid?".2f":",.1f"):".1%"}));
  const shapes=pid?[{type:"line",xref:"paper",x0:0,x1:1,y0:0,y1:0,
    line:{color:"#383E47",width:1,dash:"dash"},layer:"below"}]:[];
  plot("telemetry",traces,axes,{shapes});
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
    $("message").className="confirmed";
    render(false);
    $("results").scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
  }catch(error){$("message").textContent=error.message;$("message").className="warning";}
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
  measure("近 5 日涨跌",change(r.return5),movement(r.return5));
  measure("近 20 日涨跌",change(r.return20),movement(r.return20));
  measure("相似期后 5 日收益中位数",change(r.median),movement(r.median));
  measure("相似期后 5 日上涨次数",Math.round(r.positive*r.count)+" / "+r.count);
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
    "score"),node("div",data.length+" 条 · 近 "+lookback+" 天","quiet"));
  const detail=node("div",null,"digestText");
  if(top){
    detail.append(node("h3","正面 "+counts[1]+"　中性 "+counts[0]+"　负面 "+counts[2]));
    const stack=node("div",null,"distribution");
    [1,0,2].forEach(i=>{const seg=node("i");seg.style.width=percent(counts[i]/data.length);
      seg.className=["neutral","positive","negative"][i];stack.append(seg)});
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
      right.append(node("span",({up:"正面",flat:"中性",down:"负面"})[kind]+" ","quiet"),
        node("b",(score>0?"+":"")+score.toFixed(3),"score"),bar(Math.abs(score)),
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
// A standard mouse can reach offscreen tickers without trapping page scroll at either edge.
$("watch").addEventListener("wheel",event=>{
  if(event.ctrlKey||event.shiftKey||event.deltaX||!event.deltaY)return;
  const strip=event.currentTarget,before=strip.scrollLeft;
  strip.scrollLeft+=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?strip.clientWidth:1);
  if(strip.scrollLeft!==before)event.preventDefault();
},{passive:false});
const nyTime=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York",dateStyle:"short",timeStyle:"medium"});
function exchangeTime(q){
  return Market.isUS(q.symbol)?nyTime.format(new Date(q.asof)):cnTime(q.asof);
}
function switchStock(){
  const us=Market.isUS(current),group=us?"us":"cn";
  lastSelected[group]=current;
  document.documentElement.dataset.market=group;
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
  $("listing").textContent=current;
  $("listing").title=item.exchange+" · "+current;
  $("listing").setAttribute("aria-label",$("listing").title);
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
  document.querySelectorAll("nav a").forEach(a=>{if(a.hash==="#"+page)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current")});
  document.querySelector("h1").textContent=pages[page];
  if(fetching)return;
  const usesReport=!["paper","news"].includes(page);
  const blocked=usesReport&&!report;
  $("loading").hidden=!blocked;$("workspace").hidden=blocked;
  document.querySelector(".tools").hidden=blocked;
  if(blocked){
    $("loading").textContent="无法读取该标的的已收盘日线。请刷新行情或切换标的，也可以查看舆情信号和模拟交易。";
    return;
  }
  if(reset){scrollTo(0,0);offset=report?.samples.length||0;}
  for(const section of Object.keys(pages))$(section).hidden=section!==page;
  const details=usesReport?[strategyLabels[report.strategy],day(report.samples[0].bar.closed_at)+" — "+day(report.samples.at(-1).bar.closed_at)]:
    page==="paper"?["个人模拟账本"]:["相似走势与新闻情绪","新闻时间按北京时间显示"];
  $("subtitle").replaceChildren(node("b",Market.name(current)),node("span",current,"code"),
    ...details.map(text=>node("span",text,"context")));
  $("subtitle").title=[symbolName(current),...details].join(" · ");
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
  document.querySelector(".tools").hidden=true;
  $("subtitle").textContent=symbolName(symbol);
  $("subtitle").title=symbolName(symbol);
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
