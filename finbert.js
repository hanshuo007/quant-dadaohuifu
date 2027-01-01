/* Dedicated worker. Text and inference stay on the device. */
"use strict";
const project="yiyanghkust/finbert-tone-chinese";
const revision="e91b1a3af10e1e8c9c03429d3cd7d5e9a1c8000d";
function tokens(text,vocab) {
  const result=[101];
  const units=text.replace(/[\p{Cf}\p{Cc}\uFFFD]/gu," ")
    .replace(/([\p{Script=Han}\p{P}\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E])/gu," $1 ").trim().split(/\s+/u);
  for(const unit of units){
    let start=0;
    const parts=[];
    while(start<unit.length){
      let end=unit.length;
      for(;end>start;end--){
        const token=(start?"##":"")+unit.slice(start,end);
        if(vocab.has(token)){parts.push(vocab.get(token));break;}
      }
      if(end===start){parts.length=0;parts.push(100);break;}
      start=end;
    }
    result.push(...parts);
  }
  return Int32Array.from([...result.slice(0,511),102]);
}

async function load(){
  const base=new URL("ai/",self.location.href);
  const read=async(path,cached=false)=>{
    const r=await fetch(new URL(path,base),{cache:cached?"force-cache":"default",signal:AbortSignal.timeout(120000)});
    if(!r.ok)throw Error("模型文件暂时无法读取");
    return r;
  };
  const [ort,meta,vocabulary]=await Promise.all([
    import(new URL("ort.wasm.min.mjs",base).href),
    read("manifest.json").then(r=>r.json()),read("vocab.txt").then(r=>r.text())
  ]);
  if(meta.model!==project||meta.revision!==revision||!(meta.bytes>0&&meta.bytes<110000000)||
      meta.parts.length!==7||!meta.parts.every(s=>/^[a-f0-9]{64}$/.test(s)))throw Error("模型版本不匹配");
  const vocab=new Map(vocabulary.split(/\r?\n/).map((w,i)=>[w,i]));
  if(vocab.get("中")!==704||vocab.get("[CLS]")!==101)throw Error("词表版本不匹配");
  const bytes=new Uint8Array(meta.bytes);
  let next=0,received=0;
  async function receive(){
    while(next<meta.parts.length){
      const i=next++,name=meta.parts[i];
      const block=await (await read(name+".bin",true)).arrayBuffer();
      const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",block));
      if(Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("")!==name)throw Error("模型分片校验失败");
      bytes.set(new Uint8Array(block),i*16777216);
      received+=block.byteLength;
      postMessage({progress:"正在加载中文 FinBERT · "+Math.floor(100*received/bytes.length)+"%"});
    }
  }
  await Promise.all([receive(),receive(),receive()]);
  if(received!==bytes.length)throw Error("模型文件不完整");
  ort.env.wasm.wasmPaths=base.href;
  ort.env.wasm.numThreads=1;
  ort.env.wasm.proxy=false;
  const model=await ort.InferenceSession.create(bytes,{executionProviders:["wasm"]});
  return async text=>{
    const ids=tokens(text,vocab);
    const inputs={ids:new ort.Tensor("int32",ids,[ids.length]),
      positions:new ort.Tensor("int32",Int32Array.from(ids,(_,i)=>i),[ids.length])};
    const out=await model.run(inputs);
    const scores=Array.from(out.probabilities.data);
    if(scores.length!==3||!scores.every(v=>Number.isFinite(v)&&v>=0&&v<=1)||
        Math.abs(scores.reduce((a,b)=>a+b)-1)>1e-4)throw Error("分类概率无效");
    return scores;
  };
}
let ready;
if(typeof self!=="undefined"&&typeof document==="undefined"){
  self.onmessage=async({data})=>{
    try{
      ready??=load();
      const predict=await ready;
      for(let i=0;i<data.length;i++){
        const scores=await predict(data[i]);
        postMessage({i,scores,available_at:new Date().toISOString()});
      }
      postMessage({done:true});
    }catch(e){
      console.error("FinBERT",e.message);
      ready=null;postMessage({error:true});
    }
  };
}
if(typeof module!=="undefined")module.exports={tokens};
