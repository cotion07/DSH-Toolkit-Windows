import {readFileSync,writeFileSync,renameSync,existsSync,unlinkSync,mkdirSync,copyFileSync,constants} from 'node:fs';
import {join,resolve,dirname,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';

const id='web-search-international';
const files=['account.mjs','guard.mjs','hooks.json','exa.mjs','exa-schema.json','index.mjs','package.json','router.mjs','workbuddy.mjs'];
const source=fileURLToPath(new URL('./plugin/',import.meta.url));
const read=f=>readFileSync(f,'utf8');
const readIf=f=>existsSync(f)?read(f):'';
const hash=s=>createHash('sha256').update(s).digest('hex');
const requireOK=(value,msg)=>{if(!value)throw new Error(msg)};
function atomic(file,content,check=()=>{}){
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{
  writeFileSync(tmp,content,{flag:'wx',flush:true});
  check(tmp);
  renameSync(tmp,file);
 }finally{if(existsSync(tmp))unlinkSync(tmp)}
}
export async function manager(){
 requireOK(Number(process.versions.node.split('.')[0])>=22,'请安装含 Node.js 22 或更高版本的 DSH 桌面版。');
 const app=resolve(process.env.DSH_KIT_APP||'');
 const manifest=join(app,'package.json');
 requireOK(existsSync(manifest)&&JSON.parse(read(manifest)).name==='@deepseek-ai/dsh-desktop-runtime','未识别到兼容的 DSH 桌面版。请打开使用说明。');
 const version=JSON.parse(read(manifest)).version;
 const req=createRequire(manifest);
 const boot=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot')));
 const yaml=req('yaml');
 requireOK(!process.env.DSH_HOME||isAbsolute(process.env.DSH_HOME),'DSH_HOME 必须是绝对路径。');
 const home=resolve(process.env.DSH_HOME||join(homedir(),'.dsh'));
 const profile=boot.resolveProfileDir('desktop',home);
 requireOK(existsSync(join(profile,'package.json')),'尚未初始化 desktop 配置。请先启动一次 DSH 桌面版，再完全退出。');
 const file=join(profile,'cordis.patch.yml'), backups=join(home,'backups');
 const base=join(home,'plugin-data','dsh-search-kit'), dir=join(base,'plugin'), config=join(base,'settings.json');
 const url=pathToFileURL(join(dir,'index.mjs')).href;
 const insert={insert:[{id,name:url}]};
 const getCfg=()=>JSON.parse(readIf(config)||'{}');
 const getWeb=rows=>rows.find(r=>r.id==='web');
 const withoutSearch=rows=>rows.filter(r=>r.id!==id).map(r=>{
  if(r.id!=='web')return r;
  const w=structuredClone(r);delete w.config.searchProvider;return w;
 });
 function parse(text){
  try{
   const doc=yaml.parseDocument(text);
   if(doc.errors.length||doc.warnings.length)throw Error();
   const rows=doc.toJS()??[];
   if(!Array.isArray(rows))throw Error();
   return {doc,rows};
  }catch{throw Error('无法安全识别该 YAML 配置。未覆盖，请检查 desktop 的 cordis.patch.yml。')}
 }
 function inspect(){
  const raw=readIf(file),{rows,doc}=parse(raw);
  const root=parse(readIf(join(home,'cordis.patch.yml'))).rows;
  requireOK(!root.some(x=>[id,'web'].includes(x?.id)||x?.insert?.some?.(e=>e?.id===id||e?.id==='web')),'全局配置也指定了搜索或网页服务。请先检查已有设置。');
  let p;
  try{p=boot.loadProfileDirectory('dsh',profile,manifest,{userLayer:false})}catch{throw Error('DSH 不能加载当前 desktop 配置。')}
  const layers=p.layers.map(l=>l.patches.flat());
  const compose=list=>boot.composeEntries([...layers,list]);
  let loaded;
  try{loaded=rows.length?boot.loadOptionalPatches('dsh',file)??[]:[]}catch{throw Error('现有配置未通过 DSH 自身的加载检查，已停止。')}
  const entries=compose(loaded),web=getWeb(entries);
  // Desktop disables tool-web on the host and mounts it inside the agent presets.
  function hasWeb(obj,depth=0){
   if(!obj||typeof obj!=='object'||depth>24)return false;
   if(obj.id==='tool-web'&&obj.name==='@deepseek-ai/dsh-tool-web'&&!obj.disabled)return true;
   return Object.values(obj).some(o=>hasWeb(o,depth+1));
  }
  requireOK(web?.name==='@deepseek-ai/dsh-web'&&web.config&&hasWeb(entries),'此版本缺少兼容的网页服务或工具。未修改配置。');
  const used=entries.filter(e=>e.id===id), own=rows.filter(r=>equal(r,insert));
  const active=own.length===1&&used.length===1&&used[0].name===url&&web.config.searchProvider===id;
  const conflict=!active&&(used.length>0||web.config.searchProvider===id||rows.some(r=>r?.id===id||r?.insert?.some?.(i=>i?.id===id)));
  const aliases=[...entries,...root].some(e=>e.id==='mcp-server-exa'||e.config?.serverName==='exa'||e.config?.servers?.exa||e.insert?.some?.(r=>r.config?.serverName==='exa'));
  return {active,conflict,aliases,raw,doc,rows,entries,web,compose};
 }
 function check(s){
  requireOK(!s.conflict,'检测到同名搜索插件或已有本机定制版。为防止重复注册，已保留原设置。');
  if(s.active)requireOK(getCfg().installed===url,'已存在同名配置，但安装记录缺失。未接管。');
 }
 function backup(s){
  const name='desktop-search-'+Date.now()+'-'+randomUUID().slice(0,8)+'.yml.bak';
  mkdirSync(backups,{recursive:true});
  const dest=join(backups,name);
  if(existsSync(file))copyFileSync(file,dest,constants.COPYFILE_EXCL);
  else writeFileSync(dest,'',{flag:'wx'});
  requireOK(read(dest)===s.raw,'配置刚发生变化。请退出 DSH 后重试。');
  return name;
 }
 function commit(s,next,rows,enable){
  requireOK(equal(parse(next).rows,rows),'配置校验失败，原文件未动。');
  const verify=parsed=>{
   const after=s.compose(parsed);
   requireOK(equal(withoutSearch(s.entries),withoutSearch(after)),'模拟合并时检测到非搜索配置变化，已停止。');
   requireOK(enable?(getWeb(after).config.searchProvider===id&&after.filter(e=>e.id===id&&e.name===url).length===1):(!after.some(e=>e.id===id)&&getWeb(after).config.searchProvider!==id),'搜索注册校验未通过。');
  };
  // The DSH loader anchors relative plugin names to the file's parent directory.
  // Check the staged document in that same directory before replacing anything.
  atomic(file,next,tmp=>{
   let parsed;
   try{parsed=boot.loadOptionalPatches('dsh',tmp)??[]}catch{throw Error('DSH 无法识别新配置，已停止。')}
   verify(parsed);
   requireOK(readIf(file)===s.raw,'配置刚发生变化，未覆盖。请退出 DSH 后重试。');
  });
 }
 async function prepare(){
  check(inspect());
  for(const path of [dir,join(base,'queries'),join(base,'search-profile')])mkdirSync(path,{recursive:true});
  for(const name of files){
   const dest=join(dir,name), data=readFileSync(join(source,name));
   if(!existsSync(dest)||!readFileSync(dest).equals(data))atomic(dest,data);
  }
  const mod=await import(url);
  requireOK(mod.name===id&&typeof mod.apply==='function','插件入口验证失败。');
  return import(pathToFileURL(join(dir,'account.mjs')));
 }
 async function install(mode,pin=null){
  requireOK(mode==='exa'||(mode==='dual'&&/^[a-f0-9]{64}$/.test(pin)),'未确认国际站登录，未启用双引擎。');
  await prepare();
  const s=inspect();check(s);
  const old=readIf(config);
  const cfg={...getCfg(),installed:url,mode,pin:mode==='dual'?pin:null,aliases:s.aliases,runtime:process.execPath};
  const save=()=>atomic(config,JSON.stringify(cfg,null,2)+'\n');
  if(s.active){save();return {changed:false}}
  const eol=s.raw.includes('\r\n')?'\r\n':'\n';
  const web={id:'web',name:s.web.name,config:{...s.web.config,searchProvider:id}};
  const add=[web,insert], rows=[...s.rows,...add];
  let before=s.raw;
  if(s.doc.contents?.flow||s.doc.contents?.items?.length===0){
   if(!s.rows.length)before=before.replace(/^(?:\uFEFF)?[ \t]*\[[ \t]*\][ \t]*(?=#|\r?$)/m,'');
   else{ s.doc.contents.flow=false;before=s.doc.toString({lineWidth:0}) }
  }
  const chunk='# DSH Search Kit - begin\n'+yaml.stringify(add,{lineWidth:0})+'# DSH Search Kit - end\n';
  const next=before+(before&&!before.endsWith('\n')?eol:'')+chunk.replace(/\r?\n/g,eol);
  cfg.backup=backup(s);cfg.original=hash(s.raw);cfg.after=hash(next);cfg.webHash=hash(JSON.stringify(web));
  save();
  try{commit(s,next,rows,true)}
  catch(e){if(old)atomic(config,old);else unlinkSync(config);throw e}
  return {changed:true,backup:join(backups,cfg.backup)};
 }
 function disable(){
  const s=inspect();check(s);
  if(!s.active)return {changed:false};
  const cfg=getCfg(),i=s.rows.findIndex(r=>equal(r,insert));
  requireOK(i>0&&cfg.webHash===hash(JSON.stringify(s.rows[i-1])),'搜索配置后来被编辑过。已停止自动还原，未覆盖你的改动。');
  let next,rows;
  if(hash(s.raw)===cfg.after&&/^desktop-search-[a-f0-9-]+\.yml\.bak$/.test(cfg.backup)&&existsSync(join(backups,cfg.backup))){
   next=read(join(backups,cfg.backup));
   requireOK(hash(next)===cfg.original,'备份不一致，已停止还原。');
   rows=parse(next).rows;
  }else{
   rows=s.rows.slice();rows.splice(i-1,2);
   next=s.raw.replace(/^# DSH Search Kit - begin\r?\n[\s\S]*?^# DSH Search Kit - end(?:\r?\n|$)/m,'');
   if(next===s.raw||!equal(parse(next).rows,rows)){
    s.doc.contents.items.splice(i-1,2);
    next=s.doc.toString({lineWidth:0});
   }
  }
  const copy=backup(s);
  if(rows.length===0&&parse(next).doc.contents==null)next+=(next&&!next.endsWith('\n')?'\n':'')+'[]\n';
  commit(s,next,rows,false);
  atomic(config,JSON.stringify({mode:'off',pin:null},null,2)+'\n');
  return {changed:true,backup:join(backups,copy)};
 }
 // Auxiliary overlays use their own markers so search and chat can be removed in either order.
 function layer(key,changes,guard){
  requireOK(['chat','credit'].includes(key),'组件名称无效。');
  const s=inspect(), eol=s.raw.includes('\r\n')?'\r\n':'\n';
  const marker='# DSH Toolkit '+key+' ';
  const start=s.raw.indexOf(marker+'begin '), end=s.raw.indexOf(marker+'end');
  let next,rows;
  if(changes){
   requireOK(start===-1&&end===-1,'该组件已安装，无需重复安装。');
   let before=s.raw;
   if(s.doc.contents?.flow){
    if(!s.rows.length)before=before.replace(/^(?:\uFEFF)?[ \t]*\[[ \t]*\][ \t]*(?=#|\r?$)/m,'');
    else{s.doc.contents.flow=false;before=s.doc.toString({lineWidth:0})}
   }
   const text=yaml.stringify(changes,{lineWidth:0});
   const chunk=marker+'begin '+hash(text)+'\n'+text+marker+'end\n';
   next=before+(before&&!before.endsWith('\n')?eol:'')+chunk.replace(/\r?\n/g,eol);
   rows=[...s.rows,...changes];
  }else{
   requireOK(start>=0&&end>start,'没有找到完整的组件标记。未改动现有设置。');
   const a=s.raw.indexOf('\n',start)+1;
   const text=s.raw.slice(a,end).replace(/\r\n/g,'\n');
   requireOK(s.raw.slice(start,a).trim()===marker+'begin '+hash(text),'此组件的配置已被编辑。为保留你的修改，已停止自动恢复。');
   const suffix=s.raw.slice(end+(marker+'end').length).replace(/^\r?\n/,'');
   next=s.raw.slice(0,start)+suffix;
   if(parse(next).doc.contents==null)next+=(next&&!next.endsWith('\n')?eol:'')+'[]'+eol;
   rows=parse(next).rows;
   const cut=parse(text).rows;
   const n=parse(s.raw.slice(0,start)).rows.length;
   requireOK(equal([...rows.slice(0,n),...cut,...rows.slice(n)],s.rows),'无法安全拆除组件。');
  }
  requireOK(equal(parse(next).rows,rows),'配置合并检查失败。');
  const copy=backup(s);
  atomic(file,next,tmp=>{
   const after=s.compose(boot.loadOptionalPatches('dsh',tmp)??[]);
   guard(s.entries,after);
   requireOK(s.raw===readIf(file),'设置正在变化，请先完全退出 DSH。');
  });
  return join(backups,copy);
 }
 return {app,version,home,base,file,dir,inspect,prepare,install,disable,getCfg,check,layer};
}
