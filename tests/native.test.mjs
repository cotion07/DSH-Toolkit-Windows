import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {layout,nativeUrl,matchListeners,serverEnvironment} from '../app/native.mjs';
import {deployment,liveGate} from '../app/options.mjs';
import {provision,validatePlan} from '../app/gateway.mjs';
import {makeProviders,ids} from '../app/chat.mjs';
import {mapping} from '../app/priority/gateway.mjs';
import {decide} from '../app/priority/route.mjs';
const local=layout(join(tmpdir(),'local-test'));
test('native gateway only trusts its own loopback processes and ports',()=>{
 const rows=Object.values(local.servers).map(({exe,port},i)=>({exe,port,address:'127.0.0.1',pid:i+1}));
 assert.deepEqual(matchListeners(local,rows),{gateway:1,postgres:2,redis:3});
 assert.deepEqual(matchListeners(local,[]),{});
 for(const row of rows){
  for(const patch of [{exe:join(tmpdir(),'another.exe')},{address:'0.0.0.0'},{pid:0}]){
   assert.throws(()=>matchListeners(local,[{...row,...patch}]));
  }
  assert.throws(()=>matchListeners(local,[row,row]));
 }
 const env=serverEnvironment({...local,env:{}});
 assert.deepEqual([env.DATABASE_PORT,env.REDIS_PORT,env.SERVER_PORT],['15432','16379','18090']);
 assert.ok([env.SERVER_HOST,env.REDIS_HOST,env.DATABASE_HOST].every(x=>x==='127.0.0.1'));
 assert.equal(env.GATEWAY_OPENAI_WS_STICKY_SESSION_TTL_SECONDS,'3600');
});
test('deployment selection preserves existing Docker installs and rejects ambiguous data',()=>{
 const dir=mkdtempSync(join(tmpdir(),'DSH selected-'));
 try{
  assert.equal(deployment(dir),null);
  for(const name of ['stack','native']){
   mkdirSync(join(dir,name));
   writeFileSync(join(dir,name,'admin.env'),'mock');
   if(name==='stack')assert.equal(deployment(dir),'docker');
  }
  assert.throws(()=>deployment(dir));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test('native provisioning, credit mapping, automatic and manual routing',async()=>{
 const base=tmpdir(),info={native:true,suffix:'test',email:'example@example.invalid'};
 const lines=[0,1].map(i=>({apiKey:randomUUID(),cockpit:'workbuddy_ai_mock'+i,baseUrl:'http://127.0.0.1:'+(18191+i)+'/v1'}));
 const accounts=[],groups=[],keys=[];
 const api=async(path,body)=>{
  if(path==='/admin/groups/all')return groups;
  if(path==='/admin/groups'){const g={id:groups.length+1,...body};groups.push(g);return g}
  if(path.startsWith('/admin/users?'))return {items:[{id:1,email:info.email,role:'admin',balance:100}]};
  if(path.startsWith('/admin/accounts?'))return {items:accounts};
  if(path.startsWith('/keys?'))return {items:keys};
  if(path==='/admin/accounts'){const a={id:accounts.length+1,...body};accounts.push(a);return a}
  if(path==='/keys'){const k={key:'sk-'+randomUUID(),...body};keys.push(k);return k}
  throw Error('Unexpected API');
 };
 const cfg=await provision(api,info,lines,base);
 const {plan}=cfg;
 assert.deepEqual(await provision(api,info,lines,base),cfg);
 assert.equal(plan.gatewayUrl,nativeUrl);
 assert.equal(plan.gatewayExe,layout(base).gatewayExe);
 assert.equal(plan.adminFile,layout(base).adminFile);
 assert.equal(mapping(plan).stack,false);
 assert.equal(mapping(plan).bySlot.B.bridgeUrl,lines[1].baseUrl);
 assert.throws(()=>validatePlan({...cfg,plan:{...plan,stack:true}}));
 assert.equal(accounts[0].credentials.base_url,lines[0].baseUrl);
 assert.deepEqual(accounts.map(a=>a.group_ids),[[1,2],[1,3]]);
 const x=makeProviders(plan);
 assert.deepEqual(x[ids.auto].models[0].input,['text']);
 assert.equal(x[ids.auto].compat.promptCacheKeyMode,'enabled');
 assert.equal(x[ids.B].compat,undefined);
 const now=Date.now();
 const {decision}=decide(null,{A:{points:92,atMs:now},B:{points:211,atMs:now}},now);
 assert.equal(decision.preferred,'B');
 const hits=[0,0];
 const table=['A','B','auto','auto'];
 const bridge={counts:async()=>[...hits]};
 await liveGate(cfg,bridge,base,async(url,init)=>{
  const k=table.shift();
  assert.equal(url,nativeUrl+'/v1/chat/completions');
  assert.equal(init.headers.Authorization,'Bearer '+cfg.keys[k]);
  hits[k==='A'?0:1]++;
  return Response.json({choices:[{message:{content:'OK'}}]});
 });
 assert.deepEqual(hits,[1,3]);
});
