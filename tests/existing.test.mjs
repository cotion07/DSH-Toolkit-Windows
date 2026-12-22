import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {locateExisting,inspectExisting} from '../app/existing.mjs';
import {model} from '../app/gateway.mjs';

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'DSH 已有网关 '));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'app'));
 mkdirSync(join(root,'config'));
 writeFileSync(join(root,'app','sub2api.exe'),'placeholder');
 for(const f of ['deepseek-auto-api.json','deepseek-api.json','deepseek-imported-api.json'])writeFileSync(join(root,'config',f),'{}');
 return root;
}
function fake(version='0.2.29'){
 const calls=[];
 const cfg={plan:{gatewayUrl:'http://127.0.0.1:18001',group:1,bySlot:{
  A:{id:7,solo:2,bridgeUrl:'http://127.0.0.1:18191'},
  B:{id:8,solo:3,bridgeUrl:'http://127.0.0.1:18192'}
 }},keys:Object.fromEntries(['auto','A','B'].map(k=>[k,'sk-'+randomUUID()]))};
 const verify=async()=>{calls.push('verified');return cfg};
 const send=async(url,options)=>{
  assert.equal(options.redirect,'error');
  assert.equal(options.method??'GET','GET');
  if(url===cfg.plan.gatewayUrl+'/api/v1/settings/public'){
   assert.equal(options.headers,undefined);
   calls.push('public');
   return Response.json({code:0,data:{version}});
  }
  assert.equal(url,cfg.plan.gatewayUrl+'/v1/models');
  const role=Object.keys(cfg.keys).find(k=>'Bearer '+cfg.keys[k]===options.headers.Authorization);
  assert.ok(role);
  calls.push(role);
  return Response.json({data:[{id:model}]});
 };
 return {verify,send,calls,cfg};
}

test('external reuse requires a verified process, public stable version and all three model routes',async t=>{
 const path=fixture(t),options=fake('v0.2.31');
 const hit=await inspectExisting(path,options);
 assert.equal(hit.path,path);
 assert.equal(hit.version,'0.2.31');
 assert.equal(hit.compatible,true);
 assert.deepEqual(options.calls,['verified','public','auto','A','B']);
 assert.deepEqual(Object.keys(hit).sort(),['compatible','path','reason','version']);
 assert.ok(!Object.values(options.cfg.keys).some(key=>JSON.stringify(hit).includes(key)));
});
test('external discovery skips tool-managed services, duplicates, and nonlocal or relative paths',async t=>{
 const root=fixture(t),base=join(root,'tools'),old=join(root,'incomplete'),good=join(root,'running');
 const visited=[];
 const opts={dirs:[null,'relative','//network/share',join(base,'native','bin'),old,old],running:async()=>[good],inspect:async path=>{
  visited.push(path);
  return {path,version:null,compatible:path===good};
 }};
 assert.equal((await locateExisting(base,opts)).path,good);
 assert.deepEqual(visited,[old,good]);
 assert.equal((await locateExisting(base,{...opts,running:async()=>[]})).path,old);
 assert.equal(await locateExisting(base,{dirs:[],running:async()=>[]}),null);
});
test('reject offline, incomplete, invalid, or unsupported gateways before sending keys',async t=>{
 const path=fixture(t);
 for(const v of ['0.2.29-rc.1','0.3.0','0.2.29\ninvalid',null]){
  const opts=fake(v);
  assert.equal((await inspectExisting(path,opts)).compatible,false);
  assert.deepEqual(opts.calls,['verified','public']);
 }
 const opts=fake();
 const invalid=await inspectExisting(path,{send:opts.send});
 assert.equal(invalid.compatible,false);
 assert.deepEqual(opts.calls,[]);
 const offline=await inspectExisting(path,{send:opts.send,verify:async()=>{throw Object.assign(Error('private'),{safeCode:'gateway_process'})}});
 assert.equal(offline.compatible,false);
 assert.doesNotMatch(offline.reason,/private/);
 assert.deepEqual(opts.calls,[]);
 writeFileSync(join(path,'config','deepseek-api.json'),'');
 assert.equal((await inspectExisting(path,opts)).compatible,false);
 assert.deepEqual(opts.calls,[]);
});
test('bad model lists return a controlled diagnosis with no raw upstream data',async t=>{
 const path=fixture(t),opts=fake();
 const hit=await inspectExisting(path,{...opts,confirm:async()=>{throw Error(opts.cfg.keys.auto)}});
 assert.equal(hit.compatible,false);
 assert.equal(hit.version,'0.2.29');
 assert.ok(!JSON.stringify(hit).includes(opts.cfg.keys.auto));
});
