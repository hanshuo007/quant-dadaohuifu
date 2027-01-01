/* Public, credential-free metadata for one selected issuer. Responses are data only. */
(() => {
  "use strict";

  const SEARCH = "https://search-api-web.eastmoney.com/search/jsonp";
  const NOTICES = "https://np-anotice-stock.eastmoney.com/api/security/ann";
  const MAX_BYTES = 1500000;
  const AGE = 120 * 86400000;
  const LINK = /^https:\/\/(?:finance|stock|hk|forex|bond|insurance|bank|money|futures|biz|global|fund|usa)\.eastmoney\.com\/a\/(\d{18})\.html$/;
  const DIRECTIVE = /(?:ignore|forget|disregard|override).{0,45}(?:instructions?|prompts?|rules?)|(?:忽略|无视|忘记|覆盖|绕过).{0,20}(?:指令|提示词|规则|要求)|(?:system|assistant|developer|user)\s*[:：]|(?:系统|开发者)提示词|\x60{3}|[<>]|&(?:amp;)*(?:lt|gt|#\w+);|\[.*\]\(|javascript\s*:/i;
  const HAN = /[\u3400-\u9fff]/;
  const esc = s => s.replace(/[.*+?^\u0024{}()|[\]\\]/g, "\\$&");

  function clean(value, min = 4, max = 250) {
    if (typeof value !== "string" || value.length > 1500) return "";
    const text = value.replace(/<\/?em>/gi, "").replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').trim().replace(/ +/g," ");
    const norm = text.normalize("NFKC");
    if (text.length < min || text.length > max || DIRECTIVE.test(norm) ||
        /[\p{Cf}\p{Cs}\p{Cc}]/u.test(norm) || /(?:\.\.\.|…)$/.test(norm)) return "";
    return text;
  }

  // Provider dates are Beijing wall times, independent of the visitor's timezone.
  function published(value) {
    if (typeof value !== "string") return null;
    const date = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:[:.](\d{1,6}))?$/.exec(value.trim());
    if (!date) return null;
    const local = date[1]+"T"+date[2]+"."+(date[3] || "").slice(0,3).padEnd(3,"0");
    const ms=Date.parse(local+"+08:00");
    if (!Number.isFinite(ms) || new Date(ms+8*3600000).toISOString() !== local+"Z") return null;
    return new Date(ms).toISOString();
  }

  function issuer({symbol, name, aliases, exchange}) {
    if (typeof symbol !== "string" ||
        !/^(?:[034689]\d{5}|[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?)$/.test(symbol))
      throw Error("无效证券代码");
    const isCN = /^\d{6}$/.test(symbol);
    const names = [name,...(Array.isArray(aliases)?aliases.slice(0,12):[])]
      .map(raw => clean(raw,2,90).normalize("NFKC"))
      .filter(s => s && s.toUpperCase() !== symbol && !/^\d+$/.test(s) &&
        /^[\p{L}\p{N}\s.*·&'(),-]+$/u.test(s));
    const chinese = names.filter(n=>HAN.test(n));
    const labels = new Set(chinese);
    // Share-class suffixes on Tencent labels are often omitted from article titles.
    for (const label of chinese) {
      const base=label.replace(/(?:[-－][ABCH]|[AB]类股|股份有限公司|有限公司|公司)$/,"");
      if (base.length>=2 && HAN.test(base)) labels.add(base);
    }
    const latin = names.filter(n=>!HAN.test(n) && n.length>=3 && !isCN)
      .map(n=>new RegExp("(?<![A-Za-z0-9_])"+esc(n)+"(?![A-Za-z0-9_])","i"));
    const venue = ({"SH":"SH","SZ":"SZ","BJ":"BJ"})[exchange] ||
      (symbol.startsWith("6")?"SH":/^[489]/.test(symbol)?"BJ":"SZ");
    // For short US symbols (F, AI, IT, ON...) require explicit financial notation.
    // 000001 on its own could also refer to the Shanghai Composite.
    const suffix = isCN ? (symbol==="000001"?"\\."+venue:"(?:\\."+venue+")?") : "(?:\\.(?:US|N|O|OQ|A))?";
    const ticker = new RegExp("(?<![A-Za-z0-9_.-])"+esc(symbol)+suffix+"(?![A-Za-z0-9_]|[.-][A-Za-z0-9])");
    const short = new RegExp("(?:\\$|(?:NYSE|NASDAQ|AMEX|纽交所|纳斯达克)\\s*:\\s*)"+esc(symbol)+"(?![A-Z0-9_])|(?<![A-Za-z0-9_])"+esc(symbol)+"\\.(?:US|N|O|OQ|A)(?![A-Za-z0-9_])");
    function matches(title) {
      const text=title.normalize("NFKC");
      if (!HAN.test(text)) return false;
      if ((!isCN && symbol.length<=2 ? short : ticker).test(text)) return true;
      if (latin.some(pattern=>pattern.test(text))) return true;
      for(const label of labels){
        if(label==="苹果" && /苹果(?:期货|现货|产量|种植|产区|果园|批发|主产|价格指数)/.test(text))continue;
        if(label==="高通" && /高通(?:胀|量|信|过率|道|滤波)/.test(text))continue;
        if(label==="亚马逊" && /亚马逊(?:河|雨林|丛林|流域|森林)/.test(text))continue;
        if(text.includes(label))return true;
      }
      return false;
    }
    const label = [...labels].sort((a,b)=>a.length-b.length)[0];
    const keywords = isCN ? [label || symbol] : [label, symbol].filter(Boolean);
    return {symbol,isCN,labels,keywords,matches};
  }

  async function read(url) {
    const controller = new AbortController();
    const timer=setTimeout(()=>controller.abort(),10500);
    try {
      const result=await fetch(url,{mode:"cors",credentials:"omit",redirect:"error",
        referrerPolicy:"no-referrer",cache:"no-store",signal:controller.signal});
      if(result.status!==200 || !result.body || Number(result.headers.get("Content-Length"))>MAX_BYTES)
        throw Error("资讯来源暂不可用");
      const stream=result.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
      let text="",size=0;
      while(true) {
        const {value,done}=await stream.read();
        if(done)break;
        size+=value.byteLength;
        if(size>MAX_BYTES){controller.abort();throw Error("资讯数据过大");}
        text+=decoder.decode(value,{stream:true});
      }
      return (text+decoder.decode()).trim();
    } finally {clearTimeout(timer);}
  }

  async function articles(stock,keyword) {
    const params={uid:"",keyword,type:["cmsArticleWebOld"],client:"web",clientType:"web",clientVersion:"1.0",
      param:{cmsArticleWebOld:{searchScope:"title",sort:"time",pageIndex:1,pageSize:50,preTag:"<em>",postTag:"</em>"}}};
    const text=await read(SEARCH+"?cb=callback&param="+encodeURIComponent(JSON.stringify(params)));
    // Exactly one predefined wrapper around strict JSON. No script tag, JSONP execution or eval.
    const wrapped=/^callback\(([\s\S]+)\);?$/.exec(text);
    if(!wrapped)throw Error("资讯格式不符");
    const data=JSON.parse(wrapped[1]), items=data?.result?.cmsArticleWebOld;
    if(data?.code!==0 || !Array.isArray(items))throw Error("资讯格式不符");
    const stories=[];
    for(const item of items.slice(0,50)){
      const title=clean(item?.title);
      if(!title||!stock.matches(title))continue;
      const link=item.url, match=typeof link==="string" && LINK.exec(link);
      if(!match || match[1]!==item.code)continue;
      const published_at=published(item.date);
      if(!published_at)continue;
      const source=clean(item.mediaName,1,65);
      if(item.mediaName && !source)continue;
      stories.push({symbol:stock.symbol,title,link,published_at,publisher:source?"东方财富 · "+source:"东方财富"});
    }
    return stories;
  }

  async function notices(stock) {
    const url=NOTICES+"?sr=-1&page_size=30&page_index=1&ann_type=A&stock_list="+stock.symbol;
    const data=JSON.parse(await read(url));
    if(data?.success!==1 || !Array.isArray(data.data?.list))throw Error("公告格式不符");
    const stories=[];
    for(const row of data.data.list.slice(0,30)){
      if(!Array.isArray(row?.codes)||!row.codes.some(code=>code?.stock_code===stock.symbol &&
        (!stock.labels.size||stock.labels.has(clean(code.short_name,2,90).normalize("NFKC")))))continue;
      if(typeof row.art_code!=="string"||!/^AN\d{16,20}$/.test(row.art_code))continue;
      const title=clean(row.title_ch || row.title);
      if(!title || !HAN.test(title))continue;
      let stamp=row.display_time || row.notice_date;
      if(!row.display_time && typeof stamp==="string" && /^\d{4}-\d\d-\d\d(?: 00:00:00)?$/.test(stamp))
        stamp=stamp.slice(0,10)+" 23:59:59";
      const published_at=published(stamp);
      if(!published_at)continue;
      const link="https://data.eastmoney.com/notices/detail/"+stock.symbol+"/"+row.art_code+".html";
      stories.push({symbol:stock.symbol,title,link,published_at,publisher:"东方财富 · 公司公告"});
    }
    return stories;
  }

  async function fetchHeadlines(security) {
    const stock=issuer(security);
    const tasks=stock.keywords.map(keyword=>articles(stock,keyword));
    if(stock.isCN)tasks.push(notices(stock));
    const settled=await Promise.allSettled(tasks);
    if(settled.every(result=>result.status==="rejected"))throw Error("暂时无法读取该证券资讯。请稍后重试。");
    const now=Date.now(),result=[],titles=new Set(),urls=new Set();
    const rows=settled.flatMap(r=>r.status==="fulfilled"?r.value:[]);
    rows.sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at));
    for(const row of rows){
      const age=now-Date.parse(row.published_at);
      const key=row.title.normalize("NFKC").replace(/\s/g,"").toLowerCase();
      if(age<0 || age>AGE || titles.has(key) || urls.has(row.link))continue;
      result.push(row);
      urls.add(row.link);titles.add(key);
      if(result.length>=30)break;
    }
    return result;
  }

  const api = Object.freeze({fetch:fetchHeadlines});
  if(typeof window!=="undefined")window.Headlines=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})();
