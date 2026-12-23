import {createInterface} from 'node:readline/promises';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {manager} from './manage.mjs';
import {chatState} from './chat.mjs';
import {options} from './options.mjs';
import {componentReport} from './components.mjs';
import {ensureCLI,version} from './deps.mjs';
const say=console.log;
const ask=async prompt=>{
 const rl=createInterface({input:process.stdin,output:process.stdout});
 try{return (await rl.question(prompt)).trim()}finally{rl.close();process.stdin.pause()}
};
const yes=async prompt=>/^(y|yes|是)$/i.test(await ask(prompt+' [y/N] '));
function showError(e){
 const t=e?.message||'';
 if(/^(?:[\u3400-\u9fff]|DSH |Docker |CLI |Cockpit Tools |Sub2API |Windows |PostgreSQL |Redis )/.test(t)&&!t.includes('\n'))say('  '+t);
 else say('  操作未完成。'+(e?.safeCode||e?.code?'错误码 '+(e.safeCode||e.code)+'。':'')+'请检查 DSH 版本、目录权限、服务状态和网络情况。');
}
async function status(m){
 const s=m.inspect(),cfg=m.getCfg();
 say('\n  DSH 工具箱  2.0 RC5  /  Windows');
 say('  桌面版 '+m.version+'    网页读取 '+(s.web?.config?.fetchProvider||'沿用 DSH 默认'));
 say('  '+m.file);
 say('  搜索   '+(s.conflict?'已有其他同名搜索插件。本工具不会接管。':s.active?(cfg.mode==='dual'&&cfg.pin?'双引擎 · Exa + WorkBuddy AI 国际版':'仅 Exa'):'未安装'));
 const cs=chatState(m);
 say('  聊天   '+(cs.foreign?'已有独立配置，保持原状':cs.chat?'双账号已接入':'未安装')+'    本工具积分调度   '+(cs.control?'已注册':'未安装'));
 if(s.active&&cfg.aliases)say('  已保留原 Exa MCP。新高级入口名为 dsh_exa_advanced。');
 return s;
}
function result(r,enabled){
 say(enabled?'\n  设置已完成。请启动或完全重启 DSH。':'\n  已还原原搜索配置，保留本地组件和登录。请重启 DSH。');
 if(r.backup)say('  操作前的配置备份保存在 '+r.backup);
}
async function dual(m,force){
 say('\n  将安装或复用 CodeBuddy Code '+version+'，绑定一个国际站账号。');
 say('  使用 WorkBuddy 搜索会消耗积分。只安装、检查登录不会主动发起搜索。');
 if(!await yes('  已完全退出 DSH，继续设置双引擎？'))return;
 const account=await m.prepare();
 await ensureCLI(m.app,join(m.base,'cli-'+version));
 let who=await account.identity(process.execPath);
 if(!who||force){
  say('\n  在 CodeBuddy Code 中选择 Log in via International Site。');
  say('  如已进入对话，可输入 /login。切换账号前可用 /logout 退出旧登录。');
  say('  CLI 登录可能与本机其他 CodeBuddy 终端共享。请先确认浏览器中的账号。');
  say('  授权后在命令行输入 /exit 回到此处。若 /logout 直接退出，请再次选 1。');
  if(!await yes('  现在打开官方登录界面？'))return;
  const run=spawnSync(process.execPath,[account.cli,'--tools','WebSearch','--strict-mcp-config','--no-session-persistence','--setting-sources','user'],{env:account.makeEnv(process.execPath),cwd:account.cwd,stdio:'inherit'});
  if(run.error)throw Error('无法启动登录界面。请检查安装目录和 Git for Windows。');
  who=await account.identity(process.execPath);
 }
 if(!who)throw Error('没有检测到有效的国际站登录。未启用新的搜索配置。可重新选择 1，或选择 2 先使用 Exa。');
 say('\n  当前 CLI 登录名（邮箱前缀）  '+who.label);
 if(!await yes('  确认这是要用于搜索的国际站账号？')){say('  未修改搜索配置。需要更换登录时请选 4。');return}
 result(await m.install('dual',who.key),true);
}
async function diagnose(m,s){
 m.check(s);
 if(!s.active){say('  请先用 1 或 2 安装。');return}
 const load=f=>import(pathToFileURL(join(m.dir,f+'.mjs')));
 const cfg=m.getCfg(),account=await load('account');
 const dual=cfg.mode==='dual'&&!!cfg.pin;
 say('\n  检查配置与模块，不调用聊天模型。');
 if((await load('index')).name!=='web-search-international')throw Error('插件未正确安装，请重新选择安装模式。');
 say('  ✓ 搜索入口与插件文件正常。');
 if(dual){
  const a=await account.identity(account.resolveNode());
  say(a&&a.key===cfg.pin?'  ✓ 国际站 CLI 当前登录与绑定账号一致。':'  ! 登录缺失或账号不匹配。请选 4 重新登录，未提交检索词。');
 }
 if(!await yes('  用固定公开关键词测试两次 Exa？不会调用 WorkBuddy。'))return;
 const {makeExa}=await load('exa'),{createRouter}=await load('router');
 const route=createRouter({exa:makeExa(),exaOnly:true});
 for(const advanced of [false,true]){
  const r=await route({query:'Python pathlib official documentation',advanced,options:{numResults:3,...advanced?{includeDomains:['docs.python.org']}:{}}});
  say('  '+(r.sources.length?'✓ ':'! ')+r.content+' · '+r.sources.length+' 个来源');
 }
}
async function main(){
 const m=await manager();
 if(['--components','--check-updates'].includes(process.argv[2])){await componentReport(m.base,process.argv[2]==='--check-updates');return}
 if(process.argv[2]==='--status'){await status(m);return}
 for(;;){
  const s=await status(m);
  say('\n  联网搜索\n   1   Exa + WorkBuddy AI 国际版\n   2   仅 Exa（免登录）\n   3   诊断登录与 Exa 搜索\n   4   重新绑定搜索账号\n   5   恢复原搜索设置\n\n  双账号聊天与积分（可选）\n   6   接入本机已有的双账号 Sub2API\n   7   自动复用或安装 Sub2API，接入双账号（推荐）\n   8   复用或安装 Cockpit Tools，绑定积分调度\n   9   检查聊天线路，查看积分与首选账号\n  10   启动本助手的网关与适配器\n  11   停止专用网关与适配器，保留数据\n  12   停用积分调度，恢复原优先级\n  13   撤销本工具安装的三条聊天线路\n  14   Docker 新建网关（可选，实验）\n\n  可选组件管理\n  15   检测本机组件，按需单独安装\n  16   检查更新，选择是否升级\n   0   退出\n');
  const op=await ask('  输入数字后回车  ');
  if(op==='0'||!op)return;
  try{
   if(['1','2','3','4','5'].includes(op))m.check(s);
   if(op==='1'||op==='4')await dual(m,op==='4');
   else if(op==='2'){
    if(await yes('  已完全退出 DSH，启用仅 Exa 模式？'))result(await m.install('exa'),true);
   }else if(op==='3')await diagnose(m,s);
   else if(op==='5'){
    if(!s.active)say('  当前无需还原。');
    else if(await yes('  已完全退出 DSH，恢复原搜索设置？'))result(m.disable(),false);
   }else await options(m,op,{ask,yes});
  }catch(e){showError(e)}
  await ask('\n  按回车返回菜单  ');
 }
}
main().catch(e=>{showError(e);process.exitCode=1});
