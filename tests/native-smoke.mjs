/** Explicit live test. Creates a new disposable native gateway and never accepts terms. */
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {startNative,stopNative,layout,nativeUrl} from '../app/native.mjs';
import {verifyServer} from '../app/priority/gateway.mjs';
import {withStack} from '../app/gateway.mjs';
import {deployment} from '../app/options.mjs';
if(process.argv[2]!=='--run')throw Error('Use --run to opt into download, temporary local services and automatic cleanup.');
const base=mkdtempSync(join(process.env.DSH_QA_PARENT||tmpdir(),'DSH 终验 中文-'));
const d=layout(base);
const fingerprint=()=>createHash('sha256').update(readFileSync(d.adminFile)).digest('hex');
async function check(){
 const result=await fetch(nativeUrl+'/health',{signal:AbortSignal.timeout(5000),redirect:'error'});
 assert.ok(result.ok);
 await result.body?.cancel();
 assert.ok(await verifyServer(d));
 let ready=false;
 try{await withStack(base,async()=>{ready=true},true)}
 catch(e){
  assert.match(e.message,/合规条款/);
  console.log('PASS authenticated first-run check, agreement left for the user');
  ready=true;
 }
 assert.ok(ready);
}
let started=false,done=false;
try{
 assert.equal(deployment(base),null);
 await startNative(base,true);
 started=true;
 assert.equal(deployment(base),'native');
 await check();
 const orig=fingerprint();
 console.log('PASS clean boot + loopback listener ownership + health');
 await startNative(base);
 assert.ok(fingerprint()===orig);
 console.log('PASS idempotent start');
 await stopNative(base);
 started=false;
 assert.ok(existsSync(join(d.root,'database','PG_VERSION')));
 console.log('PASS verified stop, data retained');
 await startNative(base);
 started=true;
 await check();
 assert.ok(fingerprint()===orig);
 console.log('PASS restart with existing database, credentials and cache');
 done=true;
}finally{
 if(started)await stopNative(base);
 if(done)rmSync(base,{recursive:true,force:true,maxRetries:3});
 else console.error('Failed. Preserving the isolated test folder for diagnosis',base);
}
console.log('PASS isolated native gateway lifecycle');
