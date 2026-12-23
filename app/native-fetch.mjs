// Runtime archives are never vendored. Only verified releases reach the extractor.
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createReadStream,createWriteStream,existsSync,lstatSync,mkdirSync,mkdtempSync,
        readFileSync,readdirSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {copyFile} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const execute=promisify(execFile);
const here=dirname(fileURLToPath(import.meta.url));
const names=['sub2api','postgres','redis'];
const required=['sub2api.exe','pg/bin/postgres.exe','pg/bin/initdb.exe','pg/bin/pg_ctl.exe',
 'pg/bin/pg_isready.exe','pg/bin/psql.exe','redis/redis-server.exe','redis/redis-cli.exe'];
const maxBytes=1024**3;
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const receipt='native-integrity.json';
const regular=p=>existsSync(p)&&lstatSync(p).isFile();
const archiveName=/^[a-z0-9][a-z0-9._+-]{1,145}\.(?:zip|tar\.gz|tgz)$/i;

export function checkedPackage(name,record){
 const invalid='原生组件包清单无效，请重新解压完整的工具箱。';
 let url;
 try{url=new URL(record.url)}catch{throw Error(invalid)}
 const host=url.hostname;
 const source=name==='postgres'?(host==='enterprisedb.com'||host.endsWith('.enterprisedb.com')):
  host==='github.com'&&url.pathname.toLowerCase().startsWith(name==='redis'?
   '/redis-windows/redis-windows/releases/download/':'/wei-shaw/sub2api/releases/download/');
 const filename=record.filename??basename(url.pathname);
 check(source&&names.includes(name)&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
   typeof filename==='string'&&archiveName.test(filename)&&
   /^[a-f0-9]{64}$/i.test(record.sha256),invalid);
 return {name,url:url.href,filename,sha256:record.sha256.toLowerCase()};
}

async function sha(path){
 const h=createHash('sha256');
 for await(const chunk of createReadStream(path))h.update(chunk);
 return h.digest('hex');
}
async function streamArchive(pkg,local){
 const offset=regular(local)?lstatSync(local).size:0;
 const controller=new AbortController();
 let timer;
 const watchdog=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),150000)};
 watchdog();
 try{
  let url=new URL(pkg.url),res;
  for(let i=0;i<8;i++){
   res=await fetch(url,{redirect:'manual',signal:controller.signal,headers:{
    'Accept-Encoding':'identity',...(offset?{Range:'bytes='+offset+'-'}:{})}});
   if(![301,302,303,307,308].includes(res.status))break;
   await res.body?.cancel();
   url=new URL(res.headers.get('location'),url);
   check(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
    (url.hostname===new URL(pkg.url).hostname||url.hostname.endsWith('.githubusercontent.com')||
    url.hostname.endsWith('.enterprisedb.com')),'组件下载重定向异常。');
  }
  const resume=offset>0&&res.status===206&&res.headers.get('content-range')?.startsWith('bytes '+offset+'-');
  if(offset&&res.status===416)unlinkSync(local);
  if(!res.body||(!resume&&res.status!==200)){await res.body?.cancel();throw Error('下载失败')}
  let total=resume?offset:0,last=total;
  await pipeline(Readable.fromWeb(res.body),async function*(stream){
   for await(const chunk of stream){
    watchdog();
    total+=chunk.length;
    check(total<=maxBytes,'组件包体积异常。');
    if(total-last>=33554432){
     console.log('  '+pkg.name+'  已下载 '+Math.floor(total/1048576)+' MiB');last=total;
    }
    yield chunk;
   }
  },createWriteStream(local,{flags:resume?'a':'w'}));
 }finally{clearTimeout(timer)}
}
export async function acquire(pkg,dir){
 const file=join(dir,pkg.filename);
 const roots=[process.env.DSH_NATIVE_CACHE,join(here,'..','downloads')].filter(Boolean);
 for(const root of roots){
  const candidate=join(root,pkg.filename);
  if(!existsSync(candidate))continue;
  check(regular(candidate)&&lstatSync(candidate).size<=maxBytes,'本地组件归档无效。');
  await copyFile(candidate,file);
  check(await sha(file)===pkg.sha256,'本地安装包校验未通过，请重新下载 '+pkg.filename+'。');
  return file;
 }
 console.log('  正在下载 '+pkg.filename);
 for(let attempt=0;attempt<3;attempt++){
  try{
   await streamArchive(pkg,file);
   if(await sha(file)===pkg.sha256)return file;
   unlinkSync(file);
  }catch{}
  if(attempt<2)await wait((attempt+1)*1400);
 }
 throw Error('下载或校验失败。请检查网络，或将指定版本的 '+pkg.filename+' 放在工具箱 downloads 目录后重试。');
}

