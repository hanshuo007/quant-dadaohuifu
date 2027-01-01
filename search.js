/* All matching is local. Only an explicit selection requests quotes. */
(() => {
  "use strict";
  const cn={SH:"沪市",SZ:"深市",BJ:"北交所"};
  const fold=s=>s.normalize("NFKC").trim().toUpperCase().replace(/[\s.,'’·&*()（）-]/gu,"");
  function pretty(stock){
    const short=(stock.aliases||[]).filter(s=>/[\u3400-\u9fff]/u.test(s)&&s.length<=18)
      .sort((a,b)=>(/[AB]$/.test(b)?1:0)-(/[AB]$/.test(a)?1:0)||b.length-a.length)[0];
    return cn[stock.exchange]?stock.name:short||stock.name;
  }
  function directory(stocks){
    const byId=new Map(),rows=[];
    for(const stock of stocks){
      if(!stock||typeof stock.symbol!=="string"||typeof stock.name!=="string"||
        typeof stock.exchange!=="string"||!stock.name||byId.has(stock.symbol)||
        !/^(?:\d{6}|[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?)$/.test(stock.symbol))continue;
      const {symbol,name,exchange}=stock;
      const country=cn[exchange]?"CN":"US";
      const aliases=[...(stock.aliases||[]).filter(s=>typeof s==="string"&&s.length<320)];
      const options=country==="CN"?[exchange+symbol,symbol+exchange]:["US"+symbol,symbol+".US",exchange+":"+symbol];
      const normalized=[...new Set([name,...aliases,...options].map(fold).filter(Boolean))];
      const entry={symbol,name,exchange,aliases,country};
      byId.set(symbol,entry);
      rows.push({entry,normalized,code:fold(symbol)});
    }
    function search(raw,limit=12){
      const query=fold(raw);
      if(!query)return [];
      let best=[];
      for(const {entry,normalized,code} of rows){
        let score=entry.symbol===raw.trim().toUpperCase()?0:code===query?1:code.startsWith(query)?4:
          query.length>1&&code.includes(query)?8:100;
        if(score>1)for(const n of normalized){
          if(n===query){score=2;break;}
          if(n.startsWith(query))score=Math.min(score,5);
          else if(query.length>=2&&n.includes(query))score=Math.min(score,7);
        }
        if(score<100)best.push({entry,score});
      }
      best.sort((a,b)=>a.score-b.score||a.entry.symbol.length-b.entry.symbol.length||
        a.entry.symbol.localeCompare(b.entry.symbol,"en"));
      return best.slice(0,limit).map(b=>b.entry);
    }
    return {byId,search};
  }

  function mount({catalog,current,onSelect,hotlist}){
    const id=x=>document.getElementById(x);
    const input=id("symbol"),panel=id("finder"),list=id("matches"),wrap=id("searchBox");
    const hint=id("searchHint"),count=id("searchCount");
    const recentKey="vector.recent.v1";
    let active=-1,results=[],recent=[];
    try{
      const stored=JSON.parse(localStorage.getItem(recentKey)||"[]");
      if(Array.isArray(stored))recent=stored.filter(k=>catalog.byId.has(k)).slice(0,8);
    }catch{recent=[];}
    const stockOf=s=>catalog.byId.get(s);
    const size=catalog.byId.size;
    count.textContent=size.toLocaleString("zh-CN")+" 只股票";
    const make=(tag,text,cls)=>{
      const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;
    };
    function close(){
      panel.hidden=true;input.setAttribute("aria-expanded","false");
      input.removeAttribute("aria-activedescendant");input.value="";
      active=-1;results=[];
    }
    function choose(i){
      const item=results[i];
      if(!item)return;
      recent=[item.symbol,...recent.filter(x=>x!==item.symbol)].slice(0,8);
      try{localStorage.setItem(recentKey,JSON.stringify(recent));}catch{/* History is optional. */}
      close();input.blur();onSelect(item.symbol);
    }
    function highlight(i){
      if(!results.length){input.removeAttribute("aria-activedescendant");active=-1;return;}
      if(active>=0)list.children[active]?.setAttribute("aria-selected","false");
      active=(i+results.length)%results.length;
      const el=list.children[active];el.setAttribute("aria-selected","true");
      input.setAttribute("aria-activedescendant",el.id);
      if(el.offsetTop<list.scrollTop)list.scrollTop=el.offsetTop;
      if(el.offsetTop+el.offsetHeight>list.scrollTop+list.clientHeight)
        list.scrollTop=el.offsetTop+el.offsetHeight-list.clientHeight;
    }
    function show(){
      panel.hidden=false;input.setAttribute("aria-expanded","true");
      const text=input.value.trim();
      results=text?catalog.search(text,40):[...new Set([current(),...recent,...hotlist])].slice(0,12).map(stockOf).filter(Boolean);
      hint.textContent=text?(results.length?"股票搜索"+(results.length===40?" · 前 40 项":""):"没有匹配结果"):
        (recent.length?"最近查看与快捷自选":"快捷自选 · 也可跨市场搜索");
      active=-1;list.replaceChildren();
      for(const [i,s] of results.entries()){
        const el=make("div","","found");
        el.id="stock-match-"+i;el.tabIndex=-1;el.setAttribute("role","option");el.setAttribute("aria-selected","false");
        const title=make("span","","foundName");
        const label=pretty(s);
        title.append(make("b",label));
        if(label!==s.name)title.append(make("small",s.name));
        el.append(make("strong",s.symbol),title,make("small",cn[s.exchange]||s.exchange,s.country.toLowerCase()));
        el.addEventListener("mousedown",e=>e.preventDefault());
        el.addEventListener("click",()=>choose(i));
        list.append(el);
      }
      if(!results.length)list.append(make("p","请尝试完整代码、公司简称或英文名。","noResult"));
      list.scrollTop=0;highlight(0);
    }
    input.onfocus=show;input.onclick=()=>{if(panel.hidden)show();};
    input.addEventListener("input",show);
    input.addEventListener("keydown",e=>{
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==="Escape"){e.preventDefault();close();input.blur();}
      if(e.key==="ArrowDown"||e.key==="ArrowUp"){
        e.preventDefault();
        if(panel.hidden)show();else highlight(active+(e.key==="ArrowDown"?1:-1));
      }
      if(e.key==="Enter"&&!panel.hidden){
        e.preventDefault();
        if(input.value.trim()&&active>=0)choose(active);
      }
    });
    wrap.addEventListener("focusout",e=>{if(!wrap.contains(e.relatedTarget))close();});
    document.addEventListener("pointerdown",e=>{if(!wrap.contains(e.target))close();});
    document.addEventListener("keydown",e=>{
      if(e.key==="/"&&!e.isComposing&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&
        !e.target.closest("input,select,textarea,[contenteditable]")){e.preventDefault();input.focus();}
    });
    input.disabled=false;input.placeholder="搜索股票名称或代码";
  }
  const api={directory,pretty,mount};
  if(typeof window!=="undefined")window.StockSearch=api;
  if(typeof module!=="undefined")module.exports=api;
})();
