import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRouter,SearchFailure} from '../app/plugin/router.mjs';
import {readTrial} from '../app/plugin/workbuddy.mjs';
const query='Python 安卓 平台 官方说明';
const link='https://github.com/python/cpython';
const record={title:'CPython',url:link};
const good=[record];
const failed=msg=>JSON.stringify({type:'result',is_error:true,result:msg});
const trial=(id='a',toolId='a',text=link,fail=false)=>[
 {type:'assistant',message:{content:[{type:'tool_use',name:'WebSearch',id,input:{mode:'lite'}}]}},
 {type:'user',message:{content:[{type:'tool_result',tool_use_id:toolId,content:text,is_error:fail}]}}
].map(x=>JSON.stringify(x)).join('\n');
const only=(engine,msg)=>msg.includes(engine);
function fixture(wb,ex=async()=>good,config={}){
 const calls=[],times=[];
 const route=createRouter({...config,exa:async (args,advanced,signal,ms)=>{
  calls.push('exa');times.push(ms);return ex(args,advanced,signal);
 },workbuddy:async(args,signal,ms)=>{
  calls.push('wb');times.push(ms);return wb(args,signal);
 }});
 return {route,calls,times};
}
for(const [why,wb,label] of [
 ['HTTP 400',()=>readTrial(failed('400 the reasoning effort value is not supported by the current model')),'推理强度'],
 ['missing record',()=>readTrial('{"type":"result","result":"https://fake.example.org/fake"}'),'工具记录'],
 ['missing id',()=>readTrial(trial(null,null)),'工具记录'],
 ['mismatched call',()=>readTrial(trial('a','b')),'工具记录'],
 ['empty',()=>readTrial(trial('a','a','no sources')),'可核验网址'],
 ['provider tool error',()=>readTrial(trial('a','a','tool error',true)),'执行失败'],
 ['CLI timeout',()=>{throw new SearchFailure('wb-timeout')},'超时'],
 ['connection',()=>readTrial(failed('network error ECONNRESET')),'连接失败'],
 ['quota',()=>readTrial(failed('insufficient credits')),'积分不足'],
 ['service',()=>readTrial(failed('server returned 503')),'暂不可用']
]){
 test(why+' switches once, permits only validated alternate sources',async()=>{
  const {route,calls,times}=fixture(wb);
  const r=await route({query});
  assert.deepEqual(calls,['wb','exa']);
  assert.ok(times[0]+times[1]<29000);
  assert.ok(only(label,r.content)&&only('回退 Exa',r.content));
  assert.deepEqual(r.sources.map(x=>x.url),[link]);
 });
}
test('both unavailable in either order do not loop and respect cache cooldown',async()=>{
 for(const q of [query,'public GitHub search']){
  const {route,calls,times}=fixture(()=>readTrial(''),()=>{throw new SearchFailure('quota',5000)});
  const r=await route({query:q});
  assert.ok(times[0]+times[1]<29000);
  assert.deepEqual(calls,q===query?['wb','exa']:['exa','wb']);
  assert.equal(r.sources.length,0);
  assert.match(r.content,/未重复/);
  const next=await route({query});
  assert.match(next.content,/冷却/);assert.equal(calls.length,3);
 }
});
test('explicit provider exclusions hold even on errors',async()=>{
 for(const question of ['只用 WorkBuddy AI','请不要用 Exa','only use WorkBuddy AI']){
  const {route,calls}=fixture(()=>readTrial(''));
  const r=await route({query,question});
  assert.deepEqual(calls,['wb']);assert.equal(r.sources.length,0);
 }
 for(const question of ['仅使用 Exa','只用Exa','only use Exa']){
  const {route,calls}=fixture(()=>assert.fail(),async()=>[]);
  await route({query,question});assert.deepEqual(calls,['exa']);
 }
 const f=fixture(()=>assert.fail(),async()=>[],{exaOnly:true});
 await f.route({query});assert.deepEqual(f.calls,['exa']);
});
test('account, permission, tool policy, cancellation and programming errors stay fatal',async()=>{
 for(const fn of [()=>readTrial(failed('not logged in')),()=>readTrial(failed('permission denied')),
  ()=>readTrial(trial().replace('WebSearch','FileRead')),()=>{throw Error('account mismatch')},
  ()=>{throw new SearchFailure('unknown')}]){
  const {route,calls}=fixture(fn);await assert.rejects(route({query}));assert.deepEqual(calls,['wb']);
 }
 const ctl=new AbortController();
 const {route,calls}=fixture(()=>{ctl.abort();throw new SearchFailure('wb-timeout')});
 await assert.rejects(route({query,signal:ctl.signal}),{name:'AbortError'});assert.deepEqual(calls,['wb']);
});
test('advanced fallback keeps filters and does not attribute query or link text to provider',async()=>{
 const {route,calls}=fixture(()=>readTrial(trial('a','a','https://www.python.org/x')),async(args,advanced)=>{
  assert.equal(advanced,true);assert.deepEqual(args.includeDomains,['github.com']);return [...good,{url:'https://wrong.example.org/'}];
 });
 const r=await route({query,advanced:true,options:{includeDomains:['github.com']}});
 assert.deepEqual(calls,['wb','exa']);assert.deepEqual(r.sources.map(x=>x.url),[link]);
 const success=fixture(()=>readTrial(trial('a','a','insufficient credits ECONNRESET\n'+link)));
 assert.equal((await success.route({query})).sources.length,1);assert.deepEqual(success.calls,['wb']);
});
