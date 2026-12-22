import {readFileSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';

const run=promisify(execFile);
export const base=dirname(dirname(fileURLToPath(import.meta.url)));
export const stateDir=join(base,'priority-state');
export const slots=['A','B'];
export function check(condition,code){
 if(!condition){const e=new Error(code);e.safeCode=code;throw e}
}
export function readSettings(){
 try{return JSON.parse(readFileSync(join(base,'priority.json'),'utf8').replace(/^\uFEFF/,''))}
 catch{check(false,'priority_config')}
}
function url(value){
 let parsed;
 try{parsed=new URL(value)}catch{check(false,'invalid_url')}
 check(!parsed.username&&!parsed.password&&!parsed.hash&&!parsed.search,'invalid_url');
 return parsed;
}
export function normalizeBridge(value){
 const u=url(value);
 check(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]','host.docker.internal'].includes(u.hostname)),'invalid_bridge');
 return u.href.replace(/\/+$/,'');
}
const id=n=>Number.isSafeInteger(n)&&n>0;
export function mapping(c=readSettings()){
 const u=url(c?.gatewayUrl);
 check(u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname)&&u.pathname==='/'&&u.port,'gateway_loopback');
 check(c.stack!==true||u.port==='18090','wrong_stack_port');
 u.hostname='127.0.0.1';
 const group=c.group,bySlot={};
 check(id(group),'group_config');
 for(const k of slots){
  const line=c.bySlot?.[k];
  check(id(line?.id)&&id(line?.solo),'line_config');
  check(typeof line.cockpit==='string'&&/^workbuddy_ai_[a-zA-Z0-9_-]{1,180}$/.test(line.cockpit),'identity_missing');
  bySlot[k]={id:line.id,solo:line.solo,bridgeUrl:normalizeBridge(line.bridgeUrl),cockpit:line.cockpit};
 }
 const {A,B}=bySlot;
 check(A.id!==B.id&&A.cockpit!==B.cockpit&&new Set([group,A.solo,B.solo]).size===3,'duplicate');
 const gatewayUrl=u.origin;
 const signature=createHash('sha256').update(JSON.stringify([gatewayUrl,!!c.stack,group,bySlot])).digest('hex');
 return {group,bySlot,signature,gatewayUrl,stack:c.stack===true,gatewayExe:c.gatewayExe,adminFile:c.adminFile,cockpitCli:c.cockpitCli};
}

async function cockpit(cli,...args){
 check(typeof cli==='string'&&isAbsolute(cli),'cockpit_path');
 try{
  const {stdout}=await run(cli,['account',...args,'--json'],{encoding:'utf8',windowsHide:true,timeout:23000,maxBuffer:2*1024*1024});
  return JSON.parse(stdout.replace(/^\uFEFF/,''));
 }catch{check(false,'cockpit_unavailable')}
}
export function parseQuota(record,expected,now){
 const q=record?.quota;
 check(record?.accountId===expected&&record?.platform==='workbuddy_ai','identity_mismatch');
 check(q?.status==='available','quota_not_available');
 const points=q.data?.remainingCredits,atMs=q.updatedAt;
 check(Number.isFinite(points)&&points>=0&&Number.isSafeInteger(atMs)&&atMs>0&&atMs<=now,'quota_invalid');
 return {points,atMs};
}
export async function readBalances(map=mapping(),refresh=false){
 const entries=await cockpit(map.cockpitCli,'list','workbuddy_ai');
 check(Array.isArray(entries),'cockpit_list');
 const balances={};
 for(const slot of slots){
  const account=map.bySlot[slot].cockpit;
  const matches=entries.filter(e=>e.id===account);
  check(matches.length===1&&(!matches[0].platform||matches[0].platform==='workbuddy_ai'),'identity_mismatch');
 }
 for(const slot of slots){
  const account=map.bySlot[slot].cockpit;
  const result=await cockpit(map.cockpitCli,'quota','workbuddy_ai',account,...(refresh?['--refresh']:[]));
  balances[slot]=parseQuota(result,account,Date.now());
 }
 check(mapping().signature===map.signature,'identity_changed');
 return balances;
}

