import assert from 'node:assert/strict';
import {choose,createRouter,validSources,SearchFailure} from '../app/plugin/router.mjs';
import {unpack,makeExa} from '../app/plugin/exa.mjs';
import {sourceRows,readTrial} from '../app/plugin/workbuddy.mjs';
const tests=[
 ['Python pathlib documentation','','exa'],['OpenAI press release','帮我看看海外媒体的报道，中文回答','exa'],
 ['美国商务部最新公告','','exa'],['AI 进展','帮我查海外资料','exa'],['世界卫生组织英文官网','','exa'],
 ['2026年春节放假安排','','wb'],['DeepSeek 中文文档','','wb'],['LangChain news','请看中文资料','wb'],
 ['OpenAI reviews','请用 WorkBuddy AI 国际版查询','wb'],['English sources','请直接调用WorkBuddy AI','wb'],
 ['Hubble telescope','Use WorkBuddy AI for NASA','wb'],['workbuddy ai pricing','','exa'],
 ['英国经济报告','WorkBuddy AI 搜索这个','wb'],['[wb] nasa homepage','','wb'],['上海天气','不要用 WorkBuddy AI','exa'],
 ['日本語の資料','','exa'],['武汉最新地铁线路','只用 Exa 搜','exa'],['GitHub documentation','请查询，最后用中文回答','exa'],
 ['国务院 假期','请帮我查中国政府网','wb'],['中文译本','请帮我查英文网站','exa'],
 ['zh','Search Chinese sources','wb'],['新闻','用WorkBuddy查海外官网','wb'],['华为年报','用 Exa 搜索','exa'],
 ['Python latest 英文版','请查询英文原文','exa'],['workbuddy ai changelog','What is WorkBuddy AI?','exa'],
 ['AI applications','查找国内资料','wb'],['今年气候报告','查国外报道','exa'],['中文公众号','调用我的 WorkBuddy AI','wb'],
 ['Intl','WorkBuddy AI: find this','wb'],['site:gov.cn China 2026 holidays','','wb'],['法国政府官方发布','','exa'],
 ['欧洲市场','workbuddy search for this','wb']
];
const checks=[];
for(const [q,p,want] of tests){const d=choose(q,p);if(d.engine!==want)checks.push({q,p,want,d})}
console.log('Language and overrides',tests.length,'mismatches',checks);
const good={url:'https://example.org/page',title:'Public resource',summary:'Text.'};
assert.equal(validSources([good,good,{url:'not a url'},{url:'http://127.0.0.1/'},{url:'https://example.org/blocked',title:'Access denied'},{url:'javascript:alert(1)'}]).length,1);
assert.equal(validSources([good],{includeDomains:['notexample.org']}).length,0);
const wb=async()=>({sources:[good],usage:{creditStatus:'known',credits:0.3}});
const run=async(exa,query='Example',no='')=>createRouter({exa,workbuddy:wb})({query,question:no});
const mock=(third)=>makeExa(async(_,init)=>{
 const {id}=JSON.parse(init.body);
 if(id===1)return Response.json({id,result:{protocolVersion:'2025-06-18'}});
 if(id===undefined)return new Response(null,{status:202});
 return third(id);
});
const tests2=[
 [()=>new Response('limit',{status:429}),'受限'],
 [id=>Response.json({id,error:{code:429,message:'rate limit'}}),'受限'],
 [id=>Response.json({id,result:{isError:true,content:[{type:'text',text:'Exa quota exceeded'}]}}),'受限'],
 [id=>Response.json({id,result:{content:[{type:'text',text:"You've hit Exa's free MCP rate limit. https://dashboard.exa.ai/"}]}}),'受限'],
 [id=>Response.json({id,result:{content:[{type:'text',text:'No search results found.'}]}}),'无有效'],
 [id=>Response.json({id,result:{structuredContent:{results:[]}}}),'无有效'],
 [id=>Response.json({id,result:{content:[{type:'text',text:'Title: Denied\nURL: javascript:foo'}]}}),'无有效'],
 [id=>Response.json({id,result:{content:[{type:'text',text:'Title: Just a moment...\nURL: https://example.org/error'}]}}),'无有效'],
 [()=>new Response('oops',{status:503}),'不可用'],
 [id=>Response.json({id,result:{content:[{type:'text',text:'Title: Example\nURL: https://example.org/a\nHighlights: This is a page'}]}}),'Exa 普通搜索'],
 [id=>Response.json({id,result:{content:[{type:'text',text:JSON.stringify({results:[good]})}]}}),'Exa 普通搜索']
];
for (const [reply,match] of tests2){const data=await run(mock(reply));assert.ok(data.content.includes(match),data.content);assert.equal(data.sources.length,1)}
let time=0,exaCalls=0,wbCalls=0;
const router=createRouter({exa:async()=>{exaCalls++;if(exaCalls===1)throw new SearchFailure('quota',3000);return [good]},workbuddy:async()=>{wbCalls++;return wb()},now:()=>time});
await router({query:'a'});
await router({query:'b'});
assert.deepEqual([exaCalls,wbCalls],[1,2]);
time+=3500;
await router({query:'c'});assert.deepEqual([exaCalls,wbCalls],[2,2]);
const explicit=await router({query:'OpenAI',force:true});assert.ok(explicit.content.startsWith('WorkBuddy'));
const stop=new AbortController();stop.abort();
await assert.rejects(router({query:'取消',signal:stop.signal}),e=>e.name==='AbortError');
const only=await run(async()=>[],'hello','不要用 WorkBuddy AI');
assert.equal(only.sources.length,0);
const missed=await createRouter({exa:async()=>[good],workbuddy:async()=>({sources:[{url:'https://docs.python.org/a'}]})})({query:'Python',options:{includeDomains:['docs.python.org']},advanced:true});
assert.ok(missed.content.includes('无有效'));
const data=await Promise.all([router({query:'中文'}),router({query:'中文'})]);assert.equal(wbCalls,4);
assert.throws(()=>readTrial('{"type":"result","result":"https://docs.python.org"}'),/工具记录/);
assert.ok(sourceRows('[Python](https://docs.python.org/3/)')[0]?.url==='https://docs.python.org/3/');
assert.equal(checks.length,0);
console.log('PASS',tests2.length,'HTTP and MCP cases, deduplication, cooling, recovery, explicit, criteria, cancellation and verification');

