import {readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {verifyStack,stackUrl} from './stack.mjs';
import {layout,nativeUrl} from './native.mjs';
import {verifyServer,normalizeBridge} from './priority/gateway.mjs';

export const model='deepseek-v4.1-flash',roles=['auto','A','B'];
export function demand(ok,msg){if(!ok)throw Error(msg)}
export const hash=s=>createHash('sha256').update(s).digest('hex');
export const read=f=>JSON.parse(readFileSync(f,'utf8').replace(/^\uFEFF/,''));
export function save(file,value){
 mkdirSync(dirname(file),{recursive:true});
 const stage=file+'.'+randomUUID()+'.tmp';
 writeFileSync(stage,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});
 renameSync(stage,file);
}
export const installed=(base,name)=>import(pathToFileURL(join(base,name)));
const goodId=id=>Number.isSafeInteger(id)&&id>0;
export function validatePlan({plan,keys}){
 const u=new URL(plan.gatewayUrl);
 demand(!plan.native||(!plan.stack&&plan.gatewayUrl===nativeUrl),'原生网关配置冲突。');
 demand(u.origin===plan.gatewayUrl&&u.hostname==='127.0.0.1'&&u.protocol==='http:'&&u.port&&(!plan.stack||u.origin===stackUrl),'网关必须使用本机回环地址。');
 const {A,B}=plan.bySlot;
 const groups=[plan.group,A.solo,B.solo];
 demand(groups.every(goodId)&&new Set(groups).size===3&&goodId(A.id)&&goodId(B.id)&&A.id!==B.id,'需要三个不同的分组和两个独立账号。');
 for(const line of [A,B])normalizeBridge(line.bridgeUrl);
 demand(roles.every(k=>typeof keys[k]==='string'&&/^sk-[\w.-]{12,256}$/.test(keys[k]))&&new Set(Object.values(keys)).size===3,'三条本地网关密钥必须有效且互不相同。');
 return {plan,keys};
}
export async function existing(root){
 const dir=join(resolve(root),'config');
 const [auto,a,b]=['deepseek-auto-api.json','deepseek-api.json','deepseek-imported-api.json'].map(f=>read(join(dir,f)));
 const plan={stack:false,gatewayUrl:auto.gateway_base_url,group:auto.group_id,gatewayExe:join(resolve(root),'app','sub2api.exe'),adminFile:join(dir,'sub2api.env'),bySlot:{}};
 const keys={auto:auto.sub2api_api_key};
 for(const [i,entry] of [a,b].entries()){
  const k=i?'B':'A';
  demand(entry.gateway_base_url===plan.gatewayUrl&&auto.account_ids?.[i]===entry.account_id&&auto.account_ids.length===2,'原有自动组和手动组账号顺序不一致，已停止接入。');
  plan.bySlot[k]={id:entry.account_id,solo:entry.group_id,bridgeUrl:normalizeBridge(entry.bridge_base_url)};
  keys[k]=entry.sub2api_api_key;
 }
 const r=validatePlan({plan,keys});
 await verifyServer(plan);
 return r;
}
export async function confirmLines(cfg,send=globalThis.fetch){
 const {plan,keys}=validatePlan(cfg);
 for(const k of roles){
  const res=await send(plan.gatewayUrl+'/v1/models',{redirect:'error',headers:{Authorization:'Bearer '+keys[k]},signal:AbortSignal.timeout(9000)});
  demand(res.ok,'网关线路 '+k+' 鉴权失败。请检查服务与本机分组密钥。');
  const data=await res.json();
  demand(data.data?.some(x=>x.id===model),'网关线路 '+k+' 未列出所需模型，请检查模型白名单。');
 }
}
// Provisioning is restricted to this installation's newly created local stack.
export async function withStack(base,fn,native=false){
 if(native)await verifyServer(layout(base));
 else demand(await verifyStack(base),'专用 Docker 网关身份或健康状态不符。');
 const env=readFileSync(native?layout(base).adminFile:join(base,'stack','admin.env'),'utf8');
 const field=k=>env.match(new RegExp('^'+k+'=([^\\r\\n]+)','m'))?.[1];
 let token,refresh;
 async function api(path,body){
  const r=await fetch((native?nativeUrl:stackUrl)+'/api/v1'+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});
  demand(r.status!==423,'网关需确认合规条款。请本人登录本地控制台，阅读并确认后再继续。');
  demand(r.ok,'网关管理请求失败，HTTP '+r.status+'。可在控制台检查分组，重试时会复用已创建的资源。');
  const x=await r.json();
  demand(x.code===0,'网关拒绝了当前操作。请检查本机管理设置。');
  return x.data;
 }
 try{
  const a=await api('/auth/login',{email:field('ADMIN_EMAIL'),password:field('ADMIN_PASSWORD')});
  token=a.access_token;refresh=a.refresh_token;
  demand(token,'网关登录未成功。');
  const agreement=await api('/admin/compliance');
  demand(!agreement?.required,'本机网关需要你先阅读并确认合规条款。');
  return await fn(api,{email:field('ADMIN_EMAIL'),suffix:field('DSH_INSTANCE').slice(0,8),native});
 }finally{if(refresh)await api('/auth/logout',{refresh_token:refresh}).catch(()=>{})}
}
export async function provision(api,{email,suffix,native=false},lines,base){
 demand(lines.length===2&&lines[0].apiKey!==lines[1].apiKey&&lines[0].cockpit!==lines[1].cockpit,'两条上游必须分别登录，不能重复。');
 const rows=await api('/admin/groups/all');
 const prefix='DSH-'+suffix+'-';
 const groupIds={},bySlot={},keys={};
 for(const role of roles){
  const name=prefix+role;
  const prev=rows.filter(g=>g.name===name);
  demand(prev.length<=1,'本机存在重名分组，请检查。');
  const g=prev[0]??await api('/admin/groups',{name,platform:'openai',subscription_type:'standard',rate_multiplier:1,model_allowlist:{enabled:true,models:[model]}});
  demand(g.platform==='openai'&&goodId(g.id),'当前网关分组不兼容。');
  groupIds[role]=g.id;
 }
 const users=(await api('/admin/users?page=1&page_size=50')).items;
 const me=users.find(u=>u.email===email&&u.role==='admin');
 demand(me&&goodId(me.id),'未能确认专用网关管理员身份。');
 if(Number(me.balance)===0)await api('/admin/users/'+me.id+'/balance',{balance:1000,operation:'add',notes:'Local-only gateway ledger for DSH'});
 const accounts=(await api('/admin/accounts?page=1&page_size=100')).items;
 for(const [i,line] of lines.entries()){
  const role=i?'B':'A',name=prefix+'upstream-'+role;
  const target='http://'+(native?'127.0.0.1':'host.docker.internal')+':'+(18191+i)+'/v1';
  demand(line.baseUrl===target&&line.apiKey&&/^workbuddy_ai_[a-zA-Z0-9_-]+$/.test(line.cockpit),'上游地址或国际站账号标识不符合预期。');
  const matches=accounts.filter(a=>a.name===name);
  demand(matches.length<2,'网关存在重名上游。');
  const ids=[groupIds.auto,groupIds[role]];
  const row=matches[0]??await api('/admin/accounts',{name,platform:'openai',type:'apikey',credentials:{api_key:line.apiKey,base_url:target,model_mapping:{[model]:model}},extra:{},group_ids:ids,priority:0,concurrency:2,confirm_mixed_channel_risk:true});
  demand(goodId(row.id)&&row.type==='apikey'&&row.platform==='openai','账号创建未通过校验。');
  if(matches.length){
   const attached=row.group_ids??row.groups?.map(g=>g.id)??row.account_groups?.map(g=>g.group_id);
   demand(attached?.length===2&&ids.every(id=>attached.includes(id))&&row.credentials?.base_url===target,'已有线路被改动，未自动覆盖。');
  }
  bySlot[role]={id:row.id,solo:groupIds[role],bridgeUrl:target,cockpit:line.cockpit};
 }
 const list=(await api('/keys?page=1&page_size=100')).items;
 for(const role of roles){
  const name=prefix+'key-'+role;
  const row=list.find(k=>k.name===name&&k.group_id===groupIds[role])??await api('/keys',{name,group_id:groupIds[role],quota:0});
  keys[role]=row.key;
 }
 const instance=native?{native:true,stack:false,gatewayUrl:nativeUrl,gatewayExe:layout(base).gatewayExe,adminFile:layout(base).adminFile}:
  {stack:true,gatewayUrl:stackUrl,adminFile:join(base,'stack','admin.env')};
 const plan={...instance,group:groupIds.auto,bySlot};
 return validatePlan({plan,keys});
}
