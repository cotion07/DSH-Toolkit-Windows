import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {linkSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,rmSync} from 'node:fs';
import {checkedPackage} from '../app/native-fetch.mjs';
import {inspectNative,checkNativeReceipt,coldBackup,upgradeNative} from '../app/native-upgrade.mjs';

const config=JSON.parse(readFileSync(new URL('../app/native-packages.json',import.meta.url),'utf8'));
const packages=['sub2api','postgres','redis'].map(n=>checkedPackage(n,config[n]));
const previous=checkedPackage('sub2api',{
 url:packages[0].url.replaceAll('0.2.29','0.2.28'),
 sha256:'251fc586fdf00dae336205bfa9ef95b97197ae5d65f79853d47c5fa650b6e195'
});
const before={'sub2api.exe':'5dfc5066346461f5684d6fd785c5c5d9a4d73744564774551a5ec8549dc9994d','redis/redis-cli.exe':'0'.repeat(64)};
const after={...before,'sub2api.exe':'324ab4a281a23926cdefaa51a88db4bea7ac560c7419fd696db71133712cbb2b'};

test('managed gateway accepts an audited previous version and never downgrades unknown versions',()=>{
 const older={packages:[previous,...packages.slice(1)],files:before};
 assert.deepEqual(checkNativeReceipt(older,before),{installed:true,version:'0.2.28',target:'0.2.29',canUpgrade:true,compatible:true});
 assert.deepEqual(checkNativeReceipt({packages,files:after},after),{installed:true,version:'0.2.29',target:'0.2.29',canUpgrade:false,compatible:true});
 for(const entry of [
  {...older,files:after},
  {...older,packages:[{...previous,filename:previous.filename.replace('0.2.28','0.2.30')},...packages.slice(1)]},
  {...older,packages:[{...previous,sha256:'f'.repeat(64)},...packages.slice(1)]},
  {...older,packages:[previous,{...packages[1],sha256:'0'.repeat(64)},packages[2]]},
  {...older,packages:[previous,packages[1],{...packages[2],url:'https://example.invalid/redis.zip'}]},
  {files:before},null
 ]){
  const state=checkNativeReceipt(entry,before);
  assert.ok(!state.canUpgrade&&!state.compatible);
 }
 assert.equal(checkNativeReceipt({...older,files:after},after).compatible,false);
 assert.equal(checkNativeReceipt(older,{...before,'foreign.dll':'f'.repeat(64)}).canUpgrade,false);
});
test('update does not bootstrap a missing gateway or overwrite an unaffiliated folder',async()=>{
 const base=mkdtempSync(join(tmpdir(),'DSH upgrade test-'));
 try{
  assert.equal((await inspectNative(base)).installed,false);
  assert.deepEqual(await upgradeNative(base,{yes:()=>assert.fail('never ask')}),{upgraded:false});
  assert.deepEqual(readdirSync(base),[]);
  const bin=join(base,'native','bin');mkdirSync(bin,{recursive:true});
  const exe=join(bin,'sub2api.exe');writeFileSync(exe,'unmanaged');
  await assert.rejects(upgradeNative(base,{yes:()=>true}),/尚未安装/);
  assert.equal(readFileSync(exe,'utf8'),'unmanaged');
 }finally{rmSync(base,{recursive:true,force:true})}
});
test('offline backup retains the complete tree, omits transient lock and rejects links',async()=>{
 const base=mkdtempSync(join(tmpdir(),'DSH cold backup-'));
 try{
  const root=join(base,'native');
  mkdirSync(join(root,'database','empty'),{recursive:true});
  writeFileSync(join(root,'database','PG_VERSION'),'18');
  writeFileSync(join(root,'admin.env'),'fixture');
  writeFileSync(join(root,'lifecycle.lock'),'temporary');
  const backup=await coldBackup(root);
  assert.equal(readFileSync(join(backup,'database','PG_VERSION'),'utf8'),'18');
  assert.ok(existsSync(join(backup,'database','empty')));
  assert.ok(!existsSync(join(backup,'lifecycle.lock')));
  assert.equal(readFileSync(join(backup,'admin.env'),'utf8'),'fixture');
  writeFileSync(join(root,'admin.env'),'changed');
  assert.equal(readFileSync(join(backup,'admin.env'),'utf8'),'fixture');
  linkSync(join(root,'admin.env'),join(root,'unexpected.link'));
  await assert.rejects(coldBackup(root),/冷备份未通过/);
  await assert.rejects(coldBackup(base),/不是工具箱/);
 }finally{rmSync(base,{recursive:true,force:true})}
});
