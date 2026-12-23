import {isIP} from 'node:net';
import {domainToASCII} from 'node:url';

export function clean(s,n=700){return typeof s==='string'?s.replace(/\s+/gu,' ').trim().slice(0,n):''}
export function checkedURL(input){
 try{
  if(typeof input!=='string'||input.length>2600||/[\x00-\x20<>]/.test(input))return;
  const url=new URL(input);
  const host=url.hostname.replace(/\.$/,'');
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||!host.includes('.')||isIP(host)||host.includes(':')||/(^|\.)(localhost|local|internal|invalid|example|test|onion)$/i.test(host))return;
  return url.href;
 }catch{}
}
function domainMatch(url,spec){
 try{
 const scope=new URL('https://'+String(spec).trim().replace(/^https?:\/\//i,'').replace(/^\*\./,''));
 const domain=domainToASCII(scope.hostname);
 return !!domain && (url.hostname===domain||url.hostname.endsWith('.'+domain))&&url.pathname.startsWith(scope.pathname);
 }catch{return false}
}
export function validSources(rows,options={}){
 const map=new Map();
 const scope=options.includeDomains?.length?options.includeDomains:[];
 const block=options.excludeDomains??[];
 for(const item of rows){
  const href=checkedURL(item?.url);
  if(!href)continue;
  const url=new URL(href);
  if(scope.length&&!scope.some(d=>domainMatch(url,d)))continue;
  if(block.some(d=>domainMatch(url,d)))continue;
  if(/^(?:www\.)?(?:google\.com|bing\.com|baidu\.com|duckduckgo\.com|sogou\.com)$/.test(url.hostname)&&/^\/(?:s|search|url)?\/?$/.test(url.pathname))continue;
  const title=clean(item.title,220);
  const summary=clean(item.summary||item.snippet||item.text||item.highlights?.join?.(' '),1000);
  if(/^(?:403 forbidden|404 (?:not found|error)|access denied|page not found|robot check|captcha|just a moment\.*|页面不存在|访问被拒绝|安全验证|请完成验证)(?:\s*[-|—].*)?$/i.test(title))continue;
  const date=item.publishedAt??item.publishedDate;
  const publishedAt=typeof date==='string'&&/^\d{4}-\d\d-\d\d/.test(date)&&Number.isFinite(Date.parse(date))?date:undefined;
  if(publishedAt&&((options.startPublishedDate&&publishedAt.slice(0,10)<options.startPublishedDate.slice(0,10))||(options.endPublishedDate&&publishedAt.slice(0,10)>options.endPublishedDate.slice(0,10))))continue;
  const key=href.split('#')[0].replace(/\/$/,'');
  if(map.has(key))continue;
  map.set(key,{url:href,...title?{title}:{},...summary?{summary,snippet:summary.slice(0,230)}:{},...publishedAt?{publishedAt}:{}});
 }
 return [...map.values()];
}
const wb='(?:work[\\s_-]*buddy(?:[\\s_-]*ai)?|workbuddy_search|腾讯代搜)';
const requestWB=new RegExp('(?:用|通过|调用|使用|改用|让|请|走|切到|选择|指定|换成|换到|转到|要求|via\\b|with\\b|using\\b|use\\b|ask\\b|call\\b|switch to\\b)\\s*(?:一下|我的|一下我的|the )?\\s*'+wb+'|'+wb+'\\s*(?:国际版)?\\s*(?:来|帮我|帮忙|给我|再|去|一下|直接|重新|代为|进行)*\\s*(?:搜|查找|查一下|检索|代搜|联网查询|查询一下|查(?:查|下)|search\\b)|^\\s*'+wb+'\\s*[:：]','i');
const refuseWB=new RegExp('(?:不(?:要|许|能|必|需要)?|禁止|别|勿|拒绝|无需|避免|don.t |do not |never |without )\\s*(?:再|去|通过|调用|使用|用|让|走|use |using )*\\s*'+wb,'i');
const wantsExa=/(?:用|调用|通过|让|走|via |use |using )\s*exa\b|\bexa\s*(?:搜|查)|^\s*exa\s*[:：]/i;
const forbidExa=new RegExp('(?:不(?:要|许|能|必|需要)?|禁止|别|勿|拒绝|无需|避免)\\s*(?:再|去|通过|调用|使用|用|让|走|切换到|回退到|转到|改用|切到)*\\s*exa\\b|(?:仅用|只用|只允许|只能用|仅限|只使用|仅使用|只能使用|只调用|仅调用)\\s*'+wb+'|\\b(?:do not|don.t|never|without|no)\\s+(?:(?:use|using|fall back to|switch to)\\s+)?exa\\b|\\bonly\\s+(?:use\\s+)?'+wb+'\\b|\\b'+wb+'\\s+only\\b','i');
const globalSource=/(?:海外|国外|境外|外网|外文|英文|英语|国际|全球|美[国國]|英国|日本|德国|欧洲|加拿大|澳大利亚|法[国國]|韩国|北美|新加坡|印度)(?:版)?(?:的)?(?:[^\n，。；！？]{0,9})?(?:资料|信息|网站|站点|官网|官方|来源|原文|新闻|媒体|报道|文档|论文|市场|研究|资讯|搜索|网页|论坛|公告|数据|政策|法规|博文|社交平台|消息)|(?:搜|查|找|看|仅限|只要|只用|检索|针对)[^，。；！？\n]{0,8}\s*(?:海外|国外|境外|外网|外文|英文|英语|全球|国际(?:站|来源|媒体))|\b(?:overseas|english[ -]language sources|english sources|foreign websites?)\b/i;
const chineseSource=/(?:简体中文|繁体中文|中文|中国大陆|国内|境内|大陆)(?:的)?(?:资料|信息|站|网页|网站|来源|原文|新闻|媒体|报道|文档|论坛|公告|搜索|结果|页面|版)|(?:查|找|搜|仅限|只要|优先|检索)(?:一下|找|索|询|看|下)?\s*(?:国内|中文|中国大陆)|\b(?:chinese[ -]language|chinese sources|chinese websites)\b/i;
export function choose(query,question='',force=false,options={}){
 const instruction=question.slice(0,4000).normalize('NFKC');
 const q=query.trim().normalize('NFKC');
 const noWB=refuseWB.test(instruction)||refuseWB.test(q)||/(?:仅用|只用|只允许|只能用|仅限|只使用)\s*exa\b|仅使用\s*exa\b|只能使用\s*exa\b|\b(?:only (?:use )?exa|exa only)\b/i.test(instruction+' '+q);
 const noExa=forbidExa.test(instruction)||forbidExa.test(q);
 const pick=(engine,why)=>({engine,why,noWB,noExa});
 if(noWB&&noExa)throw Error('本次要求同时排除了两个搜索服务，未发起联网搜索。');
 if(noWB)return pick('exa','仅用 Exa');
 if(noExa)return pick('wb','仅用 WorkBuddy AI');
 if(force||requestWB.test(instruction)||requestWB.test(q)||/^\s*\[wb\]/i.test(q))return pick('wb','指定 WorkBuddy AI');
 if(wantsExa.test(instruction)||wantsExa.test(q)||/^\s*\[exa\]/i.test(q))return pick('exa','指定 Exa');
 const site=options.includeDomains?.[0]||q.match(/\bsite:([a-z0-9.-]+)/i)?.[1]||'';
 if(chineseSource.test(q))return pick('wb','中文来源');
 if(globalSource.test(q))return pick('exa','海外来源');
 if(chineseSource.test(instruction))return pick('wb','中文来源');
 if(globalSource.test(instruction))return pick('exa','海外来源');
 if(site&&/(\.cn|\.中国|\.tw|\.hk)(?:\/|$)/i.test(site))return pick('wb','中文站点');
 if(site&&/(\.gov|\.edu|\.us|\.uk|\.jp|\.de|\.au|\.fr|\.ca|\.eu|\.in|\.sg)(?:\/|$)/i.test(site))return pick('exa','海外站点');
 if(options.userLocation&&/^(CN|HK|TW|MO)$/i.test(options.userLocation))return pick('wb','中文地区');
 if(options.userLocation)return pick('exa','海外地区');
 if(/[\u3040-\u30ff\uac00-\ud7af]/u.test(q))return pick('exa','海外检索词');
 if(/(?:美国|英国|日本|欧洲|德国|法国|韩国|加拿大|澳大利亚|海外|境外|国外|全球|外网)/.test(q))return pick('exa','海外主题');
 return /\p{Script=Han}/u.test(q)?pick('wb','中文检索词'):pick('exa','非中文检索词');
}
const wbFailures=new Map([
 ['wb-credit','WorkBuddy AI 国际版积分不足'],
 ['wb-effort','WorkBuddy AI 当前模型不支持请求的推理强度'],
 ['wb-timeout','WorkBuddy AI 搜索超时'],
 ['wb-network','WorkBuddy AI 服务连接失败'],
 ['wb-unavailable','WorkBuddy AI 服务暂不可用'],
 ['wb-tool','WorkBuddy AI 的 WebSearch 执行失败'],
 ['wb-record','WorkBuddy AI 没有返回可验证的 WebSearch 工具记录'],
 ['wb-empty','WorkBuddy AI 没有符合条件的可核验网址']
]);
export class SearchFailure extends Error {
 constructor(kind,wait=0,usage){
  super(wbFailures.get(kind)??kind);this.kind=kind;this.wait=wait;
  if(usage?.creditStatus==='known'&&Number.isFinite(usage.credits))this.credits=usage.credits;
 }
}
export function createRouter({exa,workbuddy,now=Date.now,exaOnly=false}){
 let cooldown=0;
 const running=new Map();
 return async function route({query,question='',force=false,advanced=false,options={},signal}){
  if(typeof query!=='string'||!query.trim()||query.length>5000)throw Error('搜索词为空或超过 5000 字符');
  signal?.throwIfAborted();
  const pick=choose(query,question,force,options);
  if(exaOnly&&(pick.noExa||pick.why==='指定 WorkBuddy AI'))return {content:'当前为仅 Exa 模式，未发送本次查询。请先在安装工具中启用双引擎。',sources:[],truncated:false};
  const {engine,why,noWB,noExa}=exaOnly?{engine:'exa',why:'仅 Exa 模式',noWB:true,noExa:false}:pick;
  const q=query.trim().replace(/^(?:\[(?:wb|exa)\]|(?:workbuddy(?:\s*ai)?|exa)\s*[:：])\s*/i,'').trim();
  if(!q)throw Error('请输入搜索词');
  const count=Math.max(1,Math.min(100,Math.trunc(Number(options.numResults)||5)));
  const args={...options,query:q,numResults:count};
  function result(sources,info){return {content:info,sources:sources.slice(0,count),truncated:sources.length>count}}
  // DSH's built-in web search deadline is 30 s for the whole batch.
  // Reserve time for the other engine. Never relax the parent abort signal.
  let reason=why;
  const exaMs=noWB?15500:engine==='exa'?11500:9500;
  const wbMs=noExa?27000:engine==='wb'?18000:16000;
  async function tryExa(trigger){
   if(now()<cooldown)reason='Exa 限流冷却';
   else try{
    const data=await exa(args,advanced,signal,exaMs);
    signal?.throwIfAborted();
    const rows=validSources(data,options);
    if(rows.length&&pertinent(rows,q))return result(rows,'Exa '+(advanced?'高级搜索':'普通搜索')+'（'+trigger+'）');
    reason='Exa 无有效来源';
   }catch(e){
    signal?.throwIfAborted();
    if(!(e instanceof SearchFailure))throw e;
    if(e.kind==='quota')cooldown=now()+Math.max(1000,Math.min(e.wait||90000,86400000));
    reason=e.kind==='quota'?'Exa 额度或频率受限':e.kind==='empty'?'Exa 无有效来源':'Exa 暂不可用';
   }
  }
  if(engine==='exa'){
   const response=await tryExa(why);
   if(response)return response;
   if(noWB)return result([],reason+'。按要求未调用 WorkBuddy AI。');
  }
  signal?.throwIfAborted();
  const key=JSON.stringify([q,options.includeDomains,options.excludeDomains,options.startPublishedDate,options.endPublishedDate,options.userLocation]);
  let job=running.get(key);
  if(!job){
   job=Promise.resolve().then(()=>{signal?.throwIfAborted();return workbuddy(args,signal,wbMs)}).finally(()=>running.delete(key));
   running.set(key,job);
  }
  async function fallback(e){
   signal?.throwIfAborted();
   // Only classified provider failures can switch. Keep account, guard and cancellation errors fatal.
   if(!(e instanceof SearchFailure)||!wbFailures.has(e.kind))throw e;
   const cause=wbFailures.get(e.kind)+(Number.isFinite(e.credits)?'，CLI 上报 '+e.credits+' 积分':'');
   if(engine==='exa')return result([],reason+'，'+cause+'。未重复搜索。');
   if(noExa)return result([],cause+'。按要求未调用 Exa。');
   return await tryExa(cause+'，回退 Exa')??result([],cause+'，'+reason+'。未重复搜索。');
  }
  let reply;
  try{reply=await job}catch(e){return fallback(e)}
  const {sources,usage}=reply;
  signal?.throwIfAborted();
  const rows=validSources(sources,options);
  if(!rows.length)return fallback(new SearchFailure('wb-empty',0,usage));
  const cost=usage?.creditStatus==='known'&&Number.isFinite(usage.credits)?'，本轮 CLI 上报 '+usage.credits+' 积分':'，积分未完整上报';
  const hint=(advanced&&(options.startPublishedDate||options.endPublishedDate||options.userLocation||options.category||options.decisions||options.maxAgeHours!=null))?'。WorkBuddy 仅作普通搜索，请核对日期、地区等筛选条件':'';
  return result(rows,'WorkBuddy AI 国际版 · Lite（'+reason+cost+'）'+hint);
 }
}

// Reject a clearly unrelated English result set. Short, ambiguous and non-English queries
// keep semantic recall, while URL, challenge page and domain checks always apply.
function pertinent(rows,q){
 const plain=q.replace(/\b(?:site|lang|after|before|category):\S+/gi,'');
 if(/[^\x00-\x7f]/u.test(plain))return true;
 const generic=new Set('search find about what from this that latest recent news where when official website with help how does sources best reviews using please into more current information documentation'.split(' '));
 const keys=plain.toLowerCase().match(/[a-z][a-z0-9]{2,}/g)?.filter(s=>!generic.has(s))??[];
 if(!keys.length||!rows.some(r=>r.summary||r.title))return true;
 const words=rows.map(r=>[r.url,r.title,r.summary].join(' ')).join(' ').toLowerCase();
 if(/\p{Script=Han}/u.test(words))return true;
 return keys.some(k=>words.includes(k.length>5?k.slice(0,-1):k));
}
