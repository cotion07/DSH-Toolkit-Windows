// Release metadata stays separate from trusted installation sources.
// A release tag or URL returned by GitHub can never select an installer.
const projects={gateway:'Wei-Shaw/sub2api',cockpit:'jlcodes99/cockpit-tools'};
export function versionNumber(value){
 if(typeof value!=='string'||!/^v?(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value))return null;
 return value.replace(/^v/,'');
}
export function compare(a,b){
 const x=versionNumber(a),y=versionNumber(b);
 if(!x||!y)return null;
 const r=y.split('.').map(Number);
 return Math.sign(x.split('.').map(Number).map((n,i)=>n-r[i]).find(n=>n!==0)||0);
}
export function actionFor(current,pinned,latest){
 const installed=versionNumber(current),target=versionNumber(pinned);
 return {offer:compare(installed,target)===-1,keep:compare(installed,target)===1,
  newRelease:compare(latest,target)===1};
}
export const releases=id=>'https://github.com/'+projects[id]+'/releases';
export async function checkRelease(id,send=globalThis.fetch){
 if(!Object.hasOwn(projects,id))throw Error('未知组件。');
 const request=url=>send(url,{redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(9000),
  headers:{'User-Agent':'DSH-Toolkit-Update-Check',Accept:'application/vnd.github+json'}});
 try{
  const r=await request('https://api.github.com/repos/'+projects[id]+'/releases/latest');
  if(r.status===200){
   const data=await r.json();
   if(data.prerelease!==false||data.draft!==false)return null;
   return versionNumber(data.tag_name);
  }
  await r.body?.cancel();
 }catch{}
 // GitHub's public stable release redirect still works when the API is rate-limited.
 try{
  const url=releases(id)+'/latest',r=await request(url);
  await r.body?.cancel();
  if(![301,302,303,307,308].includes(r.status))return null;
  const to=new URL(r.headers.get('location'),url);
  const prefix=releases(id)+'/tag/';
  if(!to.href.toLowerCase().startsWith(prefix.toLowerCase()))return null;
  return versionNumber(to.href.slice(prefix.length));
 }catch{return null}
}
export async function checkReleases(send){
 const [gateway,cockpit]=await Promise.all(['gateway','cockpit'].map(id=>checkRelease(id,send)));
 return {gateway,cockpit};
}
export function render(row,latest){
 const {id,name,version,target,detail}=row;
 const lines=['  '+name+'    本机 '+(versionNumber(version)||row.state||'版本未知')+'    工具箱验证版 '+target];
 if(detail)lines.push('    '+detail);
 if(latest===undefined)return lines;
 const action=actionFor(version,target,latest);
 lines.push('    上游稳定版 '+(latest||'暂时无法确认，可稍后重试。'));
 if(action.newRelease)lines.push('    上游版本高于验证版。本工具只安装验证版，其他版本可在下方发布页查看。');
 if(action.offer&&row.canUpgrade&&row.kind==='native')lines.push('    提示　退出 DSH 并选 11 停机后才能升级。');
 if(action.keep)lines.push('    本机版本高于工具箱验证版，保留现状，不降级。');
 else if(action.offer)lines.push(row.canUpgrade?'    可选择升级到工具箱验证版。':'    请通过原安装方式维护，本工具不会覆盖此部署。');
 else if(versionNumber(version)&&versionNumber(version)===target)lines.push('    已使用工具箱验证版。');
 lines.push('    '+releases(id));
 return lines;
}
