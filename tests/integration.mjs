import {manager} from '../app/manage.mjs';
import {setupRuntime,installChat,removeChat,localChat,chatState,creditLayer,worker,ids,withCredentials} from '../app/chat.mjs';
import {model} from '../app/gateway.mjs';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const home=process.env.DSH_HOME=mkdtempSync(join(tmpdir(),'DSH QA 中文-'));
const d=join(home,'profiles/desktop');
const req=createRequire(join(process.env.DSH_KIT_APP,'package.json'));
const load=n=>import(pathToFileURL(req.resolve('@deepseek-ai/'+n)));
const {Context}=await load('cordis');
const llm=await load('dsh-llm');
const pi=await load('dsh-llm-pi-ai');
const ctx=new Context();
const originalFetch=globalThis.fetch;
const attach=async(p,opts={})=>{const task=ctx.plugin(p,opts);await task.await()};
try{
 mkdirSync(d,{recursive:true});
 writeFileSync(join(d,'package.json'),JSON.stringify({name:'isolated-desktop-tests',dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','@deepseek-ai/dsh-desktop-host']}}}));
 writeFileSync(join(d,'cordis.patch.yml'),'# local test\n- id: web\n  name: "@deepseek-ai/dsh-web"\n  config: {fetchProvider: redirect-aware-fetch}\n- id: llm-pi-ai\n  name: "@deepseek-ai/dsh-llm-pi-ai"\n  config: {providers: {existing-route: {displayName: original}}}\n');
 const m=await manager();
 assert.equal(m.home,home);
 const orig=m.inspect().raw;
 const keys=Object.fromEntries(['auto','A','B'].map(k=>[k,'sk-'+randomUUID()]));
 const plan={gatewayUrl:'http://127.0.0.1:18090',stack:true,group:3,bySlot:{A:{id:1,solo:1,bridgeUrl:'http://host.docker.internal:18191/v1'},B:{id:2,solo:2,bridgeUrl:'http://host.docker.internal:18192/v1'}}};
 await withCredentials(m,async svc=>svc.set('TEST_RETAIN','preserve-me'));
 await m.install('exa');
 await installChat(m,{keys,plan},true);
 const cfg=await localChat(m);
 assert.deepEqual(cfg.keys,keys);
 assert.ok(!Object.values(keys).some(k=>m.inspect().raw.includes(k)));
 setupRuntime(m,true);
 creditLayer(m,true);
 assert.equal((await worker(m,'status')).status,'status');
 assert.ok(m.inspect().active&&chatState(m).chat&&chatState(m).control);
 assert.equal(m.inspect().web.config.fetchProvider,'redirect-aware-fetch');
 const {providers}=chatState(m);
 assert.equal(providers['existing-route'].displayName,'original');
 await attach((await load('dsh-credentials-local')).default,{dshHome:home,watch:false});
 await attach(llm.default);
 await attach(pi,{providers:Object.fromEntries(Object.values(ids).map(k=>[k,providers[k]]))});
 let pending;
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body);
  assert.equal(String(url),plan.gatewayUrl+'/v1/chat/completions');
  assert.equal(body.prompt_cache_key,pending.role==='auto'?pending.id:undefined);
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+keys[pending.role]);
  pending.n++;
  const frame={id:'local',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta:{role:'assistant',content:'OK'},finish_reason:'stop'}]};
  return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
 };
 const sid=randomUUID();
 for(const [role,id] of [['auto',sid],['auto',randomUUID()],['auto',sid],['A',sid],['B',sid]]){
  pending={role,id,n:0};
  const user=llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'OK'}]});
  let txt='';
  for await(const item of ctx.llm.stream({provider:ids[role],model,messages:[user],sessionId:id,maxTokens:25,signal:AbortSignal.timeout(6000)})){
   if(item.type==='text-delta')txt+=item.text;
  }
  assert.equal(txt,'OK');assert.equal(pending.n,1);
 }
 console.log('PASS DSH native adapter / 5 simulated HTTP requests / automatic and manual credentials + affinity');
 m.disable();
 assert.ok(chatState(m).control&&chatState(m).chat&&!m.inspect().active);
 await assert.rejects(()=>removeChat(m));
 creditLayer(m,false);
 await removeChat(m);
 assert.equal(m.inspect().raw,orig);
 await withCredentials(m,async svc=>{
  assert.equal((await svc.resolve('TEST_RETAIN')).value,'preserve-me');
  for(const k of ['AUTO','A','B'])assert.equal((await svc.resolve('DSHTOOLKIT_WB_'+k))?.value,undefined);
 });
 await installChat(m,{keys,plan},false);
 await m.install('dual','1'.repeat(64));
 await removeChat(m);
 assert.equal(m.inspect().active,true);
 m.disable();
 assert.equal(m.inspect().raw,orig);
 console.log('PASS both install orders, independent removal, preserve model + reader + other credentials');
}finally{
 globalThis.fetch=originalFetch;
 await ctx.dispose?.();
 rmSync(home,{recursive:true,force:true,maxRetries:2});
}
