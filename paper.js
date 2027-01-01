/* Browser-only accounting. Intraday and closing quotes are snapshots, never a live tape. */
(() => {
  "use strict";
  const INITIAL = 100000, CAP = .8, RATE = .0003, MAX_AGE = 7 * 86400000;
  const key = currency => "vector.paper.v1." + currency;
  const isSymbol = s => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9.:-]{0,31}$/.test(s) &&
    !Object.hasOwn(Object.prototype, s);
  const priceOK = n => Number.isFinite(n) && n >= .001 && n <= 1e8;
  const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const charge = value => Math.max(.01, round(value * RATE));
  const time = s => typeof s === "string" && /T.*(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? Date.parse(s) : NaN;
  const valid = (ok,msg) => { if(!ok)throw Error(msg); };
  const pending = ledger => ledger.orders.filter(o=>o.status==="open");
  function account(currency) {
    valid(["USD","CNY"].includes(currency),"不支持该币种。");
    return {version:1,currency,paused:false,resumed:0,marks:{},orders:[],fills:[]};
  }

  // Rebuild each cost lot from fills in match order. Fees and allocation round to cents.
  function holdings(ledger) {
    let cash=INITIAL, realized=0, market=0, cost=0, reserved=0, fees=0;
    const positions=Object.create(null), selling=Object.create(null);
    for(const f of ledger.fills){
      const p=positions[f.symbol]??={quantity:0,cost:0};
      const gross=round(f.quantity*f.price);
      fees=round(fees+f.fee);
      if(f.side==="BUY"){
        cash=round(cash-gross-f.fee);
        p.cost=round(p.cost+gross+f.fee);
        p.quantity+=f.quantity;
      } else {
        valid(f.side==="SELL" && f.quantity<=p.quantity,"持仓数据不一致。");
        const basis=round(p.cost*f.quantity/p.quantity);
        p.cost=round(p.cost-basis);
        p.quantity-=f.quantity;
        cash=round(cash+gross-f.fee);
        realized=round(realized+gross-f.fee-basis);
        if(!p.quantity)delete positions[f.symbol];
      }
    }
    for(const [symbol,p] of Object.entries(positions)){
      const q=ledger.marks[symbol];
      valid(priceOK(q?.price),"缺少持仓估值记录。");
      p.value=round(q.price*p.quantity);
      market+=p.value;
      cost+=p.cost;
    }
    for(const o of pending(ledger)){
      if(o.side==="SELL")selling[o.symbol]=(selling[o.symbol]||0)+o.quantity;
      else{
        const amount=round(o.limit*o.quantity);
        reserved+=amount+charge(amount);
      }
    }
    const equity=round(cash+market);
    return {cash,positions,realized,market:round(market),reserved:round(reserved),
      available:round(cash-reserved),selling,fees,equity,unrealized:round(market-cost)};
  }
  function inspectQuote(ledger,quotes,symbol,now){
    const q=quotes?.[symbol],stamp=time(q?.asof),previous=ledger.marks[symbol];
    const fail=message=>({ok:false,message});
    if(!isSymbol(symbol)||q?.symbol!==symbol||q.currency!==ledger.currency||!priceOK(q.price))
      return fail("暂无同币种有效报价");
    if(!Number.isFinite(stamp))return fail("缺少有效的报价时间");
    if(stamp>now)return fail("报价时间晚于设备时间");
    if(now-stamp>MAX_AGE)return fail("报价已超过 7 天，请刷新行情");
    if(previous && (stamp<time(previous.asof)||(stamp===time(previous.asof)&&previous.price!==q.price)))
      return fail("报价早于已保存快照或同一时刻价格冲突");
    return {ok:true,q:{symbol,price:q.price,asof:q.asof,currency:q.currency},stamp};
  }

  function check(ledger,o,price){
    const book=holdings(ledger), p=book.positions[o.symbol];
    const amount=round(o.quantity*price),fee=charge(amount);
    valid(Number.isSafeInteger(Math.round(amount*100)) && amount>fee,"委托金额超出有效范围。");
    if(o.side==="SELL"){
      valid(o.quantity<=(p?.quantity||0)-(book.selling[o.symbol]||0),"可卖股数不足，请检查未成交卖单。");
    }else{
      valid(round(amount+fee)<=book.available,"可用现金不足，已扣除其他挂单的预留金额。");
      const onHold=pending(ledger).filter(x=>x.side==="BUY"&&x.symbol===o.symbol)
        .reduce((sum,x)=>sum+round(x.limit*x.quantity),0);
      valid((p?.value||0)+onHold+amount<=(book.equity-fee)*CAP+1e-8,
        "超过单标的 80% 仓位上限，请降低数量。");
    }
    return {amount,fee};
  }
  const crosses=(o,price)=>o.limit===null||(o.side==="BUY"?price<=o.limit:price>=o.limit);
  function fill(ledger,o,q,now,fee){
    o.status="filled";o.closed=now;
    ledger.fills.push({id:o.id,symbol:o.symbol,side:o.side,quantity:o.quantity,
      price:q.price,fee,at:now,asof:q.asof});
  }

  function advance(ledger,quotes,now){
    const fresh=new Map();
    for(const symbol of Object.keys(quotes||{})){
      const result=inspectQuote(ledger,quotes,symbol,now);
      if(!result.ok)continue;
      const {q,stamp}=result;
      if(ledger.marks[symbol]&&stamp<=time(ledger.marks[symbol].asof))continue;
      ledger.marks[symbol]=q;
      fresh.set(symbol,q);
    }
    if(ledger.paused)return;
    for(const o of pending(ledger)){
      const q=fresh.get(o.symbol);
      if(!q||time(q.asof)<=Math.max(o.created,ledger.resumed)||!crosses(o,q.price))continue;
      // Remove this order's reservation before rechecking against current portfolio marks.
      o.status="checking";
      try{
        const {fee}=check(ledger,o,q.price);
        fill(ledger,o,q,now,fee);
      }catch(error){
        o.status="rejected";o.closed=now;o.reason=error.message;
      }
    }
  }
  function order(ledger,draft,quotes,now){
    valid(!ledger.paused,"模拟交易已暂停。");
    const {symbol,quantity,side,limit}=draft;
    valid(side==="BUY"||side==="SELL","请选择买入或卖出。");
    valid(Number.isSafeInteger(quantity)&&quantity>0&&quantity<=1e8,"数量应为 1 至 1 亿的整数。");
    valid(limit===null||priceOK(limit),"请输入有效限价。");
    const result=inspectQuote(ledger,quotes,symbol,now);
    valid(result.ok,result.message);
    const q=result.q;
    const o={id:ledger.orders.length+1,symbol,quantity,side,limit,created:now,asof:q.asof,status:"open"};
    const direct=crosses(o,q.price),price=direct?q.price:o.limit;
    const {amount,fee}=check(ledger,o,price);
    ledger.marks[symbol]=q;
    ledger.orders.push(o);
    if(direct)fill(ledger,o,q,now,fee);
    return {direct,price,amount,fee,id:o.id};
  }
  function cancel(ledger,id,now){
    const o=ledger.orders.find(x=>x.id===id);
    valid(o?.status==="open","该委托已处理，无法撤销。");
    o.status="cancelled";o.closed=now;
  }
  function pause(ledger,paused,now){
    if(ledger.paused&&!paused)ledger.resumed=now;
    ledger.paused=paused;
  }
  function suggestion(ledger,q,signal,now){
    const stamp=time(signal?.asof);
    if(!q||!signal||!Number.isFinite(signal.target)||ledger.paused||
        !inspectQuote(ledger,{[q.symbol]:q},q.symbol,now).ok||
        !Number.isFinite(stamp)||stamp>time(q.asof)||now-stamp>MAX_AGE||
        pending(ledger).some(o=>o.symbol===q.symbol))return null;
    const book=holdings(ledger), held=book.positions[q.symbol]?.quantity||0;
    const target=Math.min(CAP,Math.max(0,signal.target));
    const delta=Math.floor(book.equity*target/q.price)-held;
    if(!delta)return null;
    const draft={symbol:q.symbol,side:delta>0?"BUY":"SELL",quantity:Math.abs(delta),limit:null};
    if(delta>0){
      let lo=0,hi=delta;
      while(lo<hi){
        const mid=Math.ceil((lo+hi)/2);
        try{check(ledger,{...draft,quantity:mid},q.price);lo=mid;}
        catch{hi=mid-1;}
      }
      draft.quantity=lo;
    }
    return draft.quantity?draft:null;
  }

  function read(storage,currency){
    const raw=storage.getItem(key(currency));
    if(raw===null)return {ledger:account(currency),raw};
    const ledger=JSON.parse(raw);
    const msg="本地账本异常，已停止写入。";
    valid(ledger.version===1&&ledger.currency===currency&&typeof ledger.paused==="boolean"&&
      Number.isFinite(ledger.resumed)&&Array.isArray(ledger.orders)&&Array.isArray(ledger.fills)&&
      ledger.marks&&typeof ledger.marks==="object"&&!Array.isArray(ledger.marks),msg);
    for(const [sym,q] of Object.entries(ledger.marks))
      valid(isSymbol(sym)&&q.symbol===sym&&priceOK(q.price)&&q.currency===currency&&Number.isFinite(time(q.asof)),msg);
    const tradeOK=o=>isSymbol(o.symbol)&&Number.isSafeInteger(o.quantity)&&o.quantity>0&&
        ["BUY","SELL"].includes(o.side)&&Number.isFinite(time(o.asof));
    ledger.orders.forEach((o,i)=>valid(o.id===i+1&&tradeOK(o)&&Number.isFinite(o.created)&&
      ["open","filled","rejected","cancelled"].includes(o.status)&&
      (priceOK(o.limit)||(o.limit===null&&o.status==="filled")),msg));
    const seen=new Set();
    for(const f of ledger.fills){
      const o=ledger.orders[f.id-1];
      valid(tradeOK(f)&&!seen.has(f.id)&&o?.status==="filled"&&o.side===f.side&&o.symbol===f.symbol&&
        o.quantity===f.quantity&&Number.isFinite(f.at)&&priceOK(f.price)&&Number.isFinite(f.fee)&&f.fee>=0,msg);
      seen.add(f.id);
    }
    valid(seen.size===ledger.orders.filter(o=>o.status==="filled").length&&holdings(ledger).cash>=0,msg);
    return {ledger,raw};
  }
  function save(storage,session){
    const k=key(session.ledger.currency),raw=JSON.stringify(session.ledger);
    valid(storage.getItem(k)===session.raw,"其他页面已更新账本，请重新核对。");
    if(raw!==session.raw){
      storage.setItem(k,raw);session.raw=raw;
    }
  }
  function element(tag,text,css){
    const el=document.createElement(tag);
    if(text!==null&&text!==undefined)el.textContent=String(text);
    if(css)el.className="pd-"+css;
    return el;
  }
  const div=(css,...children)=>{
    const el=element("div",null,css);
    el.append(...children);
    return el;
  };
  const note=text=>element("p",text,"note");
  function button(label,action,css="button"){
    const b=element("button",label,css);
    b.type="button";b.onclick=action;
    return b;
  }
  function table(headers,rows,empty){
    if(!rows.length)return div("empty",empty);
    const list=element("table"),head=list.createTHead().insertRow(),body=list.createTBody();
    for(const header of headers)head.append(element("th",header));
    for(const row of rows){
      const tr=body.insertRow();
      for(const value of row){
        const td=tr.insertCell();
        if(value instanceof Node)td.append(value);
        else td.textContent=String(value);
      }
    }
    const frame=div("scroll",list);
    frame.tabIndex=0;
    return frame;
  }
  const dateText=date=>new Date(date).toLocaleString("zh-CN",{
    year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false,
  });
  const percent=value=>(value*100).toFixed(2)+"%";
  const sideLabel=side=>side==="BUY"?"买入":"卖出";
  const direction=side=>element("b",sideLabel(side),side==="BUY"?"up":"down");
  const label=(title,field)=>{
    const l=element("label",title);
    l.append(field);return l;
  };
  const select=options=>{
    const el=element("select");
    for(const [value,text] of options)el.add(new Option(text,value));
    return el;
  };
  function number(value,min,step){
    const el=element("input");
    Object.assign(el,{type:"number",min,max:1e8,step,value,required:true});
    return el;
  }
  function tracked(storage,currency){
    const {ledger}=read(storage,currency);
    return [...new Set([...Object.keys(holdings(ledger).positions),...pending(ledger).map(o=>o.symbol)])];
  }
  function render(container,context){
    const {symbol,currency,quotes,name,signal,refresh}=context;
    const root=element("section",null,"desk");
    container.replaceChildren(root);
    const mounted=()=>root.parentElement===container;
    const money=(value,precise=false)=>value.toLocaleString("zh-CN",{
      style:"currency",currency,minimumFractionDigits:2,maximumFractionDigits:precise?4:2
    });
    const pnl=value=>element("strong",money(value),value===0?"flat":value>0?"up":"down");
    function show(message="",error=false){
      if(!mounted())return;
      let session,storage;
      const now=Date.now();
      try{
        storage=window.localStorage;
        session=read(storage,currency);
        const before=session.ledger.fills.length;
        advance(session.ledger,quotes,now);
        if(session.raw!==null||session.ledger.orders.length)save(storage,session);
        if(session.ledger.fills.length>before)message="已按新发布的快照撮合 "+(session.ledger.fills.length-before)+" 笔限价单。";
      }catch{
        root.replaceChildren(div("panel",element("h2","模拟账本不可用"),
          note("浏览器存储受限、空间不足或已有账本异常。请检查本站存储权限并保留现有数据。"),
          button("重新读取",()=>show())));
        return;
      }
      const ledger=session.ledger,book=holdings(ledger),quote=inspectQuote(ledger,quotes,symbol,now);
      const q=quote.ok?quote.q:null,queue=pending(ledger);
      const status=element("div",message,error?"error":"message");
      status.setAttribute("role","status");
      const say=(text,bad=false)=>{status.textContent=text;status.className=bad?"pd-error":"pd-message";};
      let busy=false;
      function commit(change,message){
        if(!mounted()||busy)return;
        busy=true;
        try{
          const result=change(ledger,Date.now());
          save(storage,session);
          show(typeof message==="function"?message(result):message);
        }catch(e){show(e.message||"操作失败，未写入。",true);}
      }
      const pauseButton=button(ledger.paused?"恢复模拟":"暂停模拟",()=>
        commit((a,t)=>pause(a,!a.paused,t),ledger.paused?"已恢复，仅对恢复后发布的新报价撮合挂单。":"已暂停下单及撮合，仍可撤单。"),
        ledger.paused?"submit":"pause");
      const refreshButton=button("刷新快照",async()=>{
        refreshButton.disabled=true;
        try{
          await refresh();
          if(mounted())show("已检查发布快照。");
        }catch{say("更新失败，保留原有快照。",true);}
        finally{refreshButton.disabled=false;}
      });
      refreshButton.hidden=typeof refresh!=="function";
      const title=div("row",div("buttons",element("h2",currency==="CNY"?"人民币模拟账户":currency+" 模拟账户"),
          element("span",ledger.paused?"已暂停":"快照模式",ledger.paused?"warning":"pill")),
        div("buttons",refreshButton,pauseButton));
      const stats=div("stats");
      const stat=(title,value,sub)=>div("stat",element("span",title),value,element("small",sub));
      stats.append(stat("账户权益",element("strong",money(book.equity)),"初始资金 "+money(INITIAL)),
        stat("可用现金",element("strong",money(book.available)),"预留 "+money(book.reserved)),
        stat("持仓市值",element("strong",money(book.market)),"总仓位 "+percent(book.equity?book.market/book.equity:0)),
        stat("累计盈亏",pnl(round(book.equity-INITIAL)),"已实现 "+money(book.realized)));
      const notice=note("账本仅在本浏览器保存。按已发布的行情快照练习，休市时也可手动模拟。快照可能有延迟，不接入券商或真实交易。");
      const header=div("panel",title,stats,notice,status);
      const form=element("form",null,"form");
      const side=select([["BUY","买入"],["SELL","卖出"]]),type=select([["market","快照市价"],["limit","限价"]]);
      const quantity=number(1,1,1),limit=number(q?.price??"",.001,"any");
      const limitLabel=label("限价 / "+currency,limit);
      const live=!!q&&!ledger.paused;
      const inputFields=div("fields",label("交易方向",side),label("委托类型",type),
        label("数量 / 股",quantity),limitLabel);
      const cost=div("estimate"),confirm=button("核对模拟委托",null,"submit");
      confirm.type="submit";
      const preview=div("review");
      preview.hidden=true;
      const info=div("quote",element("strong",symbol+" · "+(name||symbol)),
          element("b",q?money(q.price,true):"—"));
      form.append(element("h2","模拟委托"),info,note(q?"行情快照 · "+dateText(q.asof)+"（本地时间）":quote.message),
        inputFields,cost,confirm,preview);
      const proposal=suggestion(ledger,q,signal,now);
      function draft(){
        return {symbol,side:side.value,limit:type.value==="limit"?limit.valueAsNumber:null,quantity:quantity.valueAsNumber};
      }
      function update(){
        limitLabel.hidden=limit.disabled=type.value!=="limit";
        preview.hidden=true;
        confirm.hidden=false;
        confirm.disabled=true;
        if(!live){
          cost.textContent=ledger.paused?"模拟已暂停，恢复后可提交。":quote.message;
          return;
        }
        try{
          const estimate=order(structuredClone(ledger),draft(),quotes,Date.now());
          const buy=side.value==="BUY";
          cost.textContent=(estimate.direct?(buy?"预计支出 ":"预计入账 "):(buy?"预留资金 ":"预留股数 "))+
            (!estimate.direct&&!buy?quantity.value+" 股":money(round(estimate.amount+(buy?1:-1)*estimate.fee)))+
            " · 估算手续费 "+money(estimate.fee);
          confirm.disabled=false;
        }catch(e){cost.textContent=e.message;}
      }
      function review(){
        if(!live)return;
        try{
          const submission=draft();
          const result=order(structuredClone(ledger),submission,quotes,Date.now());
          const approved=button(result.direct?"确认模拟成交":"确认模拟挂单",()=>{
            const latest=inspectQuote(ledger,quotes,symbol,Date.now());
            if(!latest.ok||latest.q.asof!==q.asof||latest.q.price!==q.price){show("报价已变化，请重新核对。",true);return;}
            commit((a,t)=>order(a,submission,quotes,t),x=>"委托 #"+x.id+(x.direct?" 已模拟成交。":" 已挂单，等待新快照。"));
          },"submit");
          preview.replaceChildren(element("b",symbol+" · "+sideLabel(submission.side)+" "+submission.quantity+" 股"),
            note((submission.limit===null?"市价":"限价 "+money(submission.limit,true))+
              (result.direct?" · 按 "+money(result.price,true)+" 模拟成交":" · 等待新快照达到限价")),
            div("buttons",button("返回修改",update),approved));
          preview.hidden=false;confirm.hidden=true;approved.focus();
        }catch(e){say(e.message,true);}
      }
      form.oninput=update;form.onchange=update;
      form.onsubmit=e=>{e.preventDefault();review();};
      if(signal&&Number.isFinite(signal.target)){
        const signalCard=div("signal",element("b",String(signal.strategy)+" · 目标 "+percent(signal.target)),
          note("信号时间 "+(Number.isFinite(time(signal.asof))?dateText(signal.asof):"不可用")+" · 使用近 7 天内且不晚于行情快照的信号，按可用资金及仓位上限估算。"));
        if(proposal)signalCard.append(button("核对调仓建议",()=>{
          side.value=proposal.side;quantity.value=proposal.quantity;type.value="market";
          update();review();
        },"link"));
        else signalCard.append(note("暂无可执行建议。请检查信号时效、当前仓位及该标的未结委托。"));
        form.append(signalCard);
      }
      form.append(note("模拟手续费 0.03%，每笔最低 0.01。单标的上限 80%，仅限整股多头。简化练习不计税费及滑点，也不模拟整手、T+1 和涨跌停限制。"));
      update();
      const positions=Object.entries(book.positions).map(([sym,p])=>{
        const mark=ledger.marks[sym];
        const available=p.quantity-(book.selling[sym]||0);
        const stale=!inspectQuote(ledger,quotes,sym,now).ok;
        const selectStock=context.select&&sym!==symbol?button(sym,()=>context.select(sym),"link"):sym;
        return [selectStock,p.quantity+" / "+available,money(p.cost/p.quantity,true),money(mark.price,true),
          money(p.value),pnl(round(p.value-p.cost)),(stale?"沿用 ":"")+dateText(mark.asof)];
      });
      const held=div("panel",div("row",element("h2","持仓"),element("small","浮动盈亏 "+money(book.unrealized))),
        table(["标的","持有 / 可卖","每股成本","估值价格","市值","浮动盈亏","快照时间"],positions,"暂无持仓。可在模拟委托中核对并练习买入。"));
      if(positions.some(r=>String(r.at(-1)).startsWith("沿用")))
        held.append(note("缺少新报价的持仓按上次保存的快照估值，权益和盈亏可能滞后。"));
      const waiting=div("panel",element("h2","未成交委托 · "+queue.length),
        table(["编号","标的","方向","数量","限价","提交时间","操作"],queue.map(o=>[
          "#"+o.id,o.symbol,direction(o.side),o.quantity,money(o.limit,true),dateText(o.created),
          button("撤单",()=>commit((a,t)=>cancel(a,o.id,t),"委托 #"+o.id+" 已撤销。"),"link")]),"暂无挂单。"),
        note("限价满足当前快照时立即模拟成交。其余委托仅在打开或刷新本页时检查提交和恢复之后的新快照。超过 7 天或未来的报价不可用。"));
      const fills=div("panel",div("row",element("h2","模拟成交 · "+ledger.fills.length),element("small","总手续费 "+money(book.fees))),
        table(["编号","标的","方向","数量","成交价","手续费","快照时间","模拟成交时间"],
          ledger.fills.slice().reverse().map(f=>["#"+f.id,f.symbol,direction(f.side),f.quantity,money(f.price,true),money(f.fee),dateText(f.asof),dateText(f.at)]),
          "暂无成交记录。"));
      const history=element("details",null,"history");
      history.append(element("summary","全部委托记录 · "+ledger.orders.length),
        table(["编号","标的","方向","数量","类型","提交时间","状态","原因"],ledger.orders.slice().reverse().map(o=>[
          "#"+o.id,o.symbol,direction(o.side),o.quantity,o.limit===null?"快照市价":"限价 "+money(o.limit,true),
          dateText(o.created),({open:"挂单中",filled:"已成交",cancelled:"已撤销",rejected:"已拒绝"})[o.status],o.reason||"—"
        ]),"暂无委托记录。"));
      fills.append(history);
      root.replaceChildren(header,div("grid",div("panel",form),div("stack",held,waiting)),fills);
    }
    show();
  }
  if(typeof window!=="undefined")window.PaperDesk=Object.freeze({render,tracked});
  if(typeof module!=="undefined"&&module.exports)module.exports={account,advance,inspectQuote,order,holdings,cancel,pause,read,save,suggestion,tracked};
})();
