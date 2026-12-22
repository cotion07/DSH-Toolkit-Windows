// Deterministic checks. No credentials, network, running gateway or Cockpit needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {decideChatPriority,MIN_DWELL_MS,MIN_SAMPLE_GAP_MS,DEFAULT_MAX_AGE_MS} from '../app/priority/chat-priority.mjs';
import {mapping,parseQuota} from '../app/priority/gateway.mjs';
import {changePreference,decide,due,priorities} from '../app/priority/route.mjs';
import {mount} from '../app/priority/index.mjs';

const minute=60000;
const dwell=60*minute,gap=5*minute,age=15*minute;
const sample=(now,a,b)=>({A:{atMs:now,points:a},B:{atMs:now,points:b}});
function observe(prev,t,a,b,{atA=t,atB=t,activeSession=false}={}){
 return Object.freeze(decideChatPriority(prev,{nowMs:t,activeSession,balances:{
  A:{points:a,atMs:atA},B:{points:b,atMs:atB}
 }}));
}
function gateway(start){
 const live=priorities(start),writes=[];
 return {writes,inspect:async()=>({...live}),update:async(k,v)=>{live[k]=v;writes.push([k,v])}};
}
const initial=observe(null,0,101,100);
const first=observe(initial,dwell,70,100);
test('本机网关、手动分组、独立账号与完整上游路径校验',()=>{
 const cfg={gatewayUrl:'http://127.0.0.1:18090/',group:4,stack:true,bySlot:{
  A:{id:1,solo:2,cockpit:'workbuddy_ai_test_a',bridgeUrl:'http://host.docker.internal:13001/v1/'},
  B:{id:2,solo:3,cockpit:'workbuddy_ai_test_b',bridgeUrl:'https://example.org/v1'}
 }};
 const m=mapping(cfg);
 assert.equal(m.bySlot.A.bridgeUrl,'http://host.docker.internal:13001/v1');
 assert.notEqual(m.signature,mapping({...cfg,group:5}).signature);
 for(const gatewayUrl of ['http://example.org:18090','http://127.0.0.1:18091','http://127.0.0.1:18090/user','http://x@localhost:18090']){
  assert.throws(()=>mapping({...cfg,gatewayUrl}));
 }
 for(const mask of [{bridgeUrl:'http://example.org/v1'},{cockpit:cfg.bySlot.A.cockpit},{solo:4},{id:1}]){
  assert.throws(()=>mapping({...cfg,bySlot:{A:cfg.bySlot.A,B:{...cfg.bySlot.B,...mask}}}));
 }
});
test('积分只取国际版账号官方汇总，拒绝账号串号、缓存异常和未来时间',()=>{
 const q={status:'available',updatedAt:90,data:{remainingCredits:234.56,packages:[{remaining:9999}]}};
 const rec={accountId:'sample',platform:'workbuddy_ai',quota:q};
 assert.deepEqual(parseQuota(rec,'sample',100),{points:234.56,atMs:90});
 assert.throws(()=>parseQuota(rec,'other',100));
 assert.throws(()=>parseQuota({...rec,platform:'workbuddy'},'sample',100));
 assert.throws(()=>parseQuota(rec,'sample',89));
 for(const status of ['failed','unavailable','stale']){
  assert.throws(()=>parseQuota({...rec,quota:{...q,status}},'sample',100));
 }
});
test('首次选高分，同分选 A，零余额有效，已绑定时保持',()=>{
 assert.equal(initial.preferred,'A');
 assert.equal(observe(null,0,0,1).preferred,'B');
 assert.equal(observe(null,0,0,0).preferred,'A');
 assert.equal(observe(null,0,0,1,{activeSession:true}).preferred,null);
 assert.equal(observe(first,dwell+gap,70,100,{activeSession:true}).preferred,'A');
});
test('严格不足 max(30, 较高余额的 10%) 才属于接近，两次达到门槛才切换',()=>{
 for(const [a,b] of [[71,100],[901,1000],[270.01,300],[271.1700000000001,301.3],[1e-7,30]]){
  assert.equal(observe(initial,dwell,a,b).confirmations,0);
 }
 for(const [a,b] of [[0,30],[270,300],[900,1000],[271.17,301.3]]){
  const pending=observe(initial,dwell,a,b);
  assert.equal(pending.confirmations,1);assert.equal(pending.preferred,'A');
  assert.equal(observe(pending,dwell+gap,a,b).preferred,'B');
 }
});
test('两边独立样本至少相隔五分钟，重复缓存和单侧更新均不计数',()=>{
 assert.equal(MIN_SAMPLE_GAP_MS,gap);
 assert.equal(due({checkedAt:dwell},dwell+gap-1),false);
 assert.equal(due({checkedAt:dwell},dwell+gap),true);
 for(const flags of [{atA:dwell},{atB:dwell},{atA:dwell,atB:dwell},{atB:dwell+gap-1}]){
  assert.equal(observe(first,dwell+gap,70,100,flags).confirmations,1);
 }
 assert.equal(observe(first,dwell+gap,70,100).preferred,'B');
});
test('60 分钟驻留为下限，到时不会强制轮换，成功切换后重新计时',()=>{
 assert.equal(MIN_DWELL_MS,dwell);
 const pending=observe(initial,dwell-gap-1,0,100);
 const early=observe(pending,dwell-1,0,100);
 assert.equal(early.confirmations,2);assert.equal(early.preferred,'A');
 assert.equal(observe(early,dwell,71,100).preferred,'A');
 const swap=observe(early,dwell,0,100);
 assert.equal(swap.preferred,'B');assert.equal(swap.sinceMs,dwell);
 const back=observe(swap,2*dwell-gap-1,100,0);
 assert.equal(observe(back,2*dwell-1,100,0).preferred,'B');
 assert.equal(observe(back,2*dwell,100,0).preferred,'A');
});
test('离线、过期、单侧时间倒退、余额异常均保留首选并中止连续确认',()=>{
 assert.equal(DEFAULT_MAX_AGE_MS,age);
 for(const data of [null,undefined,sample(dwell,200,0),sample(dwell+age+1,-1,0)]){
  const d=decide({decision:first},data,dwell+age+1);
  assert.ok(!d.valid&&!d.change);assert.equal(d.decision.confirmations,0);assert.equal(d.decision.preferred,'A');
 }
 assert.equal(observe(first,dwell+1,70,100,{atB:dwell-1}).confirmations,0);
 assert.equal(observe(first,dwell+age,70,100).preferred,'B');
 assert.equal(observe(first,dwell+age+1,70,100).confirmations,1);
});
test('首次更新、反转、重复执行和停用，仅改优先级',async()=>{
 const g=gateway(null);
 await changePreference(g,null,'B');
 assert.deepEqual(g.writes,[['A',1]]);
 await changePreference(g,'B','B');
 assert.equal(g.writes.length,1);
 await changePreference(g,'B','A');
 assert.deepEqual(await g.inspect(),{A:0,B:1});
 await changePreference(g,'A',null);
 assert.deepEqual(await g.inspect(),{A:0,B:0});
});
test('中途网关故障和本地状态保存失败均回滚，人工优先级不接管',async()=>{
 const g=gateway('B'),write=g.update;
 g.update=async (k,v)=>{if(k==='B'&&v===1)throw Error('simulated');await write(k,v)};
 await assert.rejects(changePreference(g,'B','A'),/simulated/);
 assert.deepEqual(await g.inspect(),priorities('B'));
 g.update=write;
 await assert.rejects(changePreference(g,'B','A',()=>{},()=>{throw Error('disk')}),/disk/);
 assert.deepEqual(await g.inspect(),priorities('B'));
 await assert.rejects(changePreference(g,null,'B'),/manually/);
 await write('A',7);
 await assert.rejects(changePreference(g,'B','A'),/manually/);
});
test('仅在自动线路触发，并发时合并；离线或超时均继续聊天',async()=>{
 let hook,ticks=0,streams=0;
 const ctx={on(n,f){assert.equal(n,'llm/stream');hook=f}};
 const options={provider:'test-auto',model:'sample-model'};
 async function* original(){streams++;yield 'test'}
 const call=async flags=>{for await(const x of hook({...options,...flags},original))assert.equal(x,'test')};
 mount(ctx,{...options,clock:()=>1,deadline:()=>0,start:async()=>{ticks++;throw Error('offline')}});
 await call({provider:'manual-a'});await call({provider:'manual-b'});await call({model:'other'});await call({signal:{aborted:true}});
 assert.equal(ticks,0);
 await Promise.all([call(),call()]);assert.equal(ticks,1);
 mount(ctx,{...options,deadline:()=>0,start:()=>new Promise(()=>{}),timeout:15});
 await call();assert.equal(streams,7);
});
