import {manager} from '../app/manage.mjs';
import {createRouter,SearchFailure} from '../app/plugin/router.mjs';
import {join} from 'node:path';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,appendFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {rmSync} from 'node:fs';
const app=process.env.DSH_KIT_APP;
if(!app)throw Error('Set DSH_KIT_APP to the DSH desktop resources/app/dsh directory first.');
const isolated=mkdtempSync(join(tmpdir(),'dsh-kit-check-'));
process.env.LAB=isolated;
process.env.TOOLPACK=fileURLToPath(new URL('../',import.meta.url));
process.on('exit',()=>{try{rmSync(isolated,{recursive:true,force:true})}catch{}});
const req=createRequire(join(app,'package.json'));
const yaml=req('yaml');
const read=f=>readFileSync(f,'utf8');
const bundles=['dsh-base','dsh-web-app','dsh-desktop-host','dsh-experimental-plugin-market-bundle','dsh-client-ui-sidechat'].map(x=>'@deepseek-ai/'+x);
const raw='# 模拟已有的阅读器和模型\r\n- id: agent-default-model\r\n  config:\r\n    provider: my-provider\r\n    model: my-model\r\n- id: web\r\n  name: "@deepseek-ai/dsh-web"\r\n  config:\r\n    fetchProvider: redirect-aware-fetch\r\n    searchProvider: previous-search\r\n- insert:\r\n    - id: mcp-server-exa\r\n      name: "@deepseek-ai/dsh-mcp-manager/server"\r\n      config: {serverName: exa}\r\n';
async function testProfile(text){
 const home=process.env.DSH_HOME=mkdtempSync(join(process.env.LAB,'安装 测试-'));
 const dir=join(home,'profiles','desktop');
 mkdirSync(dir,{recursive:true});
 writeFileSync(join(dir,'package.json'),JSON.stringify({name:'portable-test',private:true,dsh:{profile:{bundles}}}));
 const m=await manager();
 if(text!=null)writeFileSync(m.file,text);
 return m;
}
for(const text of [null,'','[]\r\n','# comments\r\n[]\r\n',raw]){
 const m=await testProfile(text);
 const a=m.inspect();
 assert.ok(!a.active&&!a.conflict);
 const r=await m.install('exa');
 assert.ok(r.changed);
 assert.equal(read(r.backup),text??'');
 const b=m.inspect();
 assert.ok(b.active);
 assert.equal(b.web.config.fetchProvider,a.web.config.fetchProvider);
 assert.equal(b.aliases,raw===text);
 assert.equal(m.getCfg().aliases,b.aliases);
 assert.deepEqual(a.entries.find(e=>e.id==='agent-default-model'),b.entries.find(e=>e.id==='agent-default-model'));
 assert.equal((await m.install('dual','1'.repeat(64))).changed,false);
 assert.equal(m.inspect().raw,b.raw);
 assert.equal(m.getCfg().mode,'dual');
 assert.ok(m.disable().changed);
 assert.equal(read(m.file),text||'[]\n');
 assert.ok(!m.inspect().active);
 assert.equal(m.disable().changed,false);
}
console.log('PASS complete desktop presets, 5 profiles, preservation, idempotence, mode switch, aliases, rollback');
{
 const m=await testProfile(raw);
 await m.install('exa');
 const extra='\r\n# 用户之后新增\r\n- id: log\r\n  disabled: true\r\n';
 appendFileSync(m.file,extra);
 m.disable();
 assert.equal(read(m.file),raw+extra);
 await m.install('exa');
 const edited=m.inspect().raw.replace('searchProvider: web-search-international','searchProvider: another');
 writeFileSync(m.file,edited);
 await assert.rejects(()=>m.install('exa'));
 assert.throws(()=>m.disable());
 assert.equal(read(m.file),edited);
}
{
 const m=await testProfile('- insert:\n    - id: web-search-international\n      name: file:///custom.mjs\n');
 const before=read(m.file);
 await assert.rejects(()=>m.install('exa'));
 assert.equal(read(m.file),before);
}
{
 const m=await testProfile('bad: [\n');
 await assert.rejects(()=>m.install('exa'));
 assert.equal(read(m.file),'bad: [\n');
}
console.log('PASS post-install edits, conflict and invalid file protection');
let wb=0,exa=0;
const route=createRouter({exa:async()=>{exa++;throw new SearchFailure('quota')},workbuddy:async()=>{wb++},exaOnly:true});
assert.ok((await route({query:'中文查询'})).content.includes('Exa'));
assert.equal(exa,1);
assert.ok((await route({query:'[wb] test'})).content.includes('未发送'));
assert.equal(wb,0);
assert.equal(exa,1);
console.log('PASS Exa only never falls through to WorkBuddy');
{
 const m=await testProfile(raw);
 const input=[['输入数字','2'],['[y/N]','y'],['按回车',''],['输入数字','5'],['[y/N]','y'],['按回车',''],['输入数字','0']];
 let capture='',next='';
 const p=spawn(process.execPath,[join(process.env.TOOLPACK,'app','main.mjs')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const timeout=setTimeout(()=>p.kill(),18000);
 p.stdout.setEncoding('utf8').on('data',b=>{
  capture+=b;next+=b;
  if(input.length&&next.includes(input[0][0])){p.stdin.write(input.shift()[1]+'\n');next=''}
 });
 p.stderr.on('data',b=>console.error(b.toString().slice(-240)));
 const code=await new Promise(resolve=>p.on('close',resolve));
 clearTimeout(timeout);
 if(code!==0||!capture.includes('已还原原搜索配置'))console.log(capture.slice(-550));
 assert.equal(code,0);
 assert.ok(capture.includes('设置已完成')&&capture.includes('已还原原搜索配置'));
 assert.equal(read(m.file),raw);
}
console.log('PASS interactive menu install + restore');
