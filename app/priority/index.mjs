import {execFile} from 'node:child_process';
import {join,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,existsSync} from 'node:fs';
import {MIN_SAMPLE_GAP_MS} from './chat-priority.mjs';
import {readSettings,stateDir} from './gateway.mjs';
export const inject=['llm'];
export const name='workbuddy-chat-priority';
const here=dirname(fileURLToPath(import.meta.url));
const file=join(stateDir,'preference.json');
const stop=join(stateDir,'paused');
function invoke(){
 return new Promise(done=>{
  const runtime=readSettings().runtime;
  if(!runtime||!isAbsolute(runtime)||!/[\\/]node\.exe$/i.test(runtime)||!existsSync(runtime))return done();
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:USERPROFILE|LOCALAPPDATA|APPDATA|ProgramFiles|ProgramFiles\(x86\)|ProgramData|SystemRoot|windir|SystemDrive|USERName|TEMP|TMP|HOMEDRIVE|HOMEPATH|HOME|PATH|PATHEXT|ComSpec|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY|LANG|LC_ALL)$/i.test(k)));
  const child=execFile(runtime,[join(here,'worker.mjs'),'tick'],
   {cwd:here,env,windowsHide:true,timeout:145000,maxBuffer:8192},(err,out)=>{
    let updated=false;
    try{updated=!err&&JSON.parse(out).status==='updated'}catch{}
    // Give the gateway time to consume its own scheduler update event.
    if(updated)setTimeout(done,1200);else done();
   });
  child.stdin?.end();
 });
}
function dueAt(){
 if(existsSync(stop)||!existsSync(file))return Infinity;
 return (JSON.parse(readFileSync(file,'utf8')).checkedAt||0)+MIN_SAMPLE_GAP_MS;
}
export function mount(ctx,{clock=Date.now,start=invoke,deadline=dueAt,timeout=7000,provider='workbuddy-deepseek-auto',model='deepseek-v4.1-flash'}={}){
 let pending,localNext=0;
 function check(){
  if(pending)return pending;
  const now=clock();
  if(now<localNext)return;
  localNext=now+15000;
  const t=deadline();
  if(t>now){localNext=Math.min(t,now+MIN_SAMPLE_GAP_MS);return}
  pending=Promise.resolve().then(start).catch(()=>{}).finally(()=>{pending=undefined;localNext=clock()+1000});
  return pending;
 }
 ctx.on('llm/stream',(options,next)=>{
  if(options.provider!==provider||options.model!==model||options.signal?.aborted)return next();
  let job;
  try{job=check()}catch{return next()}
  if(!job)return next();
  return (async function*(){
   let timer;
   try{
    await Promise.race([job,new Promise(resolve=>{timer=setTimeout(resolve,timeout)})]);
   }finally{clearTimeout(timer)}
   yield* next();
  })();
 });
}
export function apply(ctx){
 let config;
 try{config=readSettings()}catch{return}
 mount(ctx,{provider:config.provider,model:config.model});
}
