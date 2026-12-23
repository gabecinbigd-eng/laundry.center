// Trusted SSH/cron entry point. No public endpoint or browser-selected agent identity.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {readFileSync} from 'node:fs';
import { randomUUID, verify } from 'node:crypto';
import {statusOf,assignedTo} from '../ticket-flow.mjs';
import { windowAt, choose } from '../delivery-window.mjs';
import { openWorkflow, team } from '../agent-workflow.mjs';

const root=join(homedir(),'private/laundry-center-agents');
const file=join(root,'workflow.sqlite');
const command=process.argv[2] || 'tick';
const window=windowAt(new Date());
if (!window) { if(command!=='tick') console.log('Outside Central weekday hours'); process.exit(0); }
let signed;
if(command==='submit'){
  const {payload,signature}=JSON.parse(readFileSync(0,'utf8'));
  if(!verify(null,Buffer.from(payload),readFileSync(join(root,'implementation.pub')),Buffer.from(signature,'base64')))
    throw Error('Untrusted implementation evidence');
  signed=JSON.parse(payload);
  if(signed.action!=='submit'|| !Number.isSafeInteger(signed.expires)||signed.expires<Date.now()||signed.expires>Date.now()+120000)
    throw Error('Expired implementation evidence');
}
const store=openWorkflow(file,check=>Boolean(signed && check.action==='submit' && check.ticket===signed.ticket &&
  check.version===signed.version && check.pr===signed.pr && check.sha===signed.sha && Date.now()<signed.expires));
if(store.settings().paused) { if(command!=='tick') console.log('Paused'); process.exit(0); }
const db=new DatabaseSync(file);
db.exec(`PRAGMA busy_timeout=3000;
  CREATE TABLE IF NOT EXISTS dispatches (
    date TEXT NOT NULL, slot TEXT NOT NULL, ticket INTEGER NOT NULL,
    started TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(date,slot)
  );
  CREATE TABLE IF NOT EXISTS dispatch_alerts (
    reference TEXT PRIMARY KEY, state TEXT NOT NULL, recorded TEXT DEFAULT CURRENT_TIMESTAMP
  );`);
function notify(role,ref,message){
  if(!db.prepare("INSERT OR IGNORE INTO dispatch_alerts(reference,state) VALUES(?,'pending')").run(ref).changes) return;
  const result=spawnSync('python3',[join(root,'notify-owner.py'),role,ref],{input:message,timeout:30000});
  db.prepare('UPDATE dispatch_alerts SET state=? WHERE reference=?').run(result.status===0?'accepted':'check delivery',ref);
  if(result.status!==0) throw Error('Check owner message delivery for '+ref);
}

db.exec('BEGIN IMMEDIATE');
const prior=db.prepare('SELECT * FROM dispatches ORDER BY rowid DESC LIMIT 1').get();
const rows=store.list();
const active=choose(rows,prior,window);
const slot=active?.kind==='bug'?window.slot+':bug:'+active.id:window.slot;
if(active) db.prepare('INSERT OR IGNORE INTO dispatches(date,slot,ticket) VALUES(?,?,?)').run(window.date,slot,active.id);
db.exec('COMMIT');
const date=window.date.replaceAll('-','');
if(command==='status'){
  console.log(JSON.stringify({window,active:active?{...active,status:statusOf(active),assignedTo:assignedTo(active)}:null,events:active?store.history(active.id).map(({version,action,role,payload})=>({version,action,role,fields:JSON.parse(payload)})):[]}));
} else if(command==='submit'){
  if(!active || active.id!==signed.ticket || !windowAt(new Date())) throw Error('No active assignment');
  console.log(JSON.stringify(store.apply({role:'dev',principal:'supervisor/dev'},signed)));
} else if(command==='tick'){
  for(const blocked of rows.filter(row=>row.state==='Blocked' && row.reviewDecision!=='rework')){
    const reason=store.history(blocked.id).find(e=>['block','fail'].includes(e.action));
    notify('pm','LC-'+blocked.id+'-blocked-v'+reason.version,
      'A dependency is blocking LC-'+blocked.id+'. Review the reason and responsible party in https://laundry.center/admin/agents?id='+blocked.id);
  }
  if (active && new Date().getTime()-Date.parse(db.prepare('SELECT started FROM dispatches WHERE date=? AND slot=?').get(window.date,slot).started+'Z')>75*60000) {
    const last=store.history(active.id)[0];
    if(Date.now()-Date.parse(last.recorded+'Z')>75*60000)
      notify('pm','LC-'+active.id+'-stalled-'+date,'No recorded progress for 75 minutes on LC-'+active.id+' ('+active.state+'). Check the Codex worker and https://laundry.center/admin/agents?id='+active.id);
  }
} else if (command==='record'){
  // The supervisor may file proposals and development work only. No release or approval capability.
  const assignment={discover:'po',research:'po',prioritize:'pdm',refine:'ba',ready:'ba',plan:'pm',claim:'dev',changed:'dev',block:'pm',resume:'pm'};
  const chunks=[];
  for await(const chunk of process.stdin) chunks.push(chunk);
  const request=JSON.parse(Buffer.concat(chunks));
  const role=assignment[request.action];
  const resuming=request.action==='resume'&&rows.some(t=>t.id===request.ticket&&t.state==='Blocked');
  if((!resuming && active?.id!==request.ticket) || !Object.hasOwn(team,role) || !windowAt(new Date())) throw Error('No authorized task');
  console.log(JSON.stringify(store.apply({role,principal:'supervisor/'+role},{request:randomUUID(),...request})));
} else throw Error('Unknown command');
db.close();
store.close();
