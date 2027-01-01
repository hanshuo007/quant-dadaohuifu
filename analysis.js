/* Merge the scheduled archive with separately timestamped device scores. */
(() => {
  "use strict";
  const records=new Map(),prefix="vector.finbert.int8.v1.";
  const cleanTitle=s=>s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
  const key=s=>s.link+"\t"+s.title;
  const order=(a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at);
  function probabilities(p){
    return Array.isArray(p)&&p.length===3&&p.every(x=>Number.isFinite(x)&&x>=0&&x<=1)
      &&Math.abs(p[0]+p[1]+p[2]-1)<.00001;
  }
  function score(row,p,available_at){
    if(!probabilities(p)||!(Date.parse(row.published_at)<=Date.parse(available_at))||
        Date.parse(available_at)>Date.now())throw Error("无效的评分或首次分析时间");
    const confidence=Math.max(...p),label=["中性","正面","负面"][p.indexOf(confidence)];
    const pct=x=>(x*100).toFixed(1)+"%";
    return {...row,available_at,model:"FinBERT INT8",analysis:{
      sentiment_score:p[1]-p[2],confidence,probabilities:p,catalyst_type:row.publisher.includes("公告")?"公司公告":"公司新闻",
      reasoning:"标题语气偏"+label+"。正面 "+pct(p[1])+"，中性 "+pct(p[0])+"，负面 "+pct(p[2])+"。"
    }};
  }
  function merge(stories,symbol){
    // Prefer the first available score for identical articles. Never backfill a revision.
    const seen=new Set();
    return stories.filter(s=>s.symbol===symbol&&Date.parse(s.published_at)<=Date.parse(s.available_at)&&
      Date.parse(s.available_at)<=Date.now()).sort((a,b)=>Date.parse(a.available_at)-Date.parse(b.available_at))
      .filter(s=>{
        const title=cleanTitle(s.title);
        if(seen.has(title))return false;
        seen.add(title);return true;
      }).sort(order);
  }
  function record(symbol){
    if(!records.has(symbol)){
      const scores=new Map();
      try{
        const stored=JSON.parse(localStorage.getItem(prefix+symbol)||"[]");
        for(const s of stored){
          if(s.symbol===symbol&&typeof s.title==="string"&&typeof s.publisher==="string"&&
            typeof s.link==="string"&&s.link.startsWith("https://")&&s.title.length<300){
            try{scores.set(key(s),score(s,s.analysis.probabilities,s.available_at));}catch{/* Ignore invalid entries. */}
          }
        }
      }catch{/* Private browsing can disable local storage. */}
      records.set(symbol,{scores,rows:[],status:"idle",error:"",stamp:0});
    }
    return records.get(symbol);
  }
  function save(s){
    const state=record(s.symbol);
    state.scores.set(key(s),s);
    try{
      const data=[...state.scores.values()].sort(order).slice(0,180);
      localStorage.setItem(prefix+s.symbol,JSON.stringify(data));
    }catch{state.storageFailed=true;}
  }
  function unscored(symbol,known){
    const titles=new Set(known.map(s=>cleanTitle(s.title)));
    return record(symbol).rows.filter(s=>!titles.has(cleanTitle(s.title)));
  }
  async function read(stock,refresh=false){
    const state=record(stock.symbol);
    if(state.status==="loading"||(!refresh&&Date.now()-state.stamp<300000))return;
    state.status="loading";state.error="";
    try{
      state.rows=await Headlines.fetch(stock);state.stamp=Date.now();state.status="loaded";
    }catch{state.status="failed";}
  }
  let worker,task=null;
  function stop(){
    if(worker)worker.terminate();
    worker=null;task=null;
  }
  function start(symbol,rows,update){
    if(task||!rows.length)return;
    const state=record(symbol);state.error="";
    task={symbol,status:"准备中文 FinBERT…"};
    const fail=()=>{
      stop();state.error="模型运行失败，请检查网络和浏览器内存后重试。";update();
    };
    try{
      worker??=new Worker("finbert.js?v=7",{type:"module"});
      worker.onerror=fail;
      worker.onmessage=({data})=>{
        if(!task||task.symbol!==symbol)return;
        if(data.error)return fail();
        if(data.done)task=null;
        else if(data.progress)task.status=data.progress;
        else{
          try{save(score(rows[data.i],data.scores,data.available_at));}catch{return fail();}
          task.status="分析标题 "+(data.i+1)+" / "+rows.length;
        }
        update();
      };
      worker.postMessage(rows.map(s=>s.title));update();
    }catch{fail();}
  }
  const api={record,read,merge,score,unscored,start,stop,active:()=>task};
  if(typeof window!=="undefined")window.Analysis=api;
  if(typeof module!=="undefined")module.exports=api;
})();
