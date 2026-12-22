import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync,writeFileSync} from 'node:fs';
import {detectCockpit,ensureCockpit,installCockpit,cockpitPackage} from '../app/cockpit-setup.mjs';

const cli='D:\\本机 程序\\Cockpit Tools\\cockpit-cli-bundled.exe';
const row={cli,product:'Cockpit Tools',version:'1.6.5',hasCli:true,managed:true};
const missing={status:'missing',cli:null,version:null,canUpgrade:false,busy:false};
const inspect=(changes={},overrides={})=>detectCockpit(undefined,{
 scan:async()=>({rows:[{...row,...changes}],busy:false}),
 read:async(_f,args)=>args[0]==='--version'?'cockpit-cli '+(changes.version||row.version):
  args[1]==='list'?'--json <PLATFORM>':'--json --refresh <PLATFORM> <ACCOUNT_ID>',...overrides
});
const forbidden=()=>assert.fail('unexpected action');
const ui={ask:forbidden,yes:forbidden};

test('Cockpit checks desktop + CLI and reuses a compatible installation, including older or later patches',async()=>{
 for(const version of ['1.6.0','1.6.4','1.6.5','1.6.6','1.6.10']){
  const info=await inspect({version});
  assert.equal(info.status,'compatible');
  assert.equal(info.canUpgrade,['1.6.0','1.6.4'].includes(version));
  assert.equal(await ensureCockpit(ui,{},{scan:()=>info,install:forbidden}),cli);
 }
 const fallback=await inspect({},{scan:()=>({rows:[{...row,hasCli:false},row],busy:true})});
 assert.equal(fallback.status,'compatible');
 assert.equal(fallback.busy,true);
});

test('Cockpit blocks mismatched builds, missing quota flags and unsupported or unsafe paths',async()=>{
 for(const change of [{product:'other'},{hasCli:false},{version:'1.6.5-beta'},{version:'2.0.0'},{version:'1.7.0'}]){
  const info=await inspect(change,{read:forbidden});
  assert.equal(info.status,'incompatible');
  assert.equal(info.canUpgrade,false);
 }
 for(const value of ['cockpit-cli 1.6.5','cockpit-cli 1.6.6']){
  const info=await inspect({},{read:async(_p,a)=>a.length===1?value:'--json <PLATFORM> <ACCOUNT_ID>'});
  assert.equal(info.status,'incompatible');
 }
 for(const path of ['cockpit-cli.exe','\\\\server\\share\\cockpit-cli.exe','D:\\bad.cmd','D:\\x:bad\\cockpit-cli.exe']){
  await assert.rejects(detectCockpit(path,{scan:forbidden}),/完整路径/);
 }
});

test('Cockpit custom path, install opt-in and cancellation never trigger implicit upgrades',async()=>{
 const ready=await inspect();
 const scan=path=>path===cli?ready:missing;
 const custom={ask:()=>'"'+cli+'"',yes:forbidden};
 assert.equal(await ensureCockpit(custom,{},{scan,install:forbidden}),cli);
 assert.equal(await ensureCockpit({ask:()=>'',yes:()=>false},{},{scan,install:forbidden}),null);
 assert.equal(await ensureCockpit(ui,{upgrade:true},{scan,install:forbidden}),null);
 let installed=0;
 const result=await ensureCockpit({ask:()=>'',yes:()=>true},{},{scan,install:info=>{
  assert.equal(info,missing);installed++;return cli;
 }});
 assert.equal(installed,1);
 assert.equal(result,cli);
 await assert.rejects(ensureCockpit(ui,{customCli:cli},{scan:()=>missing,install:forbidden}),/兼容/);
});

test('Cockpit upgrade is explicit and limited to older recognized per-user releases',async()=>{
 for(const version of ['1.5.10','1.6.4']){
  const earlier=await inspect({version});
  assert.equal(earlier.canUpgrade,true);
  const scan=()=>earlier;
  if(earlier.status==='incompatible')
   await assert.rejects(ensureCockpit({ask:()=>'',yes:forbidden},{},{scan,install:forbidden}),/16/);
  assert.equal(await ensureCockpit({yes:()=>false},{upgrade:true},{scan,install:forbidden}),null);
  assert.equal(await ensureCockpit({yes:()=>true},{upgrade:true},{scan,install:info=>{
   assert.equal(info,earlier);return cli;
  }}),cli);
 }
 for(const info of [await inspect({version:'1.6.6'}),await inspect({version:'1.6.4',managed:false}),await inspect()]){
  assert.equal(await ensureCockpit(ui,{upgrade:true},{scan:()=>info,install:forbidden}),null);
 }
});

test('Cockpit preflight prevents execution on changed installs, running apps or invalid bytes and cleans up',async()=>{
 assert.equal(cockpitPackage.url,'https://github.com/jlcodes99/cockpit-tools/releases/download/v1.6.5/Cockpit.Tools_1.6.5_x64-setup.exe');
 assert.match(cockpitPackage.sha256,/^[0-9a-f]{64}$/);
 for(const [current,reason] of [[{...missing,busy:true},/托盘/],[await inspect(),/变化/],[missing,/SHA-256/]]){
  let staging;
  await assert.rejects(installCockpit(missing,{platform:'win32',arch:'x64',execute:forbidden,scan:()=>current,
   obtain:(pkg,tmp)=>{
    staging=tmp;
    const path=join(tmp,pkg.filename);
    writeFileSync(path,'invalid test fixture');
    return path;
   }}),reason);
  assert.equal(existsSync(staging),false);
 }
});
