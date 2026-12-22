import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {versionNumber,compare,actionFor,checkRelease,checkReleases,render} from '../app/updates.mjs';
import {chooseGateway,componentReport,gatewayInfo,offerUpgrade,gatewayVersion} from '../app/components.mjs';
import {cockpitPackage} from '../app/cockpit-setup.mjs';

const temp=t=>{
 const path=mkdtempSync(join(tmpdir(),'dsh-components-'));
 t.after(()=>rmSync(path,{recursive:true,force:true}));
 return path;
};
const result=tag_name=>Response.json({draft:false,prerelease:false,tag_name});
test('only numeric stable versions count, no prereleases, downgrade, command strings or lexical misordering',()=>{
 assert.equal(compare('v1.6.10','1.6.9'),1);
 assert.equal(compare('1.6.5','1.6.5'),0);
 for(const value of [undefined,'v1.6','1.6.7-rc.2','1.6.5+weird','01.2.3','v1.2.3/runtime.exe','1.0.0\nhi','9'.repeat(80)]){
  assert.equal(versionNumber(value),null);assert.equal(actionFor(value,'1.6.5','1.6.6').offer,false);
 }
 assert.equal(actionFor('1.6.4','1.6.5','1.6.9').offer,true);
 assert.equal(actionFor('1.6.6','1.6.5','1.6.9').offer,false);
 assert.equal(actionFor('1.6.6','1.6.5','1.6.9').keep,true);
});
test('anonymous GitHub stable lookup only uses listed projects and never consumes arbitrary URLs',async()=>{
 const calls=[];
 const releases=await checkReleases(async(url,options)=>{
  calls.push(url);assert.equal(options.credentials,'omit');assert.equal(options.redirect,'manual');
  assert.equal(options.headers.Authorization,undefined);
  return result(url.includes('Wei-Shaw')?'v0.2.31':'v1.6.9');
 });
 assert.deepEqual(releases,{gateway:'0.2.31',cockpit:'1.6.9'});
 assert.deepEqual(calls,['https://api.github.com/repos/Wei-Shaw/sub2api/releases/latest','https://api.github.com/repos/jlcodes99/cockpit-tools/releases/latest']);
 for(const change of [{draft:true},{prerelease:true},{tag_name:'v0.2.30-alpha'}])
  assert.equal(await checkRelease('gateway',async()=>Response.json({draft:false,prerelease:false,tag_name:'0.2.30',...change})),null);
 await assert.rejects(checkRelease('constructor'));
});
test('failed API uses only a matching official redirect and unavailable sources stay unknown',async()=>{
 const redirect=url=>async request=>request.startsWith('https://api.')?new Response(null,{status:403}):new Response(null,{status:302,headers:{Location:url}});
 assert.equal(await checkRelease('cockpit',redirect('/jlcodes99/cockpit-tools/releases/tag/v1.6.6')),'1.6.6');
 for(const url of ['https://example.com/jlcodes99/cockpit-tools/releases/tag/v1.6.6','/other/releases/tag/v2.0.0','/jlcodes99/cockpit-tools/releases/tag/v1.6.7-beta.2'])
  assert.equal(await checkRelease('cockpit',redirect(url)),null);
 assert.deepEqual(await checkReleases(async()=>{throw Error('offline')}),{gateway:null,cockpit:null});
});
test('local check needs no release query, does not install, keeps available apps separate',async t=>{
 const base=temp(t);
 const installed={path:join(base,'existing'),compatible:true,version:'0.2.29'};
 const probe={locateExisting:async()=>installed,detectCockpit:async()=>({status:'missing'}),checkReleases:()=>assert.fail()};
 const result=await componentReport(base,false,probe);
 assert.equal(result.latest,null);assert.equal(result.cockpit.status,'missing');assert.equal(result.gateway.kind,'external');
 assert.equal(await chooseGateway(result.gateway,{yes:async()=>true}),'reuse');
 assert.equal(await chooseGateway(result.gateway,{yes:async()=>false}),null);
 assert.equal(existsSync(join(base,'native')),false);
 assert.equal(existsSync(join(base,'chat.json')),false);
 const failed=await componentReport(base,false,{...probe,locateExisting:async()=>{throw Error('local failure')}});
 assert.equal(failed.gateway.blocked,true);assert.equal(failed.cockpit.status,'missing');
 await assert.rejects(chooseGateway(failed.gateway,{}));
});
test('missing, incompatible, managed and Docker deployments follow separate non-destructive routes',async t=>{
 const base=temp(t);
 const probe={locateExisting:async()=>null};
 assert.equal(await chooseGateway(await gatewayInfo(base,probe),{}),'native');
 const unsupported=await gatewayInfo(base,{locateExisting:async()=>({compatible:false,reason:'offline'})});
 assert.equal(await chooseGateway(unsupported,{yes:async()=>false}),null);
 assert.equal(await chooseGateway(unsupported,{yes:async()=>true}),'native');
 const marker=kind=>{mkdirSync(join(base,kind));writeFileSync(join(base,kind,'admin.env'),'dummy')};
 marker('native');
 const managed=await gatewayInfo(base,{locateExisting:async()=>assert.fail(),inspectNative:async()=>({compatible:true,installed:true})});
 assert.equal(await chooseGateway(managed,{}),'native');
 await assert.rejects(chooseGateway({...managed,compatible:false},{}));
 await assert.rejects(chooseGateway({kind:'docker'},{}));
 marker('stack');
 await assert.rejects(gatewayInfo(base,probe));
});
test('verified target is independent from latest and no upgrade is selected by default',async()=>{
 const gateway={id:'gateway',name:'Sub2API',version:'0.2.28',target:gatewayVersion,kind:'native',canUpgrade:true};
 const cockpit={id:'cockpit',name:'Cockpit Tools',version:'1.6.4',target:cockpitPackage.version,canUpgrade:true,cli:'custom'};
 const report={gateway,cockpit,latest:{gateway:'9.0.0',cockpit:'8.0.0'}};
 assert.equal(gatewayVersion,'0.2.29');assert.equal(cockpit.target,'1.6.5');
 assert.ok(render(cockpit,'8.0.0').join(' ').includes('只安装验证版'));
 const calls=[];
 const actions={upgradeNative:async()=>{calls.push('gateway');return {upgraded:false}},
  ensureCockpit:async(ui,options)=>{assert.deepEqual(options,{upgrade:true,customCli:'custom'});calls.push('cockpit')}};
 for(const answer of ['','y','0','3','1.0'])await offerUpgrade('base',{ask:async()=>answer},report,actions);
 assert.deepEqual(calls,[]);
 for(const answer of ['1','2'])await offerUpgrade('base',{ask:async()=>answer},report,actions);
 assert.deepEqual(calls,['gateway','cockpit']);
 for(const kind of ['docker','external'])await offerUpgrade('base',{ask:()=>assert.fail()},
  {...report,gateway:{...gateway,kind},cockpit:{...cockpit,version:'1.6.6'}},actions);
 assert.deepEqual(calls,['gateway','cockpit']);
});
