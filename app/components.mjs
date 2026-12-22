import {existsSync,readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {locateExisting} from './existing.mjs';
import {inspectNative,upgradeNative} from './native-upgrade.mjs';
import {cockpitPackage,detectCockpit,ensureCockpit} from './cockpit-setup.mjs';
import {checkReleases,actionFor,render,versionNumber} from './updates.mjs';

const manifest=JSON.parse(readFileSync(new URL('./native-packages.json',import.meta.url),'utf8'));
export const gatewayVersion=versionNumber(manifest.sub2api.url.split('/').at(-2));
if(!gatewayVersion)throw Error('网关版本清单无效。');
function config(base,...names){
 try{return JSON.parse(readFileSync(join(base,...names),'utf8').replace(/^\uFEFF/,''))}
 catch{return null}
}
export function boundCli(base){
 const path=config(base,'priority.json')?.cockpitCli;
 return typeof path==='string'&&isAbsolute(path)&&existsSync(path)?path:undefined;
}
export function deployment(base){
 const win=existsSync(join(base,'native','admin.env')),docker=existsSync(join(base,'stack','admin.env'));
 if(win&&docker)throw Error('检测到两套专用部署。为避免冲突，已停止。请核对数据目录。');
 return win?'native':docker?'docker':null;
}
export async function gatewayInfo(base,probe={}){
 const kind=deployment(base);
 const row={id:'gateway',name:'Sub2API',target:gatewayVersion,canUpgrade:false,kind};
 if(kind==='docker'){
  const image=config(base,'stack','compose.json')?.services?.sub2api?.image;
  const version=typeof image==='string'&&image.startsWith('weishaw/sub2api:')?versionNumber(image.split(':')[1]):null;
  return {...row,version,detail:'已选择 Docker。显示 Compose 记录，未检查运行中的容器。用 14 继续或 10 启动。'};
 }
 if(kind==='native'){
  const info=await (probe.inspectNative||inspectNative)(base);
  return {...row,...info,detail:!info.installed?'原生安装尚未完成，可选 7 继续。':
   info.compatible?'工具箱原生网关，复用现有程序和数据。':'原生网关尚未通过兼容检查。请先核对组件和备份。'};
 }
 const candidate=await (probe.locateExisting||locateExisting)(base);
 if(!candidate)return {...row,state:'未发现',detail:'可选 7 安装 Windows 原生版，自定义位置可用 6。'};
 return {...row,...candidate,kind:'external',detail:(candidate.compatible?'可复用已有双账号网关。':candidate.reason||'未通过兼容检查。')+'  '+candidate.path};
}
export async function cockpitInfo(base,probe={}){
 const current=await (probe.detectCockpit||detectCockpit)(boundCli(base));
 return {...current,id:'cockpit',name:'Cockpit Tools',target:cockpitPackage.version,
  state:current.status==='missing'?'未发现':'版本未知',
  canUpgrade:current.canUpgrade??(!!current.cli&&current.status!=='missing'&&actionFor(current.version,cockpitPackage.version).offer),
  detail:current.status==='missing'?'可选 15 单独安装，或在启用积分调度时选 8。':
   (current.status==='compatible'?'可复用。':current.reason||'需要检查兼容性。')+(current.cli?'  '+current.cli:'')};
}
export async function componentReport(base,network=false,probe={}){
 const safe=(promise,id,name,target)=>promise.catch(()=>({id,name,target,detail:'本机检测未完成，请核对安装记录。本次不会覆盖。',blocked:true}));
 const [gateway,cockpit,latest]=await Promise.all([
  safe(gatewayInfo(base,probe),'gateway','Sub2API',gatewayVersion),
  safe(cockpitInfo(base,probe),'cockpit','Cockpit Tools',cockpitPackage.version),
  network?(probe.checkReleases||checkReleases)():null
 ]);
 for(const row of [gateway,cockpit])for(const line of render(row,latest?.[row.id]))console.log(line);
 return {gateway,cockpit,latest};
}
// Only an explicit user selection reaches an installer. Both implementations
// recheck their local target and ask for confirmation before writing.
export async function offerUpgrade(base,ui,report,ops={}){
 const actions=[report.gateway,report.cockpit].filter(row=>!row.blocked&&row.canUpgrade&&
  actionFor(row.version,row.target).offer&&(row.id==='cockpit'||row.kind==='native'));
 if(!actions.length){console.log('  当前没有可由本工具升级的组件。未修改本机。');return}
 for(const [index,row] of actions.entries())console.log('  '+(index+1)+'  '+row.name+'   '+row.version+' → '+row.target);
 const answer=await ui.ask('  选择要升级的编号，直接回车仅查看  ');
 const row=actions.find((_,i)=>answer===String(i+1));
 if(!row){console.log('  未选择升级。');return}
 if(row.id==='gateway'){
  const result=await (ops.upgradeNative||upgradeNative)(base,ui);
  if(result.upgraded)console.log('  网关程序已升级。冷备份位于 '+result.backup+'。选 10 启动，再选 9 检查。');
 }else{
  const cli=await (ops.ensureCockpit||ensureCockpit)(ui,{upgrade:true,customCli:row.cli});
  if(cli)console.log('  请重新打开 Cockpit Tools，核对登录与积分，再用 9 预览。');
 }
}
// Keep import separate from discovery. A declined reuse never means install.
export async function chooseGateway(info,ui){
 if(info.blocked)throw Error('网关检测异常，未继续安装。');
 if(info.kind==='docker')throw Error('已选用 Docker。请用 10 启动，或用 14 继续双账号授权。');
 if(info.kind==='native'){
  if(info.installed&&!info.compatible)throw Error('原生组件校验不通过。请用 16 核对版本，原目录不会被覆盖。');
  return 'native';
 }
 if(info.kind==='external'&&info.compatible)
  return await ui.yes('  复用上述网关接入现有三条线路？取消不会另装。')?'reuse':null;
 if(info.kind==='external'&&!await ui.yes('  已发现其他网关。可先选 6 指定目录或启动已有服务再试。仍要另建隔离网关？'))return null;
 return 'native';
}
