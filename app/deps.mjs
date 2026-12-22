import {readFileSync,createReadStream,createWriteStream,mkdirSync,existsSync,renameSync,unlinkSync,statSync,copyFileSync,constants,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
const packages=JSON.parse(readFileSync(new URL('./versions.json',import.meta.url),'utf8'));
const main='@tencent-ai/codebuddy-code';
export const version=packages[main].version;
export const executable=base=>join(base,'node_modules',main,'bin','codebuddy');
export function installed(base){
 try{
  return existsSync(executable(base))&&JSON.parse(readFileSync(join(base,'node_modules',main,'package.json'),'utf8')).version===version;
 }catch{return false}
}
function verify(base){
 const output=execFileSync(process.execPath,[executable(base),'--version'],{cwd:base,windowsHide:true,timeout:18000,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,CODEBUDDY_INTERNET_ENVIRONMENT:'public',CODEBUDDY_SKIP_GIT_BASH_CHECK:'1'}});
 if(!output.includes(version))throw Error('CLI 版本未通过验证。');
}
async function matches(file,integrity){
 if(!existsSync(file))return false;
 const hash=createHash('sha512');
 for await(const b of createReadStream(file))hash.update(b);
 return 'sha512-'+hash.digest('base64')===integrity;
}
async function download(name,p,tmp){
 if(await matches(tmp,p.integrity))return;
 const digest=Buffer.from(p.integrity.slice(7),'base64').toString('hex');
 const local=process.env.LOCALAPPDATA;
 if(!existsSync(tmp)&&local){
  const cache=join(local,'npm-cache','_cacache','content-v2','sha512',digest.slice(0,2),digest.slice(2,4),digest.slice(4));
  try{if(existsSync(cache))copyFileSync(cache,tmp,constants.COPYFILE_EXCL)}catch{}
  if(await matches(tmp,p.integrity))return;
  if(existsSync(tmp))unlinkSync(tmp);
 }
 const start=existsSync(tmp)?statSync(tmp).size:0;
 const controller=new AbortController();
 let timer;
 const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),75000)};
 reset();
 try{
  const r=await fetch(p.url,{headers:start?{Range:'bytes='+start+'-'}:{},redirect:'error',signal:controller.signal});
  const partial=r.status===206&&start>0&&r.headers.get('content-range')?.startsWith('bytes '+start+'-');
  if(r.status===416&&start)unlinkSync(tmp);
  if(!(r.status===200||partial)||!r.body)throw Error('HTTP '+r.status);
  let size=partial?start:0,report=size;
  await pipeline(Readable.fromWeb(r.body),async function*(stream){
   for await(const b of stream){
    reset();
    if((size+=b.length)>390*1024*1024)throw Error('包大小超出预期。');
    if(name===main&&size-report>16*1024*1024){console.log('  CLI 主包累计 '+Math.floor(size/1048576)+' MB');report=size}
    yield b;
   }
  },createWriteStream(tmp,{flags:partial?'a':'w'}));
 }finally{clearTimeout(timer)}
 if(!await matches(tmp,p.integrity)){unlinkSync(tmp);throw Error('下载校验失败。')}
}
async function obtain(name,p,base,extract){
 if(!/^(@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)||name.includes('..')||!p.url.startsWith('https://registry.npmjs.org/')||!p.integrity.startsWith('sha512-'))throw Error('下载清单格式错误。');
 const dest=join(base,'node_modules',name);
 const tmp=join(base,name.replace('/','-')+'.tgz');
 mkdirSync(dest,{recursive:true});
 await download(name,p,tmp);
 try{
  await extract({file:tmp,cwd:dest,strip:1,strict:true,preservePaths:false,filter:(path,entry)=>{
    if(!path.startsWith('package/')||path.includes('\\')||path.includes(':')||path.split('/').includes('..'))return false;
    return ['File','Directory','OldFile'].includes(entry.type);
  }});
  const manifest=JSON.parse(readFileSync(join(dest,'package.json'),'utf8'));
  if(manifest.name!==name||manifest.version!==p.version)throw Error('版本不匹配。');
 }finally{try{unlinkSync(tmp)}catch{}}
}
export async function ensureCLI(app,base){
 if(installed(base)){verify(base);return}
 if(existsSync(base))throw Error('CLI 安装目录与锁定版本不符。保留原目录，未覆盖。');
 const extract=createRequire(resolve(app,'package.json'))('tar').x;
 const incoming=join(dirname(base),'download-'+randomUUID());
 mkdirSync(incoming,{recursive:true});
 const queue=Object.entries(packages).filter(([,p])=>!p.cpu||p.cpu.includes(process.arch)).sort(([a],[b])=>a===main?-1:b===main?1:0);
 const n=queue.length;
 let done=0,bad;
 console.log('从 npm 官方仓库安装国际版 CLI '+version+'。首次下载需要一些时间。');
 async function job(){
  while(queue.length&&!bad){
   const [name,p]=queue.shift();
   for(let i=0;i<3;i++){
    try{await obtain(name,p,incoming,extract);done++;if(done%5===0||done===n)console.log('  已校验 '+done+' / '+n+' 个包');break}
    catch(e){if(i===2)bad=Error('无法下载或验证 '+name+'（'+(e.cause?.code||e.code||e.message?.slice(0,64))+'）。检查 registry.npmjs.org 网络连接后重试，也可先用仅 Exa 模式。');
     else await new Promise(resolve=>setTimeout(resolve,1200*(i+1)))}
   }
  }
 }
 try{
  await Promise.all([job(),job(),job()]);
  if(bad)throw bad;
  verify(incoming);
  renameSync(incoming,base);
 }finally{
  if(existsSync(incoming))try{rmSync(incoming,{recursive:true,maxRetries:2})}catch{}
 }
}