export function safeEntry(entry){
 const path=entry.replaceAll('\\','/').replace(/^(\.\/)+/,'').replace(/\/$/,'');
 if(path==='.'||path===''&&entry.startsWith('./'))return true;
 return path.split('/').every(s=>s&&!/[\u0000-\u001f<>:"|?*]|[ .]$/.test(s)&&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));
}
function findRoot(folder,exe){
 if(regular(join(folder,exe)))return folder;
 const matches=readdirSync(folder,{withFileTypes:true}).filter(d=>d.isDirectory()&&regular(join(folder,d.name,exe)));
 check(matches.length===1,'无法识别压缩包内容。请使用版本清单指定的发行包。');
 return join(folder,matches[0].name);
}
export async function unpack(tar,pkg,file,dir,out){
 // Windows tar can narrow argv to the active code page. Node passes cwd via
 // CreateProcessW, so keep the Unicode staging path out of tar's arguments.
 check(names.includes(pkg.name)&&typeof pkg.filename==='string'&&archiveName.test(pkg.filename)&&
  resolve(file)===resolve(dir,pkg.filename),
  '待解压的安装包不在预期的暂存位置。');
 const cwd=join(dir,pkg.name);
 const archive='../'+pkg.filename;
 mkdirSync(cwd);
 // EDB bundles pgAdmin and developer headers. The server needs only bin,
 // lib and share. Keep all of the original license notices at the root.
 const excludes=pkg.name==='postgres'?['pgAdmin 4','StackBuilder','doc','include'].map(x=>'--exclude=pgsql/'+x):[];
 async function run(flag){
  try{
   const {stdout}=await execute(tar,[flag,archive,...excludes],{cwd,windowsHide:true,maxBuffer:32*1024*1024,timeout:480000});
   return stdout.split(/\r?\n/).filter(Boolean);
  }catch{throw Error('无法读取或解压 '+pkg.filename+'。请检查系统 tar.exe、磁盘空间及路径长度。')}
 }
 const entries=await run('-tf');
 const verbose=await run('-tvf');
 check(entries.length&&entries.every(safeEntry)&&entries.length===verbose.length&&verbose.every(e=>/^[-d]/.test(e)),
  '拒绝解压具有异常路径或链接的组件包。');
 await run('-xf');
 if(pkg.name==='sub2api'){
  const root=findRoot(cwd,'sub2api.exe');
  for(const name of readdirSync(root)){
   check(!['pg','redis',receipt].includes(name.toLowerCase()),'组件路径冲突。');
   renameSync(join(root,name),join(out,name));
  }
 }else{
  const pg=pkg.name==='postgres';
  const root=findRoot(cwd,pg?'bin/postgres.exe':'redis-server.exe');
  renameSync(root,join(out,pg?'pg':'redis'));
 }
 // Preserve distribution notices located outside a wrapper directory, too.
 if(existsSync(cwd)){
  for(const name of readdirSync(cwd)){
   if(/^(?:license|notice|copying|copyright|readme)/i.test(name)&&regular(join(cwd,name)))
    renameSync(join(cwd,name),join(out,pkg.name+'-'+name));
  }
 }
}
export async function inventory(bin){
 const records={};
 async function walk(folder,prefix){
  for(const item of readdirSync(folder,{withFileTypes:true})){
   const path=join(folder,item.name),id=prefix+item.name;
   check(!item.isSymbolicLink()&&(item.isDirectory()||item.isFile()),'组件目录中不允许链接。');
   if(item.isDirectory())await walk(path,id+'/');
   else if(/\.(?:exe|dll|so|bat|cmd|ps1)$/i.test(item.name))records[id]=await sha(path);
  }
 }
 await walk(bin,'');
 check(required.every(k=>records[k]),'已安装的原生组件不完整。请核对压缩包版本。');
 return records;
}
export async function ensureBinaries(root){
 check(process.platform==='win32'&&process.arch==='x64','原生网关需要 Windows x64。');
 check(isAbsolute(root)&&lstatSync(root).isDirectory(),'原生组件目录无效。');
 const manifest=JSON.parse(readFileSync(join(here,'native-packages.json'),'utf8').replace(/^\uFEFF/,''));
 const pkgs=names.map(n=>checkedPackage(n,manifest[n]));
 const dir=resolve(root,'bin');
 if(existsSync(dir)){
  const invalid='原生组件程序或版本已变动。请检查本机文件，工具不会覆盖原目录。';
  check(lstatSync(dir).isDirectory()&&regular(join(dir,receipt)),invalid);
  let old;try{old=JSON.parse(readFileSync(join(dir,receipt),'utf8'))}catch{throw Error(invalid)}
  check(isDeepStrictEqual(pkgs,old.packages)&&isDeepStrictEqual(await inventory(dir),old.files),invalid);
  return dir;
 }
 const tar=join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe');
 check(regular(tar),'缺少 Windows 自带的 tar.exe，请检查系统组件。');
 const staging=mkdtempSync(join(root,'stage-'));
 const out=join(staging,'bin');
 try{
  mkdirSync(out);
  for(const pkg of pkgs){
   const file=await acquire(pkg,staging);
   console.log('  ✓ SHA-256 已核对，正在解压 '+pkg.name);
   await unpack(tar,pkg,file,staging,out);
   unlinkSync(file);
  }
  const files=await inventory(out);
  writeFileSync(join(out,receipt),JSON.stringify({packages:pkgs,files},null,2),{flag:'wx',flush:true});
  check(!existsSync(dir),'另一安装进程已完成，请重新启动。');
  renameSync(out,dir);
  return dir;
 }finally{
  if(dirname(staging)===resolve(root)&&basename(staging).startsWith('stage-'))
   try{rmSync(staging,{recursive:true,force:true,maxRetries:2})}catch{}
 }
}
