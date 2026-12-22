// Local, read-only discovery. Never execute a candidate binary to ask its version.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream,lstatSync,readFileSync,readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,resolve,relative,sep} from 'node:path';
import {promisify} from 'node:util';
import {existing,confirmLines} from './gateway.mjs';

const run=promisify(execFile);
const descriptors=['deepseek-auto-api.json','deepseek-api.json','deepseek-imported-api.json'];
const pathOK=p=>typeof p==='string'&&isAbsolute(p)&&!/^[/\\]{2}|[\x00-\x1f\x7f]/.test(p)
 &&(process.platform!=='win32'||/^[a-z]:[/\\]/i.test(p));
const stat=p=>{try{return lstatSync(p)}catch{return null}};
const inside=(base,p)=>{
 const r=relative(base,p);
 return !isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);
};
const rootFor=exe=>basename(dirname(exe)).toLowerCase()==='app'?dirname(dirname(exe)):dirname(exe);

async function processes(){
 if(process.platform!=='win32'||!process.env.SystemRoot)return [];
 try{
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const cmd='[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $a=@(Get-Process -Name sub2api -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }); ConvertTo-Json -Compress -InputObject $a';
  const {stdout}=await run(ps,['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:7000,maxBuffer:65536});
  const paths=JSON.parse(stdout);
  return paths.filter(p=>pathOK(p)&&basename(p).toLowerCase()==='sub2api.exe').map(rootFor);
 }catch{return []}
}
function roots(base){
 const paths=[process.env.DSH_SUB2API_DIR];
 try{
  const record=join(base,'chat.json');
  if(stat(record)?.isFile()&&stat(record).size<=65536){
   const old=JSON.parse(readFileSync(record,'utf8').replace(/^\uFEFF/,''));
   if(!old.native&&!old.stack&&pathOK(old.gatewayExe)&&basename(old.gatewayExe).toLowerCase()==='sub2api.exe')paths.push(rootFor(old.gatewayExe));
  }
 }catch{/* An unreadable old record does not authorize a new import. */}
 const user=homedir(),workspaces=join(user,'Documents','deepseek-harness');
 for(const dir of [user,join(user,'Documents'),process.env.LOCALAPPDATA,process.env.ProgramFiles]){
  if(pathOK(dir))paths.push(join(dir,'sub2api'));
 }
 if(pathOK(process.env.LOCALAPPDATA))paths.push(join(process.env.LOCALAPPDATA,'Programs','sub2api'));
 try{
  if(stat(workspaces)?.isDirectory()){
   for(const d of readdirSync(workspaces,{withFileTypes:true}).slice(0,64)){
    if(d.isDirectory()&&/workspace/i.test(d.name))paths.push(join(workspaces,d.name,'sub2api'));
   }
  }
 }catch{/* Optional location. */}
 return paths;
}

async function knownVersion(exe){
 // Official Windows x64 release. Useful when a pre-existing server is stopped.
 if(stat(exe)?.size!==131968000)return null;
 try{
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(exe))hash.update(chunk);
  if(hash.digest('hex')==='324ab4a281a23926cdefaa51a88db4bea7ac560c7419fd696db71133712cbb2b')return '0.2.29';
 }catch{/* Leave the version unknown. */}
 return null;
}
async function onlineVersion(url,send){
 try{
  const res=await send(url+'/api/v1/settings/public',{redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!res.ok)return null;
  const data=await res.json();
  const v=data?.data?.version;
  if(data?.code===0&&typeof v==='string'&&/^v?\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v))return v.replace(/^v/,'');
 }catch{/* Offline or incompatible. */}
 return null;
}
export async function inspectExisting(path,{verify=existing,confirm=confirmLines,send=globalThis.fetch}={}){
 if(!pathOK(path))return null;
 path=resolve(path);
 if(!stat(path)?.isDirectory())return null;
 const app=join(path,'app'),cfg=join(path,'config');
 const layout=stat(app)?.isDirectory()&&stat(join(app,'sub2api.exe'))?.isFile();
 const exe=join(layout?app:path,'sub2api.exe');
 if(!stat(exe)?.isFile())return null;
 const fail=async(reason,version)=>({path,version:version??await knownVersion(exe),compatible:false,reason});
 if(!layout||!stat(cfg)?.isDirectory()||!descriptors.every(f=>{
  const item=stat(join(cfg,f));
  return item?.isFile()&&item.size>0&&item.size<=1024*1024;
 }))return fail('缺少可直接复用的 app、config 或三份有效的线路描述文件。');
 let config;
 try{config=await verify(path)}
 catch(e){
  return fail(e?.safeCode==='gateway_process'?'请先启动本机网关，并核实监听进程和回环地址。':'本机账号、分组、回环地址或线路配置未通过校验。');
 }
 // existing() checks the loopback listener's owner before any HTTP request.
 const version=await onlineVersion(config.plan.gatewayUrl,send);
 if(!version)return fail('本机网关未返回可识别的稳定版本号，无法自动复用。');
 if(!/^0\.2\.\d+$/.test(version))return fail('自动复用仅支持通过线路验证的 0.2.x 稳定版。',version);
 try{await confirm(config,send)}
 catch{return fail('三条线路的本机鉴权或模型列表验证未通过。',version)}
 return {path,version,compatible:true,reason:'本机进程、账号分组及三条模型线路均已通过检查。'};
}

export async function locateExisting(base,{dirs=roots(base),running=processes,inspect=inspectExisting}={}){
 const seen=new Set();
 let first=null;
 for(const p of [...dirs,...await running()]){
  if(!pathOK(p))continue;
  const path=resolve(p),key=process.platform==='win32'?path.toLowerCase():path;
  if(seen.has(key)||inside(base,path))continue;
  seen.add(key);
  const found=await inspect(path);
  if(found?.compatible)return found;
  first??=found;
 }
 return first;
}
