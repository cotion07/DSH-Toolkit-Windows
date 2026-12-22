import {readFileSync,writeFileSync,renameSync,unlinkSync,statSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {mapping,readBalances,withGateway,check,stateDir} from './gateway.mjs';
import {changePreference,decide,due,priorities} from './route.mjs';
import {DEFAULT_MAX_AGE_MS} from './chat-priority.mjs';

const path=join(stateDir,'preference.json');
const lock=path+'.lock',stopFile=join(stateDir,'paused');
const cmd=process.argv[2];
const read=()=>existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;
const commit=state=>{
 const tmp=path+'.'+randomUUID()+'.tmp';
 try{
  writeFileSync(tmp,JSON.stringify(state,null,2),{flag:'wx',flush:true,mode:0o600});
  renameSync(tmp,path);
 }finally{if(existsSync(tmp))try{unlinkSync(tmp)}catch{}}
};
function report(s,status){
 console.log(JSON.stringify({status,paused:existsSync(stopFile),preferred:s?.decision?.preferred??null,reason:s?.decision?.reason,confirmations:s?.decision?.confirmations,
  since:s?.decision?.sinceMs?new Date(s.decision.sinceMs).toISOString():null,
  lastCheck:s?.checkedAt?new Date(s.checkedAt).toISOString():null,observations:s?.observations,change:s?.lastChange,issue:s?.issue}));
}
function acquire(){
 if(existsSync(lock)&&Date.now()-statSync(lock).mtimeMs>180000){
  const owner=Number(readFileSync(lock,'utf8'));
  if(!Number.isInteger(owner)||owner<=0)return false;
  try{process.kill(owner,0);return false}catch(e){if(e.code!=='ESRCH')return false}
  unlinkSync(lock);
 }
 try{writeFileSync(lock,String(process.pid),{flag:'wx'});return true}catch(e){if(e.code==='EEXIST')return false;throw e}
}
function observations(b){
 return Object.fromEntries(['A','B'].map(k=>[k,{points:+b[k].points.toFixed(6),sampled:new Date(b[k].atMs).toISOString()}]));
}
async function run(){
 check(['tick','start','status','restore','preview'].includes(cmd),'command');
 if(cmd==='status')return report(read(),'status');
 if(cmd==='tick'&&existsSync(stopFile))return report(read(),'paused');
 mkdirSync(stateDir,{recursive:true});
 if(!acquire())return report(read(),'busy');
 try{
  const old=read();
  if(cmd==='tick'&&!due(old,Date.now()))return report(old,'cached');
  const map=mapping();
  if(old?.decision?.preferred)check(old.signature===map.signature,'mapping_changed');
  if(cmd==='restore'){
   writeFileSync(stopFile,'Scheduling paused. Run worker.mjs start to resume.');
   const reset=()=>commit({signature:map.signature,decision:null,checkedAt:0});
   if(old?.decision?.preferred)await withGateway(map,g=>changePreference(g,old.decision.preferred,null,()=>check(mapping().signature===map.signature,'mapping_changed'),reset));
   else reset();
   return report(read(),'restored');
  }
  if(cmd==='tick')check(!!old?.decision?.preferred&&!existsSync(stopFile),'not_started');
  let b,next;
  try{
   b=await readBalances(map,cmd!=='preview');
   const now=Date.now();
   next=decide(old,b,now);
   check(next.valid,'quota_'+next.decision.reason);
   const state={signature:map.signature,checkedAt:now,observations:observations(b),decision:next.decision,lastChange:old?.lastChange};
   if(cmd==='preview')return report(state,'preview');
   if(next.change){
    await withGateway(map,g=>changePreference(g,old?.decision?.preferred,next.decision.preferred,()=>{
     check(cmd==='start'||!existsSync(stopFile),'paused');
     check(mapping().signature===map.signature,'mapping_changed');
     check(Date.now()-Math.min(b.A.atMs,b.B.atMs)<=DEFAULT_MAX_AGE_MS,'snapshot_expired');
    },applied=>{
     state.decision.sinceMs=Date.now();
     state.lastChange={at:new Date().toISOString(),status:applied,priorities:priorities(next.decision.preferred)};
     commit(state);
    }));
   }else commit(state);
   if(cmd==='start'&&existsSync(stopFile)){
    try{unlinkSync(stopFile)}catch{check(false,'resume_failed')}
   }
   return report(state,next.change?'updated':'held');
  }catch(e){
   if(cmd!=='preview'&&old&&e.safeCode!=='resume_failed'){
    const interrupted=decide(old,null,Date.now()).decision;
    commit({...old,decision:interrupted,checkedAt:Date.now(),issue:e.safeCode||'check_failed'});
   }
   throw e;
  }
 }finally{unlinkSync(lock)}
}
run().catch(e=>{console.log(JSON.stringify({status:'skipped',issue:e.safeCode||'local_service_error'}));process.exitCode=1});
