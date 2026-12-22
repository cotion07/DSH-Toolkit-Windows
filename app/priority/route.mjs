import {check,slots} from './gateway.mjs';
import {decideChatPriority,DEFAULT_MAX_AGE_MS,MIN_SAMPLE_GAP_MS} from './chat-priority.mjs';
export const original=()=>({A:0,B:0});
const same=(a,b)=>slots.every(k=>a?.[k]===b?.[k]);
export const priorities=preferred=>preferred==='B'?{A:1,B:0}:preferred==='A'?{A:0,B:1}:original();
export const due=(s,t)=>!s?.checkedAt||t-s.checkedAt>=MIN_SAMPLE_GAP_MS;
export function decide(state,b,now){
 // This preference applies to unbound requests only. Sub2API checks existing session bindings first.
 const before=state?.decision;
 if(before?.preferred)check(slots.includes(before.preferred)&&Number.isSafeInteger(before.sinceMs),'bad_state');
 const decision=decideChatPriority(before,{nowMs:now,balances:b,activeSession:false});
 const age=Math.min(b?.A?.atMs??0,b?.B?.atMs??0);
 const valid=!['unknown','invalid-time','stale'].includes(decision.reason)&&age>=now-DEFAULT_MAX_AGE_MS;
 return {decision,valid,change:valid&&decision.preferred!==before?.preferred};
}
export async function changePreference(gateway,from,to,validate=()=>{},persist=()=>{}){
 const expected=priorities(from),desired=priorities(to);
 const actual=await gateway.inspect(true);
 if(same(actual,desired)){
  // Never claim an existing manual preference on a first installation.
  check(from!=null||to==null,'priority_manually_changed');
  validate();await persist('already-set');return 'already-set';
 }
 check(same(actual,expected),'priority_manually_changed');
 const order=to==='B'?['B','A']:['A','B'];
 const touched=[];
 const working={...actual};
 try{
  for(const k of order){
   if(actual[k]===desired[k])continue;
   check(same(await gateway.inspect(),working),'concurrent_change');
   validate();
   touched.push(k);
   await gateway.update(k,desired[k]);
   working[k]=desired[k];
   check(same(await gateway.inspect(),working),'verify_failed');
  }
  validate();
  await persist('applied');
  return 'applied';
 }catch(e){
  try{
   for(const k of touched.reverse()){
    const now=await gateway.inspect();
    if(now[k]===desired[k])await gateway.update(k,expected[k]);
   }
   check(same(await gateway.inspect(),expected),'rollback_failed');
  }catch{check(false,'rollback_failed')}
  throw e;
 }
}
