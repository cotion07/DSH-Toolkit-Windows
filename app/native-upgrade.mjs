// A managed gateway is identified by its private setup marker, complete receipt,
// matching executable inventory and an explicitly tested Windows release.
import {join,dirname,resolve,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {constants,createReadStream,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,
        readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {layout,setupDir,exclusive,requireStopped} from './native.mjs';
import {checkedPackage,acquire,unpack,inventory} from './native-fetch.mjs';

const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const receipt='native-integrity.json';
const manifest=JSON.parse(readFileSync(new URL('./native-packages.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
const packages=['sub2api','postgres','redis'].map(n=>checkedPackage(n,manifest[n]));
const target='0.2.29';
const builds={
 '0.2.28':['251fc586fdf00dae336205bfa9ef95b97197ae5d65f79853d47c5fa650b6e195','5dfc5066346461f5684d6fd785c5c5d9a4d73744564774551a5ec8549dc9994d'],
 '0.2.29':['026ee0f55be83f1976318c96aec39dfd8a43c536de8e9b292e12d36c10724cd0','324ab4a281a23926cdefaa51a88db4bea7ac560c7419fd696db71133712cbb2b']
};
function release(version){
 const url='https://github.com/Wei-Shaw/sub2api/releases/download/v'+version+'/sub2api_'+version+'_windows_amd64.zip';
 return checkedPackage('sub2api',{url,sha256:builds[version][0]});
}
function regular(path){
 const info=lstatSync(path);
 return info.isFile()&&info.nlink===1;
}
async function digest(path){
 const hash=createHash('sha256');
 for await(const part of createReadStream(path))hash.update(part);
 return hash.digest('hex');
}
export function checkNativeReceipt(record,files){
 const version=/^sub2api_(\d+\.\d+\.\d+)_windows_amd64\.zip$/.exec(record?.packages?.[0]?.filename)?.[1]??null;
 const compatible=Object.hasOwn(builds,version)&&equal(packages[0],release(target))&&
  equal(record.packages,[release(version),...packages.slice(1)])&&
  equal(record.files,files)&&files?.['sub2api.exe']===builds[version][1];
 return {installed:true,version,target,compatible,canUpgrade:compatible&&version==='0.2.28'};
}
export async function inspectNative(base){
 const d=layout(base);
 if(!existsSync(d.bin))return {installed:false,version:null,target,compatible:false,canUpgrade:false};
 setupDir(base,false);
 const path=join(d.bin,receipt);
 check(lstatSync(d.bin).isDirectory()&&existsSync(path)&&regular(path)&&regular(d.gatewayExe),
  '原生组件安装记录缺失或路径异常，未覆盖任何文件。');
 let old;
 try{old=JSON.parse(readFileSync(path,'utf8'))}catch{throw Error('原生组件安装记录无法读取。')}
 return checkNativeReceipt(old,await inventory(d.bin));
}

// A complete snapshot is necessary because the next start can migrate PostgreSQL.
// Refuse directory links and multi-link files, and verify every byte of the copy.
export async function coldBackup(root){
 check(basename(root)==='native'&&lstatSync(root).isDirectory(),'不是工具箱的原生目录。');
 const backup=mkdtempSync(join(dirname(root),'native-cold-'));
 async function copy(from,to){
  const names=readdirSync(from);
  for(const item of names){
   if(from===root&&item==='lifecycle.lock')continue;
   const src=join(from,item),dst=join(to,item);
   if(lstatSync(src).isDirectory()){
    mkdirSync(dst,{mode:0o700});
    await copy(src,dst);
   }else{
    check(regular(src),'备份目录中存在链接或特殊文件。');
    copyFileSync(src,dst,constants.COPYFILE_EXCL);
    check(await digest(src)===await digest(dst),'备份校验失败。');
   }
  }
  check(equal(readdirSync(from),names),'备份时原生目录发生变化。');
 }
 try{
  await copy(root,backup);
  return backup;
 }catch{throw Error('完整冷备份未通过，原安装未改动。请检查磁盘空间及链接。未完成的副本位于 '+backup)}
}
async function replace(d,base,stage,out,backup){
 const prior=join(backup,'bin');
 const record=JSON.parse(readFileSync(join(prior,receipt),'utf8'));
 record.packages=packages;
 record.files['sub2api.exe']=builds[target][1];
 writeFileSync(join(out,receipt),JSON.stringify(record,null,2),{flag:'wx',flush:true});
 const changed=[];
 try{
  for(const name of ['sub2api.exe',receipt]){
   const live=join(d.bin,name);
   check(regular(live)&&await digest(live)===await digest(join(prior,name)),'更新期间安装内容已变化。');
   renameSync(join(out,name),live);
   changed.push(name);
  }
  const state=await inspectNative(base);
  check(state.compatible&&state.version===target,'更新后的组件校验失败。');
 }catch{
  try{
   for(const name of changed.reverse()){
    const tmp=join(stage,'restore-'+name);
    copyFileSync(join(prior,name),tmp,constants.COPYFILE_EXCL);
    renameSync(tmp,join(d.bin,name));
   }
   check((await inspectNative(base)).canUpgrade,'回滚未通过。');
  }catch{throw Error('请勿启动，恢复时出错。请用完整冷备份恢复整个 native 目录。备份位于 '+backup)}
  throw Error('更新失败，已还原旧版。冷备份位于 '+backup);
 }
}
export async function upgradeNative(base,{yes}={}){
 const skip={upgraded:false};
 const state=await inspectNative(base);
 if(!state.canUpgrade)return skip;
 check(process.platform==='win32'&&process.arch==='x64','升级需要 Windows x64。');
 check(!existsSync(join(base,'stack','admin.env')),'检测到另一套专用部署，未升级。');
 const d=setupDir(base,false);
 await requireStopped(d);
 check(typeof yes==='function','升级需用户确认。');
 if(await yes('  确认已退出 DSH，完整冷备份本机专用网关并将 Sub2API '+state.version+' 升至 '+target+'？备份含凭据，须妥善保管。')!==true)return skip;
 return exclusive(d,async()=>{
  await requireStopped(d);
  check((await inspectNative(base)).canUpgrade,'原生部署已变化，未升级。');
  const tar=join(process.env.SystemRoot,'System32','tar.exe');
  const stage=mkdtempSync(join(resolve(base),'sub-upgrade-'));
  try{
   const out=join(stage,'new');mkdirSync(out);
   const archive=await acquire(packages[0],stage);
   await unpack(tar,packages[0],archive,stage,out);
   const exe=join(out,'sub2api.exe');
   check(regular(exe)&&await digest(exe)===builds[target][1],'新版 Sub2API 程序校验未通过。');
   await requireStopped(d);
   console.log('  正在完整冷备份原生网关并逐文件核对。请保持停机。');
   const backup=await coldBackup(d.root);
   console.log('  已验证的完整冷备份位于 '+backup);
   await requireStopped(d);
   await replace(d,base,stage,out,backup);
   return {upgraded:true,backup};
  }finally{
   if(dirname(stage)===resolve(base)&&basename(stage).startsWith('sub-upgrade-'))
    try{rmSync(stage,{recursive:true,force:true,maxRetries:2})}catch{}
  }
 });
}
