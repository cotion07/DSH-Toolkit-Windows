import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {descriptor,belongs} from '../app/stack.mjs';
import {provision,confirmLines,model,validatePlan} from '../app/gateway.mjs';
import {liveGate} from '../app/options.mjs';
const key=()=>'sk-'+randomUUID();
const info={email:'local@example.invalid',suffix:'example1'};
const links=[0,1].map(i=>({apiKey:key(),cockpit:'workbuddy_ai_test'+i,baseUrl:'http://host.docker.internal:'+(18191+i)+'/v1'}));
const db=()=>{
 const groups=[],accounts=[],keys=[],user={...info,role:'admin',id:51,balance:0};
 const api=async(path,data)=>{
  if(path==='/admin/groups/all')return groups;
  if(path==='/admin/groups'){groups.push({...data,id:groups.length+1});return groups.at(-1)}
  if(path==='/admin/accounts'){accounts.push({...data,id:accounts.length+1});return accounts.at(-1)}
  if(path==='/keys'){keys.push({...data,key:key()});return keys.at(-1)}
  if(path.startsWith('/admin/users?'))return {items:[user]};
  if(path==='/admin/users/51/balance'){user.balance+=data.balance;return {}}
  if(path.startsWith('/admin/accounts?'))return {items:accounts};
  if(path.startsWith('/keys?'))return {items:keys};
  throw Error('Unexpected API');
 };
 return {api,groups,accounts,keys,user};
};
test('compose scopes all listeners, checks ownership and rejects tampering',()=>{
 const base=mkdtempSync(join(tmpdir(),'DSH compose-'));
 try{
  const d=descriptor(base,true),s=d.spec.services;
  assert.equal(s.redis.ports,undefined);
  assert.equal(s.postgres.ports,undefined);
  assert.deepEqual(s.sub2api.ports,['127.0.0.1:18090:8080']);
  assert.equal(descriptor(base,true).id,d.id);
  const bind={'8080/tcp':[{HostIp:'127.0.0.1',HostPort:'18090'}]};
  const x={image:s.sub2api.image,name:'/'+s.sub2api.container_name,labels:{...s.sub2api.labels,'com.docker.compose.project':d.project,'com.docker.compose.service':'sub2api','com.docker.compose.project.working_dir':d.dir,'com.docker.compose.project.config_files':d.file},running:true,healthy:'healthy',binding:bind,ports:bind};
  assert.equal(belongs(d,'sub2api',x,true),true);
  assert.equal(belongs(d,'sub2api',{...x,labels:{}},true),false);
  bind['8080/tcp'][0].HostIp='0.0.0.0';
  assert.equal(belongs(d,'sub2api',x,true),false);
  const pw=readFileSync(d.adminFile,'utf8').match(/^ADMIN_PASSWORD=(.+)$/m)[1];
  assert.ok(!readFileSync(d.file,'utf8').includes(pw));
  writeFileSync(d.file,'{}');
  assert.throws(()=>descriptor(base,true));
 }finally{rmSync(base,{recursive:true,force:true})}
});
test('dedicated stack creates 3 groups, 2 upstreams and 3 unique keys, retries are idempotent',async()=>{
 const x=db();
 const cfg=await provision(x.api,info,links,tmpdir());
 assert.deepEqual(await provision(x.api,info,links,tmpdir()),cfg);
 assert.deepEqual([x.groups.length,x.accounts.length,x.keys.length,x.user.balance],[3,2,3,1000]);
 assert.deepEqual(x.accounts.map(a=>a.group_ids),[[1,2],[1,3]]);
 assert.deepEqual(x.accounts.map(a=>a.priority),[0,0]);
 const calls=[];
 await confirmLines(cfg,async(url,init)=>{calls.push(init.headers.Authorization);return Response.json({data:[{id:model}]})});
 assert.equal(new Set(calls).size,3);
 await assert.rejects(()=>confirmLines(cfg,async()=>Response.json({data:[]})));
 assert.throws(()=>validatePlan({...cfg,plan:{...cfg.plan,gatewayUrl:'http://example.org:18090'}}));
 await assert.rejects(()=>provision(x.api,info,[links[0],links[0]],tmpdir()));
 x.accounts[0].group_ids.push(99);
 await assert.rejects(()=>provision(x.api,info,links,tmpdir()));
});
test('target preflight requires both solo routes and two matching automatic requests',async()=>{
 const cfg=await provision(db().api,info,links,tmpdir());
 for(const seq of [[0,1,1,1],[0,1,0,1],[1,0,0,0]]){
  const hits=[0,0],ids=[];
  let i=0;
  const run=()=>liveGate(cfg,{counts:async()=>[...hits]},'',async(_,init)=>{
   const data=JSON.parse(init.body);
   ids.push(data.prompt_cache_key);
   hits[seq[i++]]++;
   return Response.json({choices:[{message:{content:'OK'}}]});
  });
  if(!seq[0]&&seq[2]===seq[3]){await run();assert.ok(ids[2]&&ids[2]===ids[3]&&!ids[0]&&!ids[1])}
  else await assert.rejects(run);
 }
});
