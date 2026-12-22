// Experimental, opt-in CLI adapter. No upstream credentials or browser state
// are read: account identity comes from the CLI's initialize control response.
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID,randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync,existsSync,mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {join,resolve,parse,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const model='deepseek-v4.1-flash',ports=[18191,18192];
const source=fileURLToPath(import.meta.url);
const dataDir=base=>join(base,'cli-accounts');
const localFile=base=>join(dataDir(base),'binding.json');
const helpers=base=>import(pathToFileURL(join(base,'plugin','account.mjs')));
const options=['--tools','','--strict-mcp-config','--no-session-persistence','--setting-sources','user'];
const fail=(message,status=502)=>{throw Object.assign(new Error(message),{status})};
const digest=s=>createHash('sha256').update(s).digest('hex');

export function accountFrom(a){
 const uid=a?.userId||a?.uid;
 if(typeof uid!=='string'||!/^[\w-]{1,120}$/.test(uid)||!a?.userName)return null;
 return {key:digest('DSH-Search-Kit-v1|'+uid),cockpit:'workbuddy_ai_'+digest(JSON.stringify([uid,null])),
  label:String(a.userName).split('@')[0].replace(/[^a-z0-9_.-]/ig,'').slice(0,45)};
}
export function distinct(first,second,repeat,searchBefore,searchAfter){
 if(!first||!second||!repeat||first.key!==repeat.key||first.key===second.key||searchBefore?.key!==searchAfter?.key)
  fail('国际站两次登录未能独立保留，或影响了搜索登录。双账号桥未启用。请检查官方登录并使用已有网关。');
}
async function profile(base,slot){
 const pkg=await helpers(base);
 if(!existsSync(pkg.cli))fail('请先安装国际版 CLI。');
 const cwd=join(dataDir(base),slot,'work'),home=join(dataDir(base),slot,'home');
 const env={...pkg.makeEnv(process.execPath),USERPROFILE:home,HOME:home,HOMEDRIVE:parse(home).root.slice(0,2),
  HOMEPATH:home.slice(2),APPDATA:join(home,'AppData','Roaming'),LOCALAPPDATA:join(home,'AppData','Local'),
  CODEBUDDY_CONFIG_DIR:join(home,'.codebuddy'),TEMP:join(home,'temp'),TMP:join(home,'temp')};
 for(const path of [cwd,env.APPDATA,env.LOCALAPPDATA,env.CODEBUDDY_CONFIG_DIR,env.TEMP])mkdirSync(path,{recursive:true});
 return {cwd,env,cli:pkg.cli};
}
const quota=e=>/insufficient (?:credits?|balance)|credits? (?:exhausted|insufficient)|积分不足|额度不足|积分已用完|quota exceeded/i.test(e);

// Keep the account check and any following submission inside the same child.
async function run(base,slot,pinned,prompt,signal){
 const {cwd,cli,env}=await profile(base,slot);
 const args=[cli,'-p',...options,'--permission-mode','dontAsk','--max-turns','1','--model',model,
  '--input-format','stream-json','--output-format','stream-json','--verbose'];
 const id=randomUUID();
 const child=spawn(process.execPath,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 let identity=null,started=false,error,result='',usage={},count=0,finished=false;
 const abort=(status=504)=>{if(!error)error=status;child.kill()};
 const cancel=()=>abort(499);
 const timer=setTimeout(()=>abort(),prompt?110000:24000);
 const done=new Promise(resolve=>{child.once('close',resolve);child.once('error',()=>{error=502;resolve()})});
 child.stdin.on('error',()=>{});
 createInterface({input:child.stdout}).on('line',line=>{
  if(error)return;
  if((count+=line.length)>8*1024*1024)return abort(502);
  let frame;try{frame=JSON.parse(line)}catch{return}
  if(frame.type==='control_response'&&frame.response?.request_id===id&&!started){
   started=true;
   if(frame.response.subtype==='success')identity=accountFrom(frame.response.response?.account);
   if(!prompt)return child.stdin.end();
   if(!identity||identity.key!==pinned)return abort(503);
   if(signal?.aborted)return abort(499);
   child.stdin.end(JSON.stringify({type:'user',session_id:id,parent_tool_use_id:null,message:{role:'user',content:prompt}})+'\n');
   return;
  }
  if(!prompt||!started||!identity)return;
  if(frame.type==='assistant'&&Array.isArray(frame.message?.content)&&frame.message.content.some(part=>part.type==='tool_use'))return abort(502);
  if(frame.type==='error'||frame.type==='result'&&frame.is_error||frame.type==='assistant'&&(frame.isApiErrorMessage||frame.error))
   return abort(quota(JSON.stringify(frame))?429:502);
  if(frame.type==='result'&&typeof frame.result==='string'){
   result=frame.result;usage=frame.usage||{};finished=true;
  }
 });
 signal?.addEventListener('abort',cancel,{once:true});
 child.stdin.write(JSON.stringify({type:'control_request',request_id:id,request:{subtype:'initialize'}})+'\n');
 if(signal?.aborted)cancel();
 try{
  await done;
  if(!prompt)return error?null:identity;
  if(error||!finished||!result.trim())fail('国际站登录不匹配、调用失败或没有返回内容。',error||502);
  return {text:result,usage};
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel)}
}
function bindings(base){
 const rows=JSON.parse(readFileSync(localFile(base),'utf8'));
 if(!Array.isArray(rows)||rows.length!==2||rows[0]?.key===rows[1]?.key||rows[0]?.apiKey===rows[1]?.apiKey||
  !rows.every(x=>/^[a-f0-9]{64}$/.test(x.key)&&/^workbuddy_ai_[a-f0-9]{64}$/.test(x.cockpit)&&/^sk-[\w-]{43}$/.test(x.apiKey)))
  fail('双账号本地绑定文件异常。');
 return rows;
}
export async function enroll(base,confirm=async()=>true,native=false){
 const pkg=await helpers(base);
 mkdirSync(pkg.cwd,{recursive:true});mkdirSync(join(base,'search-profile'),{recursive:true});
 const before=await pkg.identity(process.execPath);
 const prior=existsSync(localFile(base))?bindings(base):null;
 async function login(slot,i){
  const {cwd,env,cli}=await profile(base,slot);
  let who=await run(base,slot);
  if(!who||(prior&&who.key!==prior[i].key)){
   console.log('  请为聊天 '+slot+' 选择 Log in via International Site。授权后输入 /exit。');
   const r=spawnSync(process.execPath,[cli,...options],{cwd,env,stdio:'inherit'});
   if(r.error)fail('无法打开官方登录界面。');
   who=await run(base,slot);
  }
  if(!who||prior&&who.key!==prior[i].key)fail('未确认聊天 '+slot+' 的国际站登录。已有绑定不会被替换。');
  console.log('  聊天 '+slot+' 登录名  '+who.label);
  return who;
 }
 const a=await login('A',0);
 if((await pkg.identity(process.execPath))?.key!==before?.key)fail('聊天登录改变了共享 CLI 登录。已拒绝启用，请检查搜索账号。');
 const b=await login('B',1);
 distinct(a,b,await run(base,'A'),before,await pkg.identity(process.execPath));
 if(!await confirm())fail('已取消账号绑定。');
 const rows=[a,b].map((who,i)=>({key:who.key,cockpit:who.cockpit,apiKey:prior?.[i].apiKey||'sk-'+randomBytes(32).toString('base64url')}));
 const file=localFile(base),tmp=file+'.'+randomUUID();
 writeFileSync(tmp,JSON.stringify(rows),{flag:'wx',mode:0o600,flush:true});renameSync(tmp,file);
 return rows.map(({apiKey,cockpit},i)=>({apiKey,cockpit,baseUrl:'http://'+(native?'127.0.0.1':'host.docker.internal')+':'+ports[i]+'/v1'}));
}

export function makePrompt(input){
 if(input?.model!==model||!Array.isArray(input.messages)||!input.messages.length)fail('请求模型或对话无效。',400);
 const messages=input.messages.map(({role,content,tool_calls,tool_call_id})=>{
  if(Array.isArray(content)){
   if(content.some(b=>b.type!=='text'||typeof b.text!=='string'))fail('实验 CLI 仅支持文本。',400);
   content=content.map(b=>b.text).join('\n');
  }
  if(content!=null&&typeof content!=='string')fail('消息必须是文本。',400);
  return {role,content,tool_calls,tool_call_id};
 });
 const tools=input.tool_choice==='none'?[]:(input.tools||[]).filter(x=>x?.type==='function'&&/^[\w.-]{1,128}$/.test(x.function?.name));
 const directive=tools.length?'如需调用外部工具，只输出 JSON 对象 {"dsh_call":{"name":"工具名称","arguments":{}}}，名称必须来自 tools，每次一个。否则直接回答。':'请直接回答。';
 const prompt='作为外层聊天应用的文本推理引擎，按以下 JSON 对话的角色与先后顺序生成下一条助手消息。仅在应用中请求工具，不可自行操作本机。'+directive+'\n'+JSON.stringify({messages,tools});
 if(prompt.length>450000)fail('请求过长。',413);
 return {prompt,tools};
}
export function completion(text,tools,usage={}){
 const message={role:'assistant',content:text};
 let parsed;
 try{parsed=JSON.parse(text.trim().replace(/^`{3}(?:json)?\s*|\s*`{3}$/gi,''))}catch{}
 if(parsed?.dsh_call&&tools.length){
  const {name,arguments:args}=parsed.dsh_call;
  if(!tools.some(t=>t.function.name===name)||!args||typeof args!=='object'||Array.isArray(args))fail('模型请求了未声明的工具或参数错误。');
  message.content=null;message.tool_calls=[{id:'call_'+randomUUID().replaceAll('-',''),type:'function',function:{name,arguments:JSON.stringify(args)}}];
 }
 const tokens=n=>Number.isSafeInteger(n)&&n>=0?n:0;
 const p=tokens(usage.input_tokens),c=tokens(usage.output_tokens);
 return {id:'chatcmpl-'+randomUUID(),created:Math.floor(Date.now()/1000),model,object:'chat.completion',
  choices:[{index:0,message,finish_reason:message.tool_calls?'tool_calls':'stop'}],
  usage:{prompt_tokens:p,completion_tokens:c,total_tokens:p+c}};
}
function send(res,obj,stream){
 if(!stream){res.writeHead(200,{'content-type':'application/json; charset=utf-8'});return res.end(JSON.stringify(obj))}
 const {choices,usage,...meta}=obj,choice=choices[0],delta={...choice.message};
 if(delta.tool_calls)delta.tool_calls=delta.tool_calls.map((tc,index)=>({...tc,index}));
 const frame=(delta,finish_reason,final={})=>'data: '+JSON.stringify({...meta,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}],...final})+'\n\n';
 res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store'});
 res.end(frame(delta,null)+frame({},choice.finish_reason,{usage})+'data: [DONE]\n\n');
}
function authorized(req,key){
 const expected=Buffer.from('Bearer '+key),actual=Buffer.from(req.headers.authorization||'');
 return actual.length===expected.length&&timingSafeEqual(actual,expected);
}
const proof=(key,id)=>createHmac('sha256',key).update('dsh-cli-chat/health/'+id).digest('hex');
export function server(key,execute,stop){
 let active=0,completed=0;
 return createServer(async(req,res)=>{
  const rejected=status=>{
   if(res.destroyed||res.writableEnded)return;
   res.writeHead(status,{'content-type':'application/json'});
   res.end(JSON.stringify({error:{message:status===429?'insufficient credits':'local adapter unavailable',type:status===429?'insufficient_quota':'adapter_error',code:status}}));
  };
  if(req.headers.origin)return rejected(401);
  const nonce=req.url?.match(/^\/ready\/([a-f0-9]{32})$/)?.[1];
  if(req.method==='GET'&&nonce)return res.end(proof(key,nonce));
  if(!authorized(req,key))return rejected(401);
  if(req.method==='GET'&&req.url==='/health')return res.end('ready');
  if(req.method==='GET'&&req.url==='/completed')return res.end(String(completed));
  if(req.method==='POST'&&req.url==='/stop'){res.end('stopping');stop();return}
  if(req.method==='GET'&&req.url==='/v1/models'){
   res.setHeader('content-type','application/json');return res.end(JSON.stringify({object:'list',data:[{id:model,object:'model',owned_by:'local'}]}));
  }
  if(req.method!=='POST'||req.url!=='/v1/chat/completions')return rejected(404);
  if(active>=2)return rejected(503);
  active++;
  try{
   const signal=new AbortController();
   res.once('close',()=>{if(!res.writableEnded)signal.abort()});
   let n=0;const chunks=[];
   for await(const b of req){if((n+=b.length)>2*1024*1024)return rejected(413);chunks.push(b)}
   let input;
   try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return rejected(400)}
   const {prompt,tools}=makePrompt(input);
   const {text,usage}=await execute(prompt,signal.signal);
   send(res,completion(text,tools,usage),input.stream===true);
   completed++;
  }catch(e){rejected(e.status||502)}finally{active--}
 });
}
async function request(port,key,action){
 try{
  // Probe the port without sending the bridge key to an unrelated listener.
  const id=randomBytes(16).toString('hex');
  const check=await fetch('http://127.0.0.1:'+port+'/ready/'+id,{signal:AbortSignal.timeout(1400),redirect:'error'});
  if(!check.ok||await check.text()!==proof(key,id))return false;
  if(action==='health')return true;
  const res=await fetch('http://127.0.0.1:'+port+'/'+action,{method:action==='stop'?'POST':'GET',headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(1400),redirect:'error'});
  if(action==='completed'&&res.ok)return Number(await res.text());
  return res.ok&&(await res.text())===(action==='stop'?'stopping':'ready');
 }catch{return false}
}
export async function counts(base){
 const rows=bindings(base);
 const result=await Promise.all(ports.map((port,i)=>request(port,rows[i].apiKey,'completed')));
 if(!result.every(Number.isSafeInteger))fail('本机适配器计数不可用。请重新启动双账号适配器。');
 return result;
}
export async function checkBridges(base){
 try{const rows=bindings(base);return (await Promise.all(ports.map((port,i)=>request(port,rows[i].apiKey,'health')))).every(Boolean)}catch{return false}
}
export async function stopBridges(base){
 if(!existsSync(localFile(base)))return true;
 const rows=bindings(base);
 await Promise.all(ports.map((port,i)=>request(port,rows[i].apiKey,'stop')));
 await delay(250);
 return !(await Promise.all(ports.map((port,i)=>request(port,rows[i].apiKey,'health')))).some(Boolean);
}
export async function startBridges(base){
 if(await checkBridges(base))return true;
 bindings(base);
 const script=join(base,'cli-chat.mjs');
 if(!existsSync(script))fail('本地适配器尚未部署。');
 const child=spawn(process.execPath,[script,'--serve'],{cwd:base,windowsHide:true,detached:true,stdio:'ignore'});
 let failed=false;
 child.on('error',()=>{failed=true});child.unref();
 for(let i=0;i<35&&!failed&&child.exitCode==null;i++){
  await delay(230);
  if(await checkBridges(base))return true;
 }
 fail('无法启动双账号适配器，请检查本机 18191 和 18192 端口。');
}
async function serve(base){
 const rows=bindings(base);
 const pool=[];
 const stop=()=>{for(const s of pool)s.close()};
 for(const [i,slot] of ['A','B'].entries()){
  const {apiKey,key}=rows[i];
  const s=server(apiKey,(prompt,signal)=>run(base,slot,key,prompt,signal),stop);
  pool.push(s);
  s.on('error',()=>{stop();process.exitCode=1});
  s.listen(ports[i],'127.0.0.1');
 }
}
if(process.argv[2]==='--serve'&&resolve(process.argv[1])===source)await serve(dirname(source));
