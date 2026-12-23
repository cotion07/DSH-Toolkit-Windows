import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,existsSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {safeEntry,checkedPackage,unpack} from '../app/native-fetch.mjs';

const urls={
 sub2api:'https://github.com/Wei-Shaw/sub2api/releases/download/v0.2.29/sub2api.zip',
 postgres:'https://get.enterprisedb.com/postgresql/postgres.zip',
 redis:'https://github.com/redis-windows/redis-windows/releases/download/8.12.2/redis.zip'
};
test('native archives reject unsafe paths, links to other download origins and malformed checksums',()=>{
 for(const path of ['../file','ok/../x','C:/temp/any','file:stream','/abc','a\\..\\b','./foo/NUL.txt','aux','a/dir.','x/./b'])
  assert.equal(safeEntry(path),false,path);
 for(const path of ['pgsql/bin/postgres.exe','./pg/share/ts.dat','Redis-8.12.2-Windows-x64-msys2/','./','LICENSE'])
  assert.equal(safeEntry(path),true,path);
 const r={url:urls.postgres,sha256:'a'.repeat(64)};
 assert.equal(checkedPackage('postgres',r).filename,'postgres.zip');
 for(const extra of [{url:'http://get.enterprisedb.com/p.zip'},{url:'https://example.org/pg.zip'},
   {url:'https://get.enterprisedb.com.invalid/pg.zip'},{filename:'../test.zip'},{sha256:''}])
  assert.throws(()=>checkedPackage('postgres',{...r,...extra}));
 assert.throws(()=>checkedPackage('redis',{url:urls.sub2api,sha256:r.sha256}));
});

const supported=process.platform==='win32'&&process.arch==='x64';
test('tar only accepts a validated ASCII archive in the expected staging directory',async()=>{
 const dir=join(tmpdir(),'staging 中文');
 const pkg=checkedPackage('postgres',{url:urls.postgres,sha256:'a'.repeat(64)});
 for(const [name,file] of [['postgres.zip',join(dir,'other.zip')],['../other.zip',join(dir,'..','other.zip')],['中文.zip',join(dir,'中文.zip')]]){
  await assert.rejects(unpack('unused',{...pkg,filename:name},file,dir,join(dir,'out')),/暂存位置/);
 }
});
test('native installer stages only checked local ZIPs, preserves notices and detects file changes',{skip:!supported},async()=>{
 // This also exposes lossy argv conversion on a Chinese ANSI code page.
 const dir=mkdtempSync(join(tmpdir(),'dsh-runtime 中文 \u{1f9ea}-'));
 const old=process.env.DSH_NATIVE_CACHE;
 try{
  const root=join(dir,'runtime'),app=join(dir,'app'),cache=join(dir,'downloads');
  for(const d of [root,app,cache])mkdirSync(d);
  process.env.DSH_NATIVE_CACHE=cache;
  const script=join(app,'native-fetch.mjs');
  copyFileSync(new URL('../app/native-fetch.mjs',import.meta.url),script);
  const {ensureBinaries}=await import(pathToFileURL(script));
  const tar=join(process.env.SystemRoot,'System32','tar.exe');
  const files={
   sub2api:['sub2api.exe','LICENSE'],
   postgres:['pgsql/bin/postgres.exe','pgsql/bin/initdb.exe','pgsql/bin/pg_ctl.exe','pgsql/bin/pg_isready.exe','pgsql/bin/psql.exe','pgsql/lib/fixture.dll','pgsql/pgAdmin 4/test.exe','pgsql/server_license.txt'],
   redis:['redis-win/redis-server.exe','redis-win/redis-cli.exe','COPYING']
  };
  const records={};
  for(const [n,entries] of Object.entries(files)){
   const cwd=join(dir,n),zip=join(cache,n+'.zip');
   for(const e of entries){
    const dest=join(cwd,e);
    mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,'test data only');
   }
   // Keep the Chinese and space-containing cwd, including on en-US CI.
   const archive=relative(cwd,zip).replaceAll('\\','/');
   assert.equal(archive,'../downloads/'+n+'.zip');
   execFileSync(tar,['-acf',archive,...entries],{cwd,windowsHide:true});
   records[n]={url:urls[n],sha256:createHash('sha256').update(readFileSync(zip)).digest('hex')};
  }
  const manifest=join(app,'native-packages.json');
  writeFileSync(manifest,JSON.stringify({...records,redis:{...records.redis,sha256:'0'.repeat(64)}}));
  await assert.rejects(ensureBinaries(root),/校验未通过/);
  assert.ok(!existsSync(join(root,'bin')));
  writeFileSync(manifest,JSON.stringify(records));
  const bin=await ensureBinaries(root);
  assert.equal(bin,join(root,'bin'));
  assert.ok(!existsSync(join(bin,'pg/pgAdmin 4')));
  for(const f of ['pg/bin/postgres.exe','redis/redis-cli.exe','sub2api.exe','LICENSE','redis-COPYING','pg/server_license.txt'])
   assert.ok(existsSync(join(bin,f)),f);
  assert.equal(await ensureBinaries(root),bin);
  writeFileSync(join(bin,'pg/lib/fixture.dll'),'modified');
  await assert.rejects(ensureBinaries(root),/已变动/);
 }finally{
  if(old===undefined)delete process.env.DSH_NATIVE_CACHE;else process.env.DSH_NATIVE_CACHE=old;
  rmSync(dir,{recursive:true,force:true,maxRetries:2});
 }
});
