import { recordMailEvent, stopMail } from './marketing.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';

const db=openStore();
db.exec(`CREATE TABLE IF NOT EXISTS inbound_email (message_id TEXT PRIMARY KEY,
  project TEXT NOT NULL, activity INTEGER NOT NULL REFERENCES activities(id))`);
const sent=db.prepare(`SELECT q.message_id,q.project,q.center,q.owner,NULL AS mail FROM queue q JOIN projects p ON p.slug=q.project
  WHERE q.state='accepted' AND q.message_id IS NOT NULL AND p.sender='gabe@4dfw.biz'
  UNION ALL SELECT m.message_id,m.project,m.center,m.owner,m.id FROM marketing_mail m
  JOIN projects p ON p.slug=m.project WHERE m.state='accepted' AND m.mode='live' AND p.sender='gabe@4dfw.biz'`).all();
if (!sent.length) {
  console.log('No CMS outbound email threads to check.');
  process.exit(0);
}
const refs=new Map(sent.map(item=>[item.message_id,item]));
const parser=fileURLToPath(new URL('./read-workflow-replies.py',import.meta.url));
const result=spawnSync('/usr/bin/python3',[parser],{input:JSON.stringify([...refs.keys()]),encoding:'utf8',timeout:90000,maxBuffer:16*1024*1024});
if (result.status!==0) throw new Error('CMS inbox scan failed.');
let count=0;
for (const line of result.stdout.split('\n').filter(Boolean)) {
  const reply=JSON.parse(line);
  const context=refs.get(reply.ref);
  if (!context) continue;
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing=db.prepare('SELECT 1 FROM inbound_email WHERE message_id=?').get(reply.id);
    if (context.mail) {
      if (recordMailEvent(db,context.project,context.mail,'replied','maildir',reply.id)) {
        if (context.center) db.prepare("INSERT INTO activities(project,center,owner,channel,direction,body) VALUES(?,?,?,'email','inbound',?)")
          .run(context.project,context.center,context.owner,[reply.sender,reply.subject,reply.body].join('\n').slice(0,4000));
        db.prepare("UPDATE queue SET state='stopped' WHERE project=? AND owner=? AND state='scheduled'").run(context.project,context.owner);
        count++;
      }
    } else if (!existing) {
      const activity=db.prepare("INSERT INTO activities(project,center,owner,channel,direction,body) VALUES(?,?,?,'email','inbound',?)")
        .run(context.project,context.center,context.owner,[reply.sender,reply.subject,reply.body].join('\n').slice(0,4000));
      db.prepare('INSERT INTO inbound_email VALUES(?,?,?)').run(reply.id,context.project,activity.lastInsertRowid);
      db.prepare("UPDATE queue SET state='stopped' WHERE project=? AND owner=? AND state='scheduled'").run(context.project,context.owner);
      stopMail(db,context.project,context.owner,'replied');
      count++;
    }
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
console.log('New matched replies:',count);
