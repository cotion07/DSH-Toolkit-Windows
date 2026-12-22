/**
 * Optional local gateway. All generated files belong under the target user's
 * data root. No login material or Docker volumes are part of a release.
 * Reference https://github.com/Wei-Shaw/sub2api/blob/v0.2.29/deploy/docker-compose.yml
 */
import {existsSync,mkdirSync,readFileSync,writeFileSync,lstatSync,readdirSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {randomBytes,createHmac} from 'node:crypto';

const exec=promisify(execFile);
const image='weishaw/sub2api:0.2.29';
export const stackUrl='http://127.0.0.1:18090';
const url=key=>'${'+key+':?missing local secret}';
const secrets=['ADMIN_EMAIL','ADMIN_PASSWORD','DATABASE_PASSWORD','REDIS_PASSWORD','JWT_SECRET','TOTP_ENCRYPTION_KEY','DSH_INSTANCE'];
const bad=()=>{throw Error('本地网关文件缺失、被改动或不属于此安装。请保留原文件并核对数据目录。')};
const hex=n=>randomBytes(n).toString('hex');
const projectName=id=>'dshlocal-'+id;

// Compose accepts JSON. Passwords are interpolated by Compose at run time,
// never placed on a command line, or included in compose.json itself.
function plan(id){
 const project=projectName(id);
 const service=(name,image,volume,health)=>({
  image,container_name:project+'-'+name,restart:'unless-stopped',
  labels:{'io.dshkit.owner':id},volumes:[volume],
  healthcheck:{test:health,interval:'5s',timeout:'5s',retries:20,start_period:'40s'},
  logging:{driver:'json-file',options:{'max-size':'10m','max-file':'3'}}
 });
 return {services:{
  postgres:{
   ...service('postgres','postgres:18-alpine','database:/var/lib/postgresql',
    ['CMD-SHELL',"pg_isready -U sub2api -d sub2api && psql -U sub2api -d sub2api -Atqc 'SELECT 1' >/dev/null"]),
   environment:{PGDATA:'/var/lib/postgresql/18/docker',POSTGRES_USER:'sub2api',POSTGRES_DB:'sub2api',POSTGRES_PASSWORD:url('DATABASE_PASSWORD')}
  },
  redis:{
   ...service('redis','redis:8-alpine','cache:/data',['CMD','redis-cli','ping']),
   command:['redis-server','--appendonly','yes','--appendfsync','everysec','--requirepass',url('REDIS_PASSWORD')],
   environment:{REDISCLI_AUTH:url('REDIS_PASSWORD')}
  },
  sub2api:{
   ...service('sub2api',image,'app:/app/data',['CMD','wget','-q','-T','4','-O','/dev/null','http://127.0.0.1:8080/health']),
   ports:['127.0.0.1:18090:8080'],security_opt:['no-new-privileges:true'],
   depends_on:{postgres:{condition:'service_healthy'},redis:{condition:'service_healthy'}},
   environment:{
    AUTO_SETUP:'true',RUN_MODE:'standard',SERVER_HOST:'0.0.0.0',SERVER_PORT:'8080',SERVER_MODE:'release',
    DATABASE_HOST:'postgres',DATABASE_PORT:'5432',DATABASE_USER:'sub2api',DATABASE_DBNAME:'sub2api',
    DATABASE_SSLMODE:'disable',DATABASE_PASSWORD:url('DATABASE_PASSWORD'),
    REDIS_HOST:'redis',REDIS_PORT:'6379',REDIS_PASSWORD:url('REDIS_PASSWORD'),
    ADMIN_EMAIL:url('ADMIN_EMAIL'),ADMIN_PASSWORD:url('ADMIN_PASSWORD'),
    JWT_SECRET:url('JWT_SECRET'),TOTP_ENCRYPTION_KEY:url('TOTP_ENCRYPTION_KEY'),
    // Local, explicitly authorized HTTP upstreams use host.docker.internal.
    // Only the gateway is published, and only on the host's loopback adapter.
    SECURITY_URL_ALLOWLIST_ENABLED:'false',SECURITY_URL_ALLOWLIST_ALLOW_INSECURE_HTTP:'true',
    SECURITY_URL_ALLOWLIST_ALLOW_PRIVATE_HOSTS:'true',
    GATEWAY_OPENAI_WS_STICKY_SESSION_TTL_SECONDS:'3600'
   }
  }
 },volumes:{database:{},cache:{},app:{}}};
}
export function descriptor(base,init=false){
 if(!isAbsolute(base))bad();
 const dir=resolve(base,'stack'),file=join(dir,'compose.json'),adminFile=join(dir,'admin.env');
 if(init)mkdirSync(dir,{recursive:true});
 if(!existsSync(dir)||lstatSync(dir).isSymbolicLink())bad();
 if(init&&!existsSync(adminFile)){
  if(readdirSync(dir).length)bad();
  const fields=['admin@dsh.local', 'Q7a'+hex(24),hex(32),hex(32),hex(32),hex(32),hex(10)];
  writeFileSync(adminFile,secrets.map((k,i)=>k+'='+fields[i]).join('\n')+'\n',{flag:'wx',mode:0o600,flush:true});
 }
 if(!existsSync(adminFile)||!lstatSync(adminFile).isFile())bad();
 const lines=readFileSync(adminFile,'utf8').trim().split(/\r?\n/);
 if(lines.length!==secrets.length)bad();
 const cfg={};
 for(const line of lines){
  const m=line.match(/^([A-Z_]+)=([a-zA-Z0-9@._-]{1,96})$/);
  if(!m||!secrets.includes(m[1])||cfg[m[1]])bad();
  cfg[m[1]]=m[2];
 }
 const id=cfg.DSH_INSTANCE;
 if(!/^[a-f0-9]{20}$/.test(id)||cfg.ADMIN_EMAIL!=='admin@dsh.local'||!/^Q7a[a-f0-9]{48}$/.test(cfg.ADMIN_PASSWORD)||
   secrets.slice(2,6).some(k=>!/^[a-f0-9]{64}$/.test(cfg[k])))bad();
 const spec=plan(id);
 if(init&&!existsSync(file))writeFileSync(file,JSON.stringify(spec,null,2)+'\n',{flag:'wx',flush:true});
 try{
  if(!lstatSync(file).isFile()||!isDeepStrictEqual(JSON.parse(readFileSync(file,'utf8')),spec))bad();
 }catch{bad()}
 return {dir,adminFile,file,id,project:projectName(id),spec};
}
function dockerPath(){
 const candidates=[
  process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Programs','DockerDesktop','resources','bin','docker.exe'),
  join(process.env.ProgramFiles||'C:\\Program Files','Docker','Docker','resources','bin','docker.exe')
 ];
 const selected=candidates.find(p=>p&&isAbsolute(p)&&existsSync(p));
 if(!selected)throw Error('未找到 Docker Desktop。请先安装、启动并切换至 Linux 容器，或使用已有网关。');
 return selected;
}
// Never use an inherited remote Docker context or ambient Compose overrides.
async function docker(d,args,timeout=12000){
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
  !/^(?:DOCKER_|COMPOSE_)/i.test(k)&&!secrets.includes(k.toUpperCase())));
 const exe=dockerPath();
 try{
  const {stdout}=await exec(exe,['--host','npipe:////./pipe/docker_engine',...args],
   {cwd:d.dir,env,windowsHide:true,encoding:'utf8',maxBuffer:1024*1024,timeout});
  return stdout.trim();
 }catch(e){
  if(/port is already allocated|ports are not available|address already in use|bind.*18090/i.test(e.stderr||''))throw Error('本机端口 18090 被占用。不会接管现有服务。');
  throw Error('Docker 操作失败。请确认 Docker Desktop 在运行，使用 Linux 容器与新版 Compose，并能下载镜像。');
 }
}
function samePath(actual,expected){
 const norm=p=>String(p).replaceAll('\\','/').toLowerCase()
  .replace(/^\/(?:run\/desktop\/mnt\/host|mnt|host_mnt)\/([a-z])\//,'$1:/').replace(/\/+$/,'');
 return norm(actual)===norm(expected);
}
export function belongs(d,name,x,live){
 const expected=d.spec.services[name];
 const l=x.labels??{};
 if(!expected||x.name!=='/'+expected.container_name||x.image!==expected.image||
    l['io.dshkit.owner']!==d.id||l['com.docker.compose.project']!==d.project||
    l['com.docker.compose.service']!==name||!samePath(l['com.docker.compose.project.working_dir'],d.dir)||
    !samePath(l['com.docker.compose.project.config_files'],d.file))return false;
 function valid(ports){
  const entries=Object.entries(ports??{}).filter(([,v])=>v?.length);
  if(name!=='sub2api')return entries.length===0;
  const values=ports?.['8080/tcp'];
  return entries.length===1&&values?.length===1&&values[0].HostIp==='127.0.0.1'&&values[0].HostPort==='18090';
 }
 return valid(x.binding)&&(!live||x.running===true&&x.healthy==='healthy'&&valid(x.ports));
}
// Output is explicitly projected to avoid collecting Config.Env (contains passwords).
async function inspect(d,name,live){
 const fmt='{"name":{{json .Name}},"image":{{json .Config.Image}},"labels":{{json .Config.Labels}},"running":{{json .State.Running}},"healthy":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},"ports":{{json .NetworkSettings.Ports}},"binding":{{json .HostConfig.PortBindings}}}';
 const output=await docker(d,['container','inspect','--format',fmt,d.project+'-'+name],6000);
 if(!belongs(d,name,JSON.parse(output),live))throw Error('网关容器归属、运行状态或端口未通过验证。已停止。');
}
async function existing(d){
 const ids=await docker(d,['ps','-a','--filter','label=com.docker.compose.project='+d.project,'--format','{{.Names}}']);
 if(!ids)return 0;
 const entries=ids.split(/\r?\n/);
 for(const container of entries){
  const name=Object.keys(d.spec.services).find(n=>d.project+'-'+n===container);
  if(!name)bad();
  await inspect(d,name,false);
 }
 return entries.length;
}
async function compose(d,action){
 const args=['compose','--project-directory',d.dir,'--project-name',d.project,'--env-file',d.adminFile,'--file',d.file];
 await docker(d,[...args,...action],action[0]==='up'?1200000:120000);
}
export async function verifyStack(base){
 try{
  const d=descriptor(base);
  await inspect(d,'sub2api',true);
  return true;
 }catch{return false}
}
// Confirm that the gateway container can reach the intended two adapters.
// Only a nonce is placed on the Docker command line, never the bridge key.
export async function verifyUpstreams(base,lines){
 const d=descriptor(base);
 await inspect(d,'sub2api',true);
 for(const i of [0,1]){
  const nonce=hex(16),port=18191+i;
  const expected=createHmac('sha256',lines[i].apiKey).update('dsh-cli-chat/health/'+nonce).digest('hex');
  let actual;
  try{
   actual=await docker(d,['exec',d.project+'-sub2api','wget','-q','-T','5','-O','-','http://host.docker.internal:'+port+'/ready/'+nonce]);
  }catch{}
  if(actual!==expected)throw Error('容器无法确认本机适配器 '+port+' 的身份或连通性。请检查 Docker Desktop 网络，不要向局域网开放端口。');
 }
}
export async function startStack(base){
 const d=descriptor(base);
 if(await docker(d,['info','--format','{{.OSType}}'])!=='linux')throw Error('请切换到 Docker Desktop 的 Linux 容器模式。');
 await existing(d);
 await compose(d,['up','--detach','--wait','--wait-timeout','210']);
 await inspect(d,'sub2api',true);
 try{
  const r=await fetch(stackUrl+'/health',{signal:AbortSignal.timeout(6000),redirect:'error'});
  await r.body?.cancel();
  if(!r.ok)throw Error();
 }catch{throw Error('容器已启动，但本机端口 18090 暂未通过健康检查。请稍后重试。')}
 return {gatewayUrl:stackUrl,adminFile:d.adminFile,project:d.project};
}
export async function ensureStack(base){
 dockerPath();
 descriptor(base,true);
 return startStack(base);
}
export async function stopStack(base){
 const d=descriptor(base);
 if(await existing(d))await compose(d,['stop','--timeout','30']);
 return true;
}
