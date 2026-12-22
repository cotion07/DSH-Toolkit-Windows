import {existsSync,mkdirSync,readFileSync,writeFileSync,readdirSync,lstatSync,unlinkSync,renameSync,openSync,closeSync} from 'node:fs';
import {join,isAbsolute,resolve} from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {createConnection} from 'node:net';

const call=promisify(execFile);
const host='127.0.0.1';
export const nativeUrl='http://127.0.0.1:18090';
const hex=n=>randomBytes(n).toString('hex');
const check=(ok,message)=>{if(!ok)throw Error(message)};
const envKeys=['ADMIN_EMAIL','ADMIN_PASSWORD','DATABASE_PASSWORD','REDIS_PASSWORD','JWT_SECRET','TOTP_ENCRYPTION_KEY','DSH_INSTANCE'];
const ps=()=>join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const platformEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|SYSTEMDRIVE|WINDIR|PATH|PATHEXT|ComSpec|TEMP|TMP|APPDATA|LOCALAPPDATA|ProgramFiles|ProgramData|USERPROFILE|USERNAME|USERDOMAIN|HOMEDRIVE|HOMEPATH|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(k)));
function checkedDir(path){
 check(existsSync(path)&&lstatSync(path).isDirectory()&&!lstatSync(path).isSymbolicLink(),'服务目录不存在或含不支持的目录链接。');
}
export function layout(base){
 check(isAbsolute(base),'网关数据目录必须为绝对路径。');
 const root=resolve(base,'native'),bin=join(root,'bin');
 const pg=join(bin,'pg','bin');
 return {root,bin,pg,adminFile:join(root,'admin.env'),gatewayExe:join(bin,'sub2api.exe'),gatewayUrl:nativeUrl,
  servers:{gateway:{exe:join(bin,'sub2api.exe'),port:18090},postgres:{exe:join(pg,'postgres.exe'),port:15432},redis:{exe:join(bin,'redis','redis-server.exe'),port:16379}}};
}
export function setupDir(base,create){
 const d=layout(base);
 if(create)mkdirSync(d.root,{recursive:true});
 checkedDir(d.root);
 if(!existsSync(d.adminFile)&&create){
  check(!readdirSync(d.root).length,'原生部署目录中已有其他文件，已停止。');
  const values=['admin@dsh.local','K7a'+hex(24),hex(32),hex(32),hex(32),hex(32),hex(10)];
  writeFileSync(d.adminFile,envKeys.map((k,i)=>k+'='+values[i]).join('\n')+'\n',{flag:'wx',flush:true,mode:0o600});
 }
 check(existsSync(d.adminFile)&&lstatSync(d.adminFile).isFile(),'尚未安装原生网关。请先选 7。');
 const env=Object.fromEntries(readFileSync(d.adminFile,'utf8').trim().split(/\r?\n/).map(l=>l.split('=')));
 check(env.ADMIN_EMAIL==='admin@dsh.local'&&/^K7a[a-f0-9]{48}$/.test(env.ADMIN_PASSWORD)&&envKeys.slice(2,6).every(k=>/^[a-f0-9]{64}$/.test(env[k]))&&/^[a-f0-9]{20}$/.test(env.DSH_INSTANCE),'原生网关管理文件不完整，已停止。');
 d.env=env;
 return d;
}
function protectedFile(file,content){
 const tmp=file+'.'+hex(6)+'.tmp';
 writeFileSync(tmp,content,{flag:'wx',flush:true,mode:0o600});
 renameSync(tmp,file);
}
async function run(exe,args,root,env={},timeout=65000){
 return (await call(exe,args,{cwd:root,env:{...platformEnv(),...env},windowsHide:true,timeout,maxBuffer:2**20,encoding:'utf8'})).stdout.trim();
}
export async function exclusive(d,fn){
 const lock=join(d.root,'lifecycle.lock');
 if(existsSync(lock)&&Date.now()-lstatSync(lock).mtimeMs>30000){
  const pid=Number(readFileSync(lock,'utf8'));
  if(Number.isSafeInteger(pid)&&pid>0)try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')unlinkSync(lock)}
 }
 try{writeFileSync(lock,String(process.pid),{flag:'wx'})}catch{throw Error('上一项网关操作仍在执行，请稍后再试。')}
 try{return await fn()}finally{try{unlinkSync(lock)}catch{}}
}
const normalize=s=>resolve(s).toLowerCase();
export function matchListeners(d,rows){
 const running={};
 for(const [k,{exe,port}] of Object.entries(d.servers)){
  const items=rows.filter(r=>Number(r.port)===port);
  if(!items.length)continue;
  const row=items[0];
  check(items.length===1&&row.address===host&&row.exe&&normalize(row.exe)===normalize(exe)&&Number.isSafeInteger(row.pid)&&row.pid>0,
    '本机端口 '+port+' 被其他程序占用或地址不符。不会接管该进程。');
  running[k]=row.pid;
 }
 return running;
}
async function listeners(d){
 const cmd="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $r=@(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in @(15432,16379,18090) } | ForEach-Object { $p=Get-Process -Id $_.OwningProcess; [PSCustomObject]@{port=[int]$_.LocalPort;address=$_.LocalAddress;exe=$p.Path;pid=[int]$p.Id} }); ConvertTo-Json -InputObject $r -Compress";
 let rows;
 try{rows=JSON.parse(await run(ps(),['-NoProfile','-NonInteractive','-Command',cmd],d.root,{},18000))}
 catch{throw Error('无法核实监听端口和服务归属，请确认 Windows PowerShell 与网络管理组件可用。')}
 return matchListeners(d,rows);
}
export async function requireStopped(d){
 check(!Object.keys(await listeners(d)).length&&!existsSync(join(d.root,'database','postmaster.pid')),
  '原生网关仍在运行或数据库未正常停机。请先选 11 停止后重试。');
}
async function managedBinaries(base,d){
 if(!existsSync(d.bin)){
  const {ensureBinaries}=await import('./native-fetch.mjs');
  return ensureBinaries(d.root);
 }
 const {inspectNative}=await import('./native-upgrade.mjs');
 const state=await inspectNative(base);
 check(state.compatible,'原生网关版本不兼容或文件校验未通过，未覆盖任何组件。');
 return d.bin;
}
function launch(d,name,args,root,env){
 const log=openSync(join(d.root,'logs',name+'.log'),'a',0o600);
 try{
  const child=spawn(d.servers[name].exe,args,{cwd:root,env:{...platformEnv(),...env},windowsHide:true,detached:true,stdio:['ignore',log,log]});
  child.on('error',()=>{});child.unref();
  return child;
 }finally{closeSync(log)}
}
async function ready(checkFn,child,secs,label){
 for(let i=0;i<secs*2;i++){
  if(child&&(!child.pid||child.exitCode!=null))break;
  try{if(await checkFn())return}catch{}
  await wait(500);
 }
 throw Error('服务 '+label+' 未就绪，请检查原生网关的 logs 目录。');
}
function pingSocket(port){
 return new Promise(done=>{
  const s=createConnection({host,port});
  const end=ok=>{s.destroy();done(ok)};
  s.on('connect',()=>end(true)).on('error',()=>end(false)).setTimeout(900,()=>end(false));
 });
}
async function pgReady(d){
 return (await run(join(d.pg,'psql.exe'),['-X','-h',host,'-p','15432','-U','dshkit','-d','postgres','-Atqc','SELECT 1'],d.root,
  {PGPASSWORD:d.env.DATABASE_PASSWORD,PGCONNECT_TIMEOUT:'3',PGSSLMODE:'disable'},5500))==='1';
}
async function redis(d,...args){
 return run(join(d.bin,'redis','redis-cli.exe'),['-h',host,'-p','16379',...args],join(d.root,'cache'),{REDISCLI_AUTH:d.env.REDIS_PASSWORD},12000);
}
async function health(){
 const r=await fetch(nativeUrl+'/health',{signal:AbortSignal.timeout(2500),redirect:'error'});
 await r.body?.cancel();
 return r.ok;
}
async function bootstrapPath(root,action){
 const share=join(root,'bin','pg','share');
 if(!/[^\x00-\x7F]/.test(share))return action(share);
 // Some volumes retain Chinese characters even in their DOS short names.
 // Alias only the public PostgreSQL bootstrap resources, never the database.
 const subst=join(process.env.SystemRoot,'System32','subst.exe');
 for(const letter of 'ZYXWVUTSRQPONMLKJIHGFED'){
  const drive=letter+':';
  if(existsSync(drive+'\\'))continue;
  try{await run(subst,[drive,share],root,{},8000)}catch{continue}
  try{return await action(drive+'\\')}
  finally{
   try{await run(subst,[drive,'/D'],root,{},8000)}
   catch{console.log('  临时映射 '+drive+' 未能自动移除。请在资源管理器中核对并断开。')}
  }
 }
 throw Error('系统不能建立安装所需的临时路径，请使用英文的 DSH 数据目录。');
}
async function initDb(d){
 const cluster=join(d.root,'database');
 if(existsSync(cluster)){checkedDir(cluster);check(existsSync(join(cluster,'PG_VERSION'))&&readFileSync(join(cluster,'PG_VERSION'),'utf8').trim()==='18','原生 PostgreSQL 数据目录不完整或主版本不匹配，未覆盖。');return}
 const pass='init-'+hex(5)+'.tmp';
 const staging='db-init-'+hex(5);
 writeFileSync(join(d.root,pass),d.env.DATABASE_PASSWORD+'\n',{mode:0o600,flag:'wx'});
 try{
  await bootstrapPath(d.root,share=>run(join(d.pg,'initdb.exe'),['-L',share,'-D',staging,'-U','dshkit','--encoding=UTF8','--locale=C','--auth=scram-sha-256','--pwfile='+pass],d.root,{PG_RESTRICT_EXEC:'1'},120000));
  renameSync(join(d.root,staging),cluster);
 }catch(e){throw Error('初始化 PostgreSQL 失败，请检查磁盘、Windows 用户路径和运行库。'+safeReason(e))}
 finally{try{unlinkSync(join(d.root,pass))}catch{}}
}
const safeReason=e=>String(e.stderr||'').split(/\r?\n/).filter(l=>/error|fatal|could not|失败|错误/i.test(l)).slice(0,1).join('').replace(/[A-Za-z0-9_-]{25,}/g,'…').slice(0,165);
export function serverEnvironment(d){
 const x=d.env;
 return {
  AUTO_SETUP:'true',RUN_MODE:'standard',SERVER_HOST:host,SERVER_PORT:'18090',SERVER_MODE:'release',
  DATA_DIR:join(d.root,'data'),TZ:'UTC',TIMEZONE:'UTC',
  DATABASE_HOST:host,DATABASE_PORT:'15432',DATABASE_USER:'dshkit',DATABASE_DBNAME:'postgres',
  DATABASE_PASSWORD:x.DATABASE_PASSWORD,DATABASE_SSLMODE:'disable',DATABASE_MAX_OPEN_CONNS:'30',DATABASE_MAX_IDLE_CONNS:'5',
  REDIS_HOST:host,REDIS_PORT:'16379',REDIS_DB:'0',REDIS_PASSWORD:x.REDIS_PASSWORD,REDIS_ENABLE_TLS:'false',
  REDIS_POOL_SIZE:'48',REDIS_MIN_IDLE_CONNS:'3',ADMIN_EMAIL:x.ADMIN_EMAIL,ADMIN_PASSWORD:x.ADMIN_PASSWORD,
  JWT_SECRET:x.JWT_SECRET,TOTP_ENCRYPTION_KEY:x.TOTP_ENCRYPTION_KEY,JWT_EXPIRE_HOUR:'24',
  SECURITY_URL_ALLOWLIST_ENABLED:'false',SECURITY_URL_ALLOWLIST_ALLOW_INSECURE_HTTP:'true',
  SECURITY_URL_ALLOWLIST_ALLOW_PRIVATE_HOSTS:'true',GATEWAY_OPENAI_WS_STICKY_SESSION_TTL_SECONDS:'3600'
 };
}
async function shutdown(d,subset){
 const running=await listeners(d);
 const use=k=>running[k]&&(!subset||subset.has(k));
 if(use('gateway')){
  const cmd="$ErrorActionPreference='Stop'; $p=Get-Process -Id ([int]$env:KIT_TARGET_PID); if($p.Path -ne $env:KIT_TARGET_PATH){exit 2}; $l=@(Get-NetTCPConnection -State Listen -LocalPort 18090); if($l.Count -ne 1 -or $l[0].OwningProcess -ne $p.Id -or $l[0].LocalAddress -ne '127.0.0.1'){exit 3}; Stop-Process -InputObject $p -ErrorAction Stop";
  await run(ps(),['-NoProfile','-NonInteractive','-Command',cmd],d.root,{KIT_TARGET_PID:String(running.gateway),KIT_TARGET_PATH:d.gatewayExe},19000);
  await ready(async()=>!await pingSocket(18090),null,12,'网关停机');
 }
 if(use('redis')){
  await redis(d,'SHUTDOWN','SAVE');
  await ready(async()=>!await pingSocket(16379),null,16,'Redis 停机');
 }
 if(use('postgres')){
  await run(join(d.pg,'pg_ctl.exe'),['-D','database','stop','-m','fast','-w','-t','40'],d.root,{PG_RESTRICT_EXEC:'1'});
  await ready(async()=>!await pingSocket(15432),null,10,'PostgreSQL 停机');
 }
}
export async function startNative(base,create=false){
 check(process.platform==='win32'&&process.arch==='x64','原生网关需要 Windows x64。');
 check(!existsSync(join(base,'stack','admin.env')),'已存在本助手的 Docker 网关。请继续使用已选择的部署方式，避免两套服务竞争同一端口。');
 const d=setupDir(base,create);
 return exclusive(d,async()=>{
  const already=await listeners(d);
  if(!create)check(existsSync(d.bin),'原生组件还未下载完，请重新选择 7。');
  await managedBinaries(base,d);
  return boot(d,already);
 });
}
async function boot(d,already){
 const launched=new Set();
 try{
  for(const part of ['cache','logs','data']){
   const path=join(d.root,part);mkdirSync(path,{recursive:true});checkedDir(path);
  }
  if(!already.postgres){
   console.log('  正在准备本机 PostgreSQL…');
   await initDb(d);
   const pg=launch(d,'postgres',['-D','database','-h',host,'-p','15432'],d.root,{PG_RESTRICT_EXEC:'1'});
   launched.add('postgres');
   await ready(()=>pingSocket(15432),pg,40,'PostgreSQL');
  }
  if(!already.redis){
   console.log('  正在准备本机 Redis…');
   const cwd=join(d.root,'cache');
   protectedFile(join(cwd,'redis.conf'),['bind '+host,'port 16379','protected-mode yes','daemonize no','dir ./','appendonly yes','appendfsync everysec','requirepass '+d.env.REDIS_PASSWORD,''].join('\n'));
   const cache=launch(d,'redis',['redis.conf'],cwd,{});
   launched.add('redis');
   await ready(()=>pingSocket(16379),cache,30,'Redis');
  }
  const state=await listeners(d);
  check(state.postgres&&state.redis,'本机数据库或缓存进程归属不符。');
  await ready(()=>pgReady(d),null,10,'PostgreSQL 验证');
  await ready(async()=>await redis(d,'PING')==='PONG',null,10,'Redis 验证');
  let api;
  if(!state.gateway){
   console.log('  正在准备本机 Sub2API…');
   api=launch(d,'gateway',[],join(d.root,'data'),serverEnvironment(d));
   launched.add('gateway');
  }
  await ready(health,api,100,'Sub2API');
  const final=await listeners(d);
  check(final.gateway&&final.redis&&final.postgres,'专用网关启动验证失败。');
  return {gatewayUrl:nativeUrl,gatewayExe:d.gatewayExe,adminFile:d.adminFile};
 }catch(e){
  if(launched.size)try{await shutdown(d,launched)}catch{console.log('  有组件尚未完全停止。可使用 11 检查并停止本工具服务。')}
  throw e;
 }
}
export async function stopNative(base){
 const d=setupDir(base,false);
 return exclusive(d,async()=>{
  const before=await listeners(d);
  if(Object.keys(before).length){
   await managedBinaries(base,d);
   await shutdown(d);
  }
  check(!Object.keys(await listeners(d)).length,'仍有本助手的原生服务在运行。');
  return true;
 });
}
