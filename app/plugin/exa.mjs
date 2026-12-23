import {SearchFailure,clean} from './router.mjs';
const endpoint='https://mcp.exa.ai/mcp?tools=web_search_exa,web_search_advanced_exa';
const quota=/(?:too many requests|rate[ _-]?limit|exceed(?:ed)? (?:the |your )?(?:free )?(?:daily )?limit|quota|daily limit|credits? (?:exhausted|depleted)|\b429\b|限流|额度.*(?:用完|耗尽))/i;
const failed=(s,wait)=>new SearchFailure(quota.test(s)?'quota':'unavailable',wait);
export function unpack(r){
 const parts=(r?.content??[]).filter(x=>x.type==='text').map(x=>x.text);
 if(r?.isError)throw failed(parts.join(' '));
 if(Array.isArray(r?.structuredContent?.results))return r.structuredContent.results;
 const rows=[];
 for(const text of parts){
  if(!text?.trim())continue;
  if(/^\s*[{[]/.test(text)){
   let data;
   try{data=JSON.parse(text)}catch{}
   if(data?.error)throw failed(JSON.stringify(data.error));
   if(Array.isArray(data?.results)){rows.push(...data.results);continue}
   if(Array.isArray(data)){rows.push(...data);continue}
  }
  const plain=text.replaceAll('\r','');
  if(!/^Title:/m.test(plain)&&quota.test(plain.slice(0,800)))throw new SearchFailure('quota');
  for(const record of plain.split(/(?=^Title: )/m)){
   if(!record.startsWith('Title:'))continue;
   const url=record.match(/^URL:\s*(https?:\/\/[^\s<>]+)/m)?.[1];
   const title=record.slice(6).split('\n',1)[0].trim();
   if(!url||!title)continue;
   const publishedAt=record.match(/^Published:[ \t]*([^\n]+)/m)?.[1];
   const summary=record.split(/^(?:Highlights?|Text|Summary|Content):[ \t]*/m).slice(1).join(' ').replace(/---\s*$/,'');
   rows.push({url,title,publishedAt,summary:clean(summary,1200)});
  }
 }
 return rows;
}
async function payload(res){
 let size=0;
 const chunks=[];
 for await(const chunk of res.body){
  size+=chunk.length;
  if(size>8*1024*1024)throw new SearchFailure('unavailable');
  chunks.push(chunk)
 }
 return Buffer.concat(chunks).toString('utf8').trim();
}
export function makeExa(send=globalThis.fetch){
 return async (args,advanced,parent,timeoutMs=15500)=>{
  const deadline=AbortSignal.timeout(timeoutMs);
  const signal=parent?AbortSignal.any([parent,deadline]):deadline;
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
  async function rpc(id,method,params){
   const r=await send(endpoint,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params}),signal,redirect:'error'});
   if(r.headers.has('mcp-session-id'))headers['mcp-session-id']=r.headers.get('mcp-session-id');
   if(!r.ok){
    const after=r.headers.get('retry-after');
    const ms=after?(/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-Date.now()):0;
    if(r.status===429||r.status===402){await r.body?.cancel();throw new SearchFailure('quota',ms)}
    throw failed(r.body?await payload(r):'',ms)
   }
   if(!r.body)return;
   const raw=await payload(r);
   if(id===undefined)return;
   const packets=raw.startsWith('{')?[raw]:raw.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).filter(l=>l[0]==='{');
   for(const p of packets){
    const json=JSON.parse(p);
    if(json.id!==id)continue;
    if(json.error)throw failed(JSON.stringify(json.error));
    return json.result
   }
   throw failed(raw.slice(0,420));
  }
  try{
   const hello=await rpc(1,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'dsh-local-web-router',version:'1.0.0'}});
   headers['mcp-protocol-version']=hello.protocolVersion;
   await rpc(undefined,'notifications/initialized',{});
   const a=advanced?{enableHighlights:true,highlightsMaxCharacters:1000,textMaxCharacters:1250,...args}:{query:args.query,numResults:args.numResults,objective:args.objective||'Find authoritative, directly relevant original pages for this search and return their source URLs.'};
   const r=await rpc(2,'tools/call',{name:advanced?'web_search_advanced_exa':'web_search_exa',arguments:a});
   return unpack(r);
  }catch(e){parent?.throwIfAborted(); if(e instanceof SearchFailure)throw e;throw new SearchFailure('unavailable')}
 };
}

