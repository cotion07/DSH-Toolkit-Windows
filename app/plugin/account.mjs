import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
export const root=dirname(fileURLToPath(import.meta.url));
export const base=dirname(root);
export const cwd=join(base,'queries');
export const settings=()=>{
 try{return JSON.parse(readFileSync(join(base,'settings.json'),'utf8'))}catch{return {}}
};
export const cli=join(base,'cli-2.191.3','node_modules','@tencent-ai','codebuddy-code','bin','codebuddy');
export function resolveNode(){
 const paths=[settings().runtime,process.resourcesPath&&join(process.resourcesPath,'runtime','primary-runtime','dependencies','node','bin','node.exe'),
  process.execPath.endsWith('node.exe')?process.execPath:null,join(process.env.ProgramFiles||'C:\\Program Files','nodejs','node.exe')];
 return paths.find(p=>p&&/[\\/]node\.exe$/i.test(p)&&existsSync(p));
}
export function accountKey(a){
 const value=a?.userId||a?.uid;
 if(typeof value!=='string'||!value.trim()||!a?.userName)return null;
 return createHash('sha256').update('DSH-Search-Kit-v1|'+value).digest('hex');
}
export function makeEnv(node,uid){
 const env={};
 for(const k of ['USERPROFILE','HOME','TEMP','TMP','SYSTEMROOT','WINDIR','SystemDrive','ComSpec','APPDATA','LOCALAPPDATA','ProgramFiles','ProgramFiles(x86)','ProgramData','USERNAME','PROCESSOR_ARCHITECTURE','HOMEDRIVE','HOMEPATH','PATHEXT','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','ALL_PROXY','NODE_EXTRA_CA_CERTS','LANG','LC_ALL']){
  if(process.env[k])env[k]=process.env[k];
 }
 env.PATH=dirname(node)+';'+(process.env.PATH||'');
 env.CODEBUDDY_INTERNET_ENVIRONMENT='public';
 env.CODEBUDDY_CONFIG_DIR=join(base,'search-profile');
 env.CODEBUDDY_SKIP_GIT_BASH_CHECK='1';
 const git=[process.env.CODEBUDDY_CODE_GIT_BASH_PATH,join(env.ProgramFiles||'C:\\Program Files','Git','bin','bash.exe'),join(env.LOCALAPPDATA||'','Programs','Git','bin','bash.exe')].find(p=>p&&existsSync(p));
 if(git)env.CODEBUDDY_CODE_GIT_BASH_PATH=git;
 if(uid)env.DSH_WB_ONCE=uid;
 return env;
}
export async function identity(node){
 if(!node||!existsSync(cli))return null;
 const p=spawn(node,[cli,'-p','--tools','WebSearch','--strict-mcp-config','--no-session-persistence','--setting-sources','user','--permission-mode','dontAsk','--input-format','stream-json','--output-format','stream-json','--verbose'],{env:makeEnv(node),cwd,windowsHide:true,stdio:['pipe','pipe','ignore']});
 const id=randomUUID();
 let account;
 const timer=setTimeout(()=>p.kill(),24000);
 createInterface({input:p.stdout}).on('line',line=>{
  let f;try{f=JSON.parse(line)}catch{return}
  if(f.type!=='control_response'||f.response?.request_id!==id)return;
  const a=f.response.subtype==='success'?f.response.response?.account:null;
  const key=accountKey(a);
  if(key)account={key,label:a.userName.split('@')[0].replace(/[\x00-\x1f\x7f]/g,'').slice(0,50)};
  p.stdin.end();
 });
 p.stdin.on('error',()=>{});
 const finished=new Promise(resolve=>{p.once('error',()=>resolve(null));p.once('close',()=>resolve(account??null))});
 p.stdin.write(JSON.stringify({type:'control_request',request_id:id,request:{subtype:'initialize'}})+'\n');
 try{return await finished}finally{clearTimeout(timer)}
}