// Resolve the listener before sending any administrator credentials. Paths and
// ports are passed as data, never interpolated into shell code.
export async function verifyServer(map=mapping()){
 if(map.stack){
  const {verifyStack}=await import('../stack.mjs');
  check(await verifyStack(base)===true,'stack_unverified');
  return true;
 }
 check(typeof map.gatewayExe==='string'&&isAbsolute(map.gatewayExe)&&/\.exe$/i.test(map.gatewayExe),'gateway_executable');
 const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script="$ErrorActionPreference='Stop'; $p=@(Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort ([int]$env:DSH_LOCAL_PORT)); if($p.Count -ne 1){exit 1}; $file=(Get-Process -Id $p[0].OwningProcess).Path; if($file -ne (Get-Item -LiteralPath $env:DSH_LOCAL_EXE).FullName){exit 2}; Write-Output 'verified'";
 try{
  const env={...process.env,DSH_LOCAL_PORT:new URL(map.gatewayUrl).port,DSH_LOCAL_EXE:map.gatewayExe};
  const {stdout}=await run(ps,['-NoProfile','-NonInteractive','-Command',script],{env,timeout:12000,windowsHide:true});
  check(stdout.trim()==='verified','gateway_process');
 }catch{check(false,'gateway_process')}
 return true;
}
function adminFields(file){
 try{
  check(typeof file==='string'&&isAbsolute(file),'admin_file');
  const raw=readFileSync(file,'utf8').replace(/^\uFEFF/,'').trim();
  if(raw.startsWith('{'))return JSON.parse(raw);
  const fields={};
  for(const l of raw.split(/\r?\n/)){
   const m=l.trim().match(/^(ADMIN_EMAIL|ADMIN_PASSWORD)\s*=\s*(.+)$/);
   if(m)fields[m[1]]=m[2].trim().replace(/^(['"])(.*)\1$/,'$2');
  }
  return fields;
 }catch{check(false,'local_admin_unavailable')}
}
export async function withGateway(map,fn){
 await verifyServer(map);
 let token,refresh;
 async function api(path,body){
  const r=await fetch(map.gatewayUrl+'/api/v1'+path,{method:body?'POST':'GET',headers:{Accept:'application/json','Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(5000),redirect:'error'});
  check(r.ok,'gateway_http_'+r.status);
  const data=await r.json();
  check(data.code===0,'gateway_api');
  return data.data;
 }
 const fields=adminFields(map.adminFile);
 check(fields.ADMIN_EMAIL&&fields.ADMIN_PASSWORD,'local_admin_unavailable');
 try{
  const login=await api('/auth/login',{email:fields.ADMIN_EMAIL,password:fields.ADMIN_PASSWORD});
  token=login?.access_token;refresh=login?.refresh_token;
  check(typeof token==='string'&&token.length>0,'admin_auth');
  async function members(group){
   const d=await api('/admin/accounts?page=1&page_size=10&group='+group);
   check(Array.isArray(d?.items)&&d.total===d.items.length,'member_list');
   return d.items.map(a=>({id:a.id,priority:a.priority,platform:a.platform,type:a.type,groups:a.group_ids??a.groups?.map(g=>g.id)??a.account_groups?.map(g=>g.group_id),bridgeUrl:a.credentials?.base_url}));
  }
  async function inspect(full=false){
   const accounts=await members(map.group);
   check(accounts.length===2,'group_size');
   const out={};
   for(const slot of slots){
    const line=map.bySlot[slot];
    const a=accounts.find(r=>r.id===line.id);
    check(a?.type==='apikey'&&a.platform==='openai'&&Number.isSafeInteger(a.priority),'gateway_line');
    check(a.groups?.length===2&&a.groups.includes(line.solo)&&a.groups.includes(map.group),'gateway_membership');
    check(normalizeBridge(a.bridgeUrl)===line.bridgeUrl,'gateway_bridge');
    if(full){
     const single=await members(line.solo);
     check(single.length===1&&single[0].id===line.id,'manual_group');
    }
    out[slot]=a.priority;
   }
   return out;
  }
  async function update(slot,priority){
   check(slots.includes(slot)&&(priority===1||priority===0),'invalid_change');
   await api('/admin/accounts/bulk-update',{account_ids:[map.bySlot[slot].id],priority});
  }
  return await fn({inspect,update});
 }finally{
  if(refresh)await api('/auth/logout',{refresh_token:refresh}).catch(()=>{});
 }
}
