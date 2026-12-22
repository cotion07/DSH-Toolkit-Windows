import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {existsSync,mkdirSync,copyFileSync,readFileSync,renameSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal,promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {demand,read,save,roles,model,hash,validatePlan,installed} from './gateway.mjs';
const exec=promisify(execFile);
const dir=dirname(fileURLToPath(import.meta.url));
export const ids={auto:'workbuddy-deepseek-auto',A:'workbuddy-deepseek-a',B:'workbuddy-deepseek-b'};
const credit='workbuddy-chat-priority';
const list=(state,id)=>state.find(e=>e.id===id);
const conf=(m,name)=>join(m.base,name+'.json');
const checked=(entries)=>entries?.config?.providers??{};
const unchanged=(a,b,skip)=>demand(equal(a.filter(e=>!skip.includes(e.id)),b.filter(e=>!skip.includes(e.id))),'检测到其他配置变化，已阻止写入。');
const ref=k=>'DSHTOOLKIT_WB_'+k.toUpperCase();
export function setupRuntime(m,chat=false){
 mkdirSync(m.base,{recursive:true});
 const files=['stack.mjs','priority/chat-priority.mjs','priority/gateway.mjs','priority/index.mjs','priority/route.mjs','priority/worker.mjs'];
 if(chat)files.push('plugin/account.mjs','cli-chat.mjs');
 for(const item of files){
  const dest=join(m.base,item),src=join(dir,item);
  mkdirSync(dirname(dest),{recursive:true});
  if(existsSync(dest)&&readFileSync(dest).equals(readFileSync(src)))continue;
  const tmp=dest+'.'+randomUUID();
  copyFileSync(src,tmp);
  renameSync(tmp,dest);
 }
 for(const item of ['queries','search-profile'])mkdirSync(join(m.base,item),{recursive:true});
}
export function chatState(m){
 const s=m.inspect();
 const chat=s.raw.includes('# DSH Toolkit chat begin ');
 const control=s.raw.includes('# DSH Toolkit credit begin ');
 const providers=checked(list(s.entries,'llm-pi-ai'));
 return {chat,control,foreign:!chat&&(Object.values(ids).some(id=>id in providers)||!!list(s.entries,credit)),providers};
}
export async function withCredentials(m,fn){
 const req=createRequire(join(m.app,'package.json'));
 const load=n=>import(pathToFileURL(req.resolve('@deepseek-ai/'+n)));
 const {Context}=await load('cordis');
 const ctx=new Context();
 try{
  const f=ctx.plugin((await load('dsh-credentials-local')).default,{dshHome:m.home,watch:false});
  await Promise.race([f.await(),new Promise((_,reject)=>setTimeout(()=>reject(Error('凭据服务启动超时。')),10000).unref())]);
  return await fn(ctx.get('credentials'));
 }finally{await ctx.dispose?.()}
}
export function makeProviders(plan){
 return Object.fromEntries(roles.map(k=>[ids[k],{
  displayName:'WorkBuddy AI · '+(k==='auto'?'自动双账号':'手动 '+k),
  api:'openai-completions',apiKeyEnv:ref(k),baseURL:plan.gatewayUrl+'/v1',
  ...(k==='auto'?{compat:{promptCacheKeyMode:'enabled'}}:{}),
  models:[{id:model,name:model,input:plan.stack||plan.native?['text']:['text','image'],...plan.stack||plan.native?{}:{reasoningEfforts:{high:'high',max:'max'}}}]
 }]));
}
export async function installChat(m,cfg,asDefault=false){
 const {plan,keys}=validatePlan(cfg);
 const s=chatState(m);
 demand(!s.foreign&&!s.chat,'已有相同的聊天线路或优先级插件。为防止重复注册，请保留原配置。');
 const entries=m.inspect().entries;
 const llm=list(entries,'llm-pi-ai');
 demand(llm?.name==='@deepseek-ai/dsh-llm-pi-ai','桌面版模型适配器不兼容。');
 const newProfiles=makeProviders(plan);
 const rows=[{id:llm.id,name:llm.name,config:{...llm.config,providers:{...s.providers,...newProfiles}}}];
 if(asDefault)rows.push({id:'agent-default-model',name:'@deepseek-ai/dsh-agent-default-model',config:{provider:ids.auto,model}});
 const file=conf(m,'chat'),prior=existsSync(file)?read(file):null;
 const state={...plan,asDefault,provider:ids.auto,model,refs:Object.fromEntries(roles.map(k=>[k,hash(keys[k])]))};
 return withCredentials(m,async svc=>{
  const added=[];
  try{
   for(const k of roles){
    const prev=(await svc.resolve(ref(k)))?.value;
    demand(!prev||prev===keys[k]&&prior?.refs?.[k]===hash(prev),'发现与现有密钥同名的引用。未覆盖，请检查凭据配置。');
    if(!prev){await svc.set(ref(k),keys[k]);added.push(k)}
    demand((await svc.resolve(ref(k)))?.value===keys[k],'凭据写入未通过校验。');
   }
   save(file,state);
   return m.layer('chat',rows,(before,after)=>{
    unchanged(before,after,asDefault?[llm.id,'agent-default-model']:[llm.id]);
    demand(equal(checked(list(after,llm.id)),rows[0].config.providers),'已有模型列表未能完整保留。');
    if(asDefault)demand(list(after,'agent-default-model').config.provider===ids.auto,'默认模型设置失败。');
   });
  }catch(e){
   for(const k of added.reverse())await svc.unset(ref(k)).catch(()=>{});
   if(prior)save(file,prior);else if(existsSync(file))unlinkSync(file);
   throw e;
  }
 });
}
export async function localChat(m){
 const state=chatState(m);
 demand(state.chat,'请先安装双账号聊天。');
 const plan=read(conf(m,'chat'));
 const expected=makeProviders(plan);
 demand(Object.keys(expected).every(id=>equal(expected[id],state.providers[id])),'聊天设置已变更，停止自动操作。');
 const keys={};
 await withCredentials(m,async svc=>{
  for(const k of roles){
   const key=(await svc.resolve(ref(k)))?.value;
   demand(key&&plan.refs[k]===hash(key),'本机聊天密钥缺失或已被更换。');
   keys[k]=key;
  }
 });
 return validatePlan({plan,keys});
}
export async function removeChat(m){
 demand(!chatState(m).control,'请先停用积分调度，以便恢复原优先级。');
 const plan=read(conf(m,'chat'));
 const backup=m.layer('chat',null,(before,after)=>{
  unchanged(before,after,plan.asDefault?['llm-pi-ai','agent-default-model']:['llm-pi-ai']);
  const keep={...checked(list(before,'llm-pi-ai'))};
  for(const id of Object.values(ids))delete keep[id];
  demand(equal(keep,checked(list(after,'llm-pi-ai'))),'其他模型设置已变化，请手动合并。');
 });
 await withCredentials(m,async svc=>{
  for(const k of roles){
   const key=(await svc.resolve(ref(k)))?.value;
   if(key&&plan.refs[k]===hash(key))await svc.unset(ref(k));
  }
 });
 return backup;
}
export async function worker(m,cmd){
 const file=join(m.base,'priority','worker.mjs');
 let text;
 try{text=(await exec(process.execPath,[file,cmd],{windowsHide:true,timeout:150000,maxBuffer:32768})).stdout}
 catch(e){text=e.stdout}
 let result;try{result=JSON.parse(text)}catch{throw Error('调度进程没有返回有效状态。')}
 demand(!['busy','skipped'].includes(result.status),'调度未执行（'+(result.issue??result.status)+'）。请检查网关、账号映射和 Cockpit Tools。');
 return result;
}
export async function cockpitList(cli){
 let rows;
 try{
  const {stdout}=await exec(cli,['account','list','workbuddy_ai','--json'],{windowsHide:true,timeout:25000,maxBuffer:2*1024*1024});
  rows=JSON.parse(stdout.replace(/^\uFEFF/,''));
 }catch{throw Error('无法连接 Cockpit Tools。请在同一 Windows 用户下打开桌面端并登录两个 WorkBuddy AI 国际站账号。')}
 demand(Array.isArray(rows)&&rows.length>=2,'至少需要两个国际站账号。');
 return rows.map(r=>({id:r.id,label:String(r.name||'').split('@')[0].replace(/[\x00-\x1f\x7f]/g,'').slice(0,52)}));
}
const hook=m=>({insert:[{id:credit,name:pathToFileURL(join(m.base,'priority','index.mjs')).href}]});
export function creditLayer(m,on){
 return m.layer('credit',on?[hook(m)]:null,(a,b)=>{
  unchanged(a,b,[credit]);
  demand(on?list(b,credit)?.name===hook(m).insert[0].name:!list(b,credit),'调度插件注册校验失败。');
 });
}
export async function enableCredit(m,cli,selected){
 const {plan}=await localChat(m);
 demand(!chatState(m).control&&!list(m.inspect().entries,credit),'发现已有调度，请避免重复启用。');
 setupRuntime(m);
 for(const slot of ['A','B']){
  const line=plan.bySlot[slot];
  demand(!line.cockpit||line.cockpit===selected[slot],'国际站登录和 Cockpit 账号不匹配，未启用。');
  line.cockpit=selected[slot];
 }
 const cfg={...plan,runtime:process.execPath,cockpitCli:cli};
 const mod=await installed(m.base,'priority/gateway.mjs');
 const map=mod.mapping(cfg);
 const initial=await mod.withGateway(map,g=>g.inspect(true));
 demand(initial.A===0&&initial.B===0,'启用前两条专用上游的优先级须均为 0，以便安全还原。已有调度时请勿重复接管。');
 const record=conf(m,'priority');
 const state=join(m.base,'priority-state','preference.json');
 if(existsSync(state)){
  const old=read(state);
  demand(!old.decision?.preferred,'检测到尚未撤销的首选账号，请先用停用功能恢复优先级。');
  if(old.signature!==map.signature)renameSync(state,state+'.'+randomUUID()+'.bak');
 }
 save(record,cfg);
 const backup=creditLayer(m,true);
 try{
  const result=await worker(m,'start');
  demand(['updated','held'].includes(result.status)&&!!result.preferred,'未能建立有效的初始调度。');
  return {result,backup};
 }catch(e){
  if(existsSync(state)&&read(state).decision?.preferred)await worker(m,'restore');
  creditLayer(m,false);
  throw e;
 }
}
export async function disableCredit(m){
 demand(chatState(m).control||existsSync(conf(m,'priority')),'当前没有已安装的积分调度。');
 const result=await worker(m,'restore');
 demand(result.status==='restored','尚未恢复优先级，请检查本地网关。');
 return chatState(m).control?creditLayer(m,false):null;
}
