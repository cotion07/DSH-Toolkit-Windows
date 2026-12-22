import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
let text='';
for await(const data of process.stdin)text+=data;
try{
 const request=JSON.parse(text);
 const uid=process.env.DSH_WB_ONCE;
 if(!/^[a-f0-9-]{36}$/.test(uid)||request.tool_name!=='WebSearch'||(request.tool_input?.mode??'lite')!=='lite')throw Error();
 writeFileSync(join(fileURLToPath(new URL('../queries',import.meta.url)),uid+'.once'),'1',{flag:'wx'});
 console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow'}}))
}catch{
 console.error('Only one WebSearch lite call is allowed per request.');
 process.exitCode=2
}
