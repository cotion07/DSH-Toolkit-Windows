// Only the pinned per-user NSIS release can run. "Latest" is informational.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,win32} from 'node:path';
import {acquire} from './native-fetch.mjs';

const filename='Cockpit.Tools_1.6.5_x64-setup.exe';
export const cockpitPackage=Object.freeze({
 name:'cockpit',version:'1.6.5',filename,
 url:'https://github.com/jlcodes99/cockpit-tools/releases/download/v1.6.5/'+filename,
 sha256:'b56f5cad3322f5196a748dbf3adb2a81ed4643ca08ca99e33f431917d829cae1'
});
const run=promisify(execFile);
const check=(value,msg)=>{if(!value)throw Error(msg)};
const validCli=p=>typeof p==='string'&&/^[a-z]:[\\/]/i.test(p)&&!/[<>"|?*\x00-\x1f:]/.test(p.slice(2))&&
 /^cockpit-cli(?:-bundled)?\.exe$/i.test(win32.basename(p));
const versionPattern=/^1\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const unquote=s=>s.trim().replace(/^"(.*)"$/,'$1');

// Registry fields are data, never commands. No PATH lookup or uninstall string execution.
const scanWindows=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$custom=$env:DSH_COCKPIT_PROBE
$dirs=@()
$managed=''
$busy=[bool](Get-Process -Name cockpit-tools -ErrorAction SilentlyContinue)
foreach($base in @($env:LOCALAPPDATA,$env:ProgramFiles,[Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))){
 if($base){$dirs+=Join-Path $base 'Cockpit Tools'}
}
if($env:LOCALAPPDATA){$dirs+=Join-Path $env:LOCALAPPDATA 'Programs\Cockpit Tools'}
foreach($reg in @('HKCU:\Software','HKLM:\Software','HKLM:\Software\WOW6432Node')){
 $items=Get-ItemProperty -Path ($reg+'\Microsoft\Windows\CurrentVersion\Uninstall\*') -ErrorAction SilentlyContinue
 foreach($entry in $items){
  if($entry.DisplayName -ne 'Cockpit Tools' -or $entry.Publisher -ne 'jlcodes'){continue}
  $dir=([string]$entry.InstallLocation).Trim().Trim([char]34).TrimEnd([char]92)
  if($dir -notmatch '^[a-z]:[\\/]'){continue}
  $dirs+=$dir
  if($reg -eq 'HKCU:\Software' -and $entry.PSChildName -eq 'Cockpit Tools'){$managed=$dir}
 }
}
if($custom){$dirs=@([IO.Path]::GetDirectoryName($custom))}
$rows=@(foreach($dir in ($dirs | Select-Object -Unique)){
 $app=Join-Path $dir 'cockpit-tools.exe'
 $cli=if($custom){$custom}else{Join-Path $dir 'cockpit-cli-bundled.exe'}
 if(!(Test-Path -LiteralPath $app -PathType Leaf) -and !(Test-Path -LiteralPath $cli -PathType Leaf)){continue}
 $info=$null
 if(Test-Path -LiteralPath $app -PathType Leaf){$info=(Get-Item -LiteralPath $app).VersionInfo}
 [pscustomobject]@{cli=$cli;product=$info.ProductName;version=$info.ProductVersion;hasCli=(Test-Path -LiteralPath $cli -PathType Leaf);managed=($dir -eq $managed -and (Test-Path -LiteralPath (Join-Path $dir 'uninstall.exe') -PathType Leaf))}
})
ConvertTo-Json -InputObject ([pscustomobject]@{rows=$rows;busy=$busy}) -Depth 4 -Compress
`;

async function inventory(customCli){
 check(process.platform==='win32','Cockpit Tools 安装检测需要 Windows。');
 try{
  const {stdout}=await run(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
   ['-NoProfile','-NonInteractive','-Command',scanWindows],{windowsHide:true,timeout:18000,
    env:{...process.env,DSH_COCKPIT_PROBE:customCli||''}});
  const records=JSON.parse(stdout.replace(/^\uFEFF/,''));
  check(Array.isArray(records.rows)&&typeof records.busy==='boolean','scan');
  return records;
 }catch{throw Error('无法检查 Cockpit Tools 的安装位置，请核对 Windows PowerShell。未开始安装。')}
}
async function probe(file,args){
 return (await run(file,args,{windowsHide:true,timeout:8000,maxBuffer:256*1024})).stdout.trim();
}
async function checkCli(file,version,read){
 try{
  if(await read(file,['--version'])!=='cockpit-cli '+version)return false;
  const list=await read(file,['account','list','--help']);
  const quota=await read(file,['account','quota','--help']);
  return [list,quota].every(s=>s.includes('--json')&&s.includes('<PLATFORM>'))&&
   quota.includes('--refresh')&&quota.includes('<ACCOUNT_ID>');
 }catch{return false}
}
export async function detectCockpit(customCli,{scan=inventory,read=probe}={}){
 if(customCli){
  check(validCli(customCli),'请输入本机 Cockpit Tools 目录下 cockpit-cli-bundled.exe 的完整路径。');
  customCli=win32.normalize(customCli);
 }
 const {rows,busy}=await scan(customCli);
 let first;
 for(const row of rows){
  const version=String(row.version||'').replace(/^(\d+\.\d+\.\d+)\.0$/,'$1')||null;
  const trusted=row.product==='Cockpit Tools'&&validCli(row.cli);
  const match=trusted&&versionPattern.exec(version);
  const older=!!match&&(+match[1]<6||+match[1]===6&&+match[2]<5);
  const canUpgrade=older&&row.managed===true&&rows.length===1;
  const info={status:'incompatible',version,cli:row.cli,canUpgrade,busy};
  if(!trusted)info.reason='无法验证同目录桌面程序的产品信息。';
  else if(!match||+match[1]!==6)info.reason='仅支持通过命令检查的 1.6.x 正式版。';
  else if(!row.hasCli||!await checkCli(row.cli,version,read))info.reason='桌面版与 CLI 版本不一致，或缺少积分接口。';
  else return {...info,status:'compatible',reason:''};
  first??=info;
 }
 return first??{status:'missing',version:null,cli:null,reason:'未检测到 Cockpit Tools。',canUpgrade:false,busy};
}

// Injectable transport and process runner keep offline tests from executing an installer.
export async function installCockpit(before,{obtain=acquire,execute=run,scan=detectCockpit,platform=process.platform,arch=process.arch}={}){
 check(platform==='win32'&&arch==='x64','自动安装 Cockpit Tools 需要 Windows x64。');
 const upgrading=before.canUpgrade===true;
 check(upgrading||before.status==='missing','将保留现有安装。');
 const staging=await mkdtemp(join(tmpdir(),'dsh-cockpit-'));
 try{
  const file=await obtain(cockpitPackage,staging);
  const current=await scan();
  check(!current.busy,'请从托盘完全退出 Cockpit Tools 后再试。');
  check(current.status===before.status&&current.version===before.version&&current.cli===before.cli&&
   (!upgrading||current.canUpgrade),'安装状态已变化，已停止，请重新检测。');
  check(file===join(staging,filename)&&(await lstat(file)).isFile(),'安装文件路径异常。');
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file))hash.update(chunk);
  check(hash.digest('hex')===cockpitPackage.sha256,'Cockpit Tools 安装包 SHA-256 不符，未启动。');
  try{await execute(file,upgrading?['/S','/UPDATE']:['/S'],{cwd:staging,windowsHide:true})}
  catch{throw Error('Cockpit Tools 官方安装程序未成功完成，请核对可用空间、系统要求和程序运行状态。')}
  const after=await scan();
  check(after.status==='compatible'&&after.version===cockpitPackage.version&&
   (!upgrading||after.cli.toLowerCase()===before.cli.toLowerCase()),'安装后未能确认同一路径的 Cockpit Tools 1.6.5 与积分命令。请检查安装目录后重试。');
  return after.cli;
 }finally{await rm(staging,{recursive:true,force:true,maxRetries:3}).catch(()=>{})}
}

export async function ensureCockpit({ask,yes},{customCli,upgrade=false}={},{scan=detectCockpit,install=installCockpit}={}){
 let result=await scan(customCli);
 if(!upgrade&&!customCli&&result.status!=='compatible'&&ask){
  const path=unquote(await ask('  若已自行安装，可输入 cockpit-cli-bundled.exe 完整路径。按回车继续  '));
  if(path){customCli=path;result=await scan(path)}
 }
 if(upgrade&&!result.canUpgrade){
  console.log('  当前没有适用的已验证升级，不会安装、降级或替换已有版本。');
  return null;
 }
 if(!upgrade&&result.status==='compatible'){
  console.log('  已复用 Cockpit Tools '+result.version+'  '+result.cli);
  return result.cli;
 }
 if(!upgrade&&(result.status!=='missing'||customCli))
  throw Error(result.reason+(result.canUpgrade?'可选 16 检查并确认升级。':'请检查现有安装或指定兼容的 CLI。'));
 const action=upgrade?'将 Cockpit Tools '+result.version+' 升级到':'为当前 Windows 用户安装 Cockpit Tools';
 console.log('  使用上游 jlcodes99/cockpit-tools 的 x64 安装包，约 53 MB。此文件未签名，执行前核对锁定的 SHA-256。');
 console.log('  '+cockpitPackage.url);
 if(upgrade)console.log('  请先备份资料，退出 DSH，并从托盘完全退出 Cockpit Tools。');
 if(!await yes('  确认'+action+' 1.6.5？'))return null;
 const cli=await install(result);
 console.log('  已验证 Cockpit Tools 1.6.5 和 CLI。请打开桌面端，登录两个 WorkBuddy AI 国际版账号并保持托盘运行。');
 return cli;
}
