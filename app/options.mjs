import {existsSync} from 'node:fs';
import {join,resolve,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {boundCli,componentReport,chooseGateway,deployment,gatewayInfo,offerUpgrade} from './components.mjs';
import {render} from './updates.mjs';
import {inspectExisting} from './existing.mjs';
import {ensureCockpit} from './cockpit-setup.mjs';
export {deployment};
import {ensureCLI,version} from './deps.mjs';
import {ensureStack,startStack,stopStack,stackUrl,verifyUpstreams} from './stack.mjs';
import {startNative,stopNative,nativeUrl} from './native.mjs';
import {verifyServer} from './priority/gateway.mjs';
import {existing,demand,confirmLines,provision,withStack,installed,model,validatePlan} from './gateway.mjs';
import {chatState,setupRuntime,localChat,installChat,removeChat,enableCredit,disableCredit,worker,cockpitList} from './chat.mjs';

const say=console.log;
const unquote=s=>s.replace(/^"(.*)"$/,'$1');
function printStatus(s){
 say('  调度状态  '+(s.paused?'已暂停':s.preferred?'首选 '+s.preferred:'尚未启用')+'    最近检查  '+(s.lastCheck?new Date(s.lastCheck).toLocaleString():'无'));
 for(const role of ['A','B']){
  const entry=s.observations?.[role];
  if(entry)say('  '+role+'  '+entry.points+' 积分  ·  '+new Date(entry.sampled).toLocaleString()+(Date.now()-Date.parse(entry.sampled)>900000?'  已过期':''));
 }
 if(s.issue)say('  上次检查未完成  '+s.issue+'。旧记录不可视为实时余额。');
}
export async function liveGate(cfg,bridge,base,send=globalThis.fetch){
 const {plan,keys}=validatePlan(cfg);
 demand(plan.stack||plan.native,'仅对助手新建的专用网关运行首次检查。');
 const id=randomUUID();
 let previous=await bridge.counts(base),bound;
 for(const k of ['A','B','auto','auto']){
  const data={model,stream:false,max_tokens:64,messages:[{role:'user',content:'Reply with exactly OK.'}],...(k==='auto'?{prompt_cache_key:id}:{})};
  const r=await send(plan.gatewayUrl+'/v1/chat/completions',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+keys[k]},body:JSON.stringify(data),signal:AbortSignal.timeout(130000)});
  demand(r.ok,'网关线路 '+k+' 实际对话失败（HTTP '+r.status+'）。请检查模型权限、积分和本机适配器。未写入 DSH 聊天线路。');
  const answer=(await r.json()).choices?.[0]?.message?.content;
  demand(typeof answer==='string'&&answer.trim(),'网关没有返回文本，未写入聊天线路。');
  const now=await bridge.counts(base);
  const diff=now.map((n,i)=>n-previous[i]);
  demand(diff.every(n=>n===0||n===1)&&diff[0]+diff[1]===1,'自检中出现其他请求或统计不一致，请在网关空闲时重试。');
  const hit=diff[0]?'A':'B';
  if(k==='auto'){bound??=hit;demand(hit===bound,'同一会话的两次请求落在不同账号上，未启用自动线路。')}
  else demand(k===hit,'手动组实际使用的账号和配置不一致。');
  say('  ✓ '+k+' 实际命中 '+hit);
  previous=now;
 }
}
async function create(m,{yes},native,onlyGateway=false){
 const prior=deployment(m.base);
 demand(!prior||prior===(native?'native':'docker'),'已选定另一种部署。两种方式共用专用端口，不能交叉安装。');
 say(native?'\n  Windows x64 原生 · 无需 Docker 或 WSL。首次安装三个服务组件约 441 MB，已有组件会先校验。':'\n  Docker 可选模式 · 需要 Docker Desktop 和 Linux 容器。');
 if(!onlyGateway){
  say('  使用官方 CLI 独立登录两个国际站账号。双登录为实验功能，写入 DSH 前必须通过在线测试。');
  say('  仅支持文本。工具调用通过文本转换，输出可能整段出现。端口 18090、18191、18192 仅绑定本机。');
 }else say('  仅安装并启动本机网关，不注册聊天，不提交对话。网关仅监听本机 18090。');
 if(native)say('  PostgreSQL 端口 15432，Redis 端口 16379。所有数据保存在本用户目录，不安装系统服务。');
 if(!onlyGateway)say('  创建独立 PostgreSQL、Redis 和 Sub2API。网关本地记账初始值为零时增加 1000，仅用于此专用实例。');
 say('  第一次启动后登录 '+(native?nativeUrl:stackUrl)+'，自行阅读并处理网关条款。不要把管理凭据发送给他人。');
 if(!await yes(onlyGateway?'  安装并启动工具箱的专用网关？':'  接受以上环境和本地记账设置并开始？'))return;
 const st=native?await startNative(m.base,true):await ensureStack(m.base);
 say('  服务已启动。请访问 '+st.gatewayUrl);
 say('  管理账号和密码在本机文件 '+st.adminFile+' 的 ADMIN_EMAIL 与 ADMIN_PASSWORD 两行。');
 if(onlyGateway){say('  完成本机首次设置后用 7 接入聊天。');return}
 if(!await yes('  请在浏览器完成本机网关首次设置和条款确认。已完成？'))return;
 await withStack(m.base,async()=>true,native);
 setupRuntime(m,true);
 await ensureCLI(m.app,join(m.base,'cli-'+version));
 const bridge=await installed(m.base,'cli-chat.mjs');
 say('  分别授权聊天账号 A 和 B。若登录串号将停止，搜索绑定仍有校验保护。');
 const lines=await bridge.enroll(m.base,()=>yes('  两个登录名与 A 和 B 的顺序均正确，继续？'),native);
 await bridge.startBridges(m.base);
 if(native)demand(await bridge.checkBridges(m.base),'本机双账号适配器身份检查失败。');
 else await verifyUpstreams(m.base,lines);
 const cfg=await withStack(m.base,(api,meta)=>provision(api,meta,lines,m.base),native);
 await confirmLines(cfg);
 say('  首次验收将向 A、B、自动、自动各发送一次简短对话，可能消耗积分。请保持该网关空闲。');
 if(!await yes('  同意运行四次实际对话并核对账号命中？')){say('  尚未改动 DSH 聊天配置。可重新执行此菜单继续。');return}
 await liveGate(cfg,bridge,m.base);
 return cfg;
}
async function credit(m,{ask,yes}){
 const {plan}=await localChat(m);
 const cli=await ensureCockpit({ask,yes},{customCli:boundCli(m.base)});
 if(!cli)return;
 say('  请在同一 Windows 用户下打开 Cockpit Tools，登录两个 WorkBuddy AI 国际版账号并保持托盘运行。');
 if(!await yes('  两个账号的积分均可正常刷新，继续绑定？'))return;
 const accounts=await cockpitList(cli);
 for(const [i,a] of accounts.entries())say('  '+(i+1)+'  '+a.label);
 const selected={};
 for(const role of ['A','B']){
  const line=plan.bySlot[role];
  let i=line.cockpit?accounts.findIndex(a=>a.id===line.cockpit):Number(await ask('  网关账号 ID '+line.id+'（手动 '+role+'）对应哪一个编号？  '))-1;
  demand(accounts[i]?.id,'未找到对应的国际站账号。');
  selected[role]=accounts[i].id;
  say('  '+role+'  网关 ID '+line.id+' → '+accounts[i].label);
 }
 demand(selected.A!==selected.B,'两个账号不能相同。');
 say('  首次优先余额较高者。切换需满足差额门槛、两次采样和 60 分钟最短驻留。');
 if(!await yes('  已核对账号归属，允许调整这两个网关账号的优先级并启用积分调度？'))return;
 const r=await enableCredit(m,cli,selected);
 say('  已启用，备份位于 '+r.backup);
 printStatus(r.result);
}
export async function options(m,op,ui){
 const {ask,yes}=ui;
 const st=chatState(m);
 if(op==='15'){
  const report=await componentReport(m.base);
  const sel=await ask('  1  单独准备 Sub2API    2  单独准备 Cockpit Tools    回车返回  ');
  if(sel==='1'){
   const row=report.gateway;
   if(row.blocked)throw Error('网关检测失败。请先检查安装记录。');
   if(row.kind==='docker'||row.kind==='native'&&row.installed){
    say('  保留已装组件。可选 10 启动或 16 检查更新。');return;
   }
   if(row.kind==='external'&&row.compatible){
    say('  可直接复用。需要接入 DSH 时请选 7。');return;
   }
   if(st.foreign||st.chat){say('  已有同名聊天线路。请先核实其原有网关，未另装。');return}
   if(await chooseGateway(row,ui)==='native')await create(m,ui,true,true);
  }else if(sel==='2'){
   if(report.cockpit.blocked)throw Error('组件检测失败。请先核实本机 Cockpit Tools 安装。');
   const cli=await ensureCockpit(ui,{customCli:boundCli(m.base)});
   if(cli)say('  已找到兼容组件。需要调度时请在桌面端登录两个账号，再用 8 绑定。');
  }
 }else if(op==='16'){
  say('  正在只读检查本机和 GitHub 稳定发布。不会提交对话或发送本机版本及账号。');
  await offerUpgrade(m.base,ui,await componentReport(m.base,true));
 }else if(op==='8'){
  demand(st.chat&&!st.control,'请先安装双账号聊天，已启用的积分调度无需再次接管。');
  if(await yes('  已退出 DSH 并准备启用积分调度？'))await credit(m,ui);
 }else if(op==='9'){
  if(existsSync(join(m.base,'priority','worker.mjs')))printStatus(await worker(m,'status'));
  if(st.chat){
   const config=await localChat(m);
   await verifyServer(config.plan);
   if(config.plan.stack||config.plan.native)demand(await (await installed(m.base,'cli-chat.mjs')).checkBridges(m.base),'双账号适配器不在线。请选 10 启动。');
   await confirmLines(config);
   say('  ✓ 三条线路的本机密钥和目标模型校验通过，未提交对话。');
   if(st.control&&await yes('  用 Cockpit 预览两号当前缓存？不会更改优先级。')){
    const x=await worker(m,'preview');
    say('  以下仅为预览，首选设置未改动。');printStatus(x);
   }
  }else say('  暂无本助手管理的聊天线路。');
 }else if(op==='10'){
  const kind=deployment(m.base);
  demand(kind,'没有本工具创建的网关。可选 7 新建原生部署。');
  if(!await yes('  启动本助手的 '+(kind==='native'?'Windows 原生':'Docker')+' 网关与本机适配器？'))return;
  if(kind==='native')await startNative(m.base);
  else await startStack(m.base);
  if(existsSync(join(m.base,'cli-accounts','binding.json'))){
   setupRuntime(m,true);
   await (await installed(m.base,'cli-chat.mjs')).startBridges(m.base);
   say('  网关和两个适配器已启动。');
  }else say('  网关已启动，请选 '+(kind==='native'?'7':'14')+' 完成双账号授权。');
 }else if(op==='11'){
  if(!await yes('  确认已结束本助手网关上的会话，停止专用服务并保留数据？'))return;
  const kind=deployment(m.base);
  demand(kind,'未找到本助手创建的网关。');
  if(kind==='native')await stopNative(m.base);
  else await stopStack(m.base);
  if(existsSync(join(m.base,'cli-chat.mjs')))demand(await (await installed(m.base,'cli-chat.mjs')).stopBridges(m.base),'本地适配器未能完全停止。');
  say('  已停止本助手的专用服务。');
 }else if(op==='12'){
  if(await yes('  已退出 DSH 且网关在线，恢复两号原有优先级 0/0 并移除积分调度？')){
   const backup=await disableCredit(m);
   say('  积分调度已停用。'+(backup?'备份位于 '+backup:''));
  }
 }else if(op==='13'){
  demand(st.chat&&!st.control,'请先停用积分调度，并确认助手已安装双账号聊天。');
  if(await yes('  已退出 DSH，撤销三条聊天线路及本工具对应密钥？'))say('  聊天设置已恢复，网关数据保留。备份位于 '+await removeChat(m));
 }else if(op==='6'||op==='7'||op==='14'){
  demand(!st.foreign&&!st.chat,'已检测到同名聊天配置。本助手不会覆盖或重复安装。');
  if(!await yes('  已完全退出 DSH，准备接入两条手动线路和一条自动线路？'))return;
  let cfg;
  if(op==='6'){
   const root=unquote(await ask('  输入本机已有的 Sub2API 目录（含 app 和 config）  '));
   demand(isAbsolute(root),'请输入绝对路径。');
   const hit=await inspectExisting(resolve(root));
   demand(hit?.compatible,hit?.reason||'未找到可复用的本机部署。');
   cfg=await existing(hit.path);
   await confirmLines(cfg);
  }else if(op==='7'){
   say('  正在检查已有网关和本机三条模型线路，不提交对话。');
   const row=await gatewayInfo(m.base);
   for(const line of render(row))say(line);
   const mode=await chooseGateway(row,ui);
   if(!mode)return;
   if(mode==='reuse'){
    cfg=await existing(row.path);
    await confirmLines(cfg);
   }else cfg=await create(m,ui,true);
  }else cfg=await create(m,ui,false);
  if(!cfg)return;
  const setDefault=await yes('  将自动线路设为默认聊天模型？选择 N 保留现有默认模型。');
  say('  聊天已配置。备份位于 '+await installChat(m,cfg,setDefault));
  say('  可继续选 8 安装积分调度。完成后重启 DSH。');
 }else say('  请选择菜单中的数字。');
}
