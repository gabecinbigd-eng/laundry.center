import { spawnSync } from 'node:child_process';
import { digest, openStore, token } from './store.mjs';

const db=openStore();
if (process.env.CMS_SEND_ENABLED!=='true') {
  console.log('Live workflow mail is paused.');
  process.exit(0);
}
const origin=new URL(process.env.CMS_ORIGIN);
const mailingAddress=process.env.CMS_MAILING_ADDRESS?.trim();
if (origin.protocol!=='https:'||!mailingAddress) throw Error('Configure the public HTTPS origin and verified sender mailing address.');
const emailPattern=/^[A-Z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const eligible=` FROM queue q
  JOIN owners o ON o.id=q.owner AND o.project=q.project
  JOIN steps s ON s.id=q.step AND s.project=q.project
  JOIN workflows w ON w.id=s.workflow AND w.project=q.project
  JOIN projects p ON p.slug=q.project
  WHERE q.state='scheduled' AND q.due_at<=? AND o.opted_in=1 AND o.suppressed=0 AND w.active=1
    AND o.email IS NOT NULL`;
const now=new Date().toISOString();
const rows=db.prepare('SELECT q.*,o.email,s.subject,s.body,p.sender'+eligible+' ORDER BY q.due_at,q.id LIMIT 25').all(now);
for (const row of rows) {
  if (!emailPattern.test(row.email)||!emailPattern.test(row.sender)) continue;
  const mid=`<cms-${digest(row.project+':'+row.id).slice(0,32)}@${row.sender.split('@')[1]}>`;
  const secret=token();
  db.exec('BEGIN IMMEDIATE');
  try {
    const ready=db.prepare('SELECT q.id'+eligible+' AND q.id=?').get(now,row.id);
    if (!ready) {
      db.exec('ROLLBACK');
      continue;
    }
    db.prepare("UPDATE queue SET state='sending',message_id=? WHERE id=?").run(mid,row.id);
    db.prepare('INSERT INTO opt_out VALUES(?,?,?)').run(digest(secret),row.project,row.owner);
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
  const unsubscribe=new URL('/unsubscribe/'+secret,origin).href;
  const body=[row.body,mailingAddress,'Unsubscribe: '+unsubscribe].join('\n\n');
  const header=[
    'From: '+row.sender,'To: '+row.email,
    'Subject: =?UTF-8?B?'+Buffer.from(row.subject.replace(/[\r\n]+/g,' ')).toString('base64')+'?=',
    'Date: '+new Date().toUTCString(),'Message-ID: '+mid,'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','List-Unsubscribe: <'+unsubscribe+'>',
  ];
  const message=header.join('\r\n')+'\r\n\r\n'+Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n')+'\r\n';
  const result=spawnSync('/usr/sbin/sendmail',['-i','-f',row.sender,'-t'], { input:message,timeout:20000 });
  const state=result.status===0?'accepted':'needs_review';
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE queue SET state=? WHERE id=?').run(state,row.id);
    db.prepare("INSERT INTO activities(project,center,owner,channel,direction,body) VALUES(?,?,?,'email','outbound',?)")
      .run(row.project,row.center,row.owner,state+' · '+row.subject+' · '+mid);
    if (state!=='accepted') db.prepare("UPDATE queue SET state='stopped' WHERE project=? AND owner=? AND state='scheduled'").run(row.project,row.owner);
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
console.log('Workflow processing completed.');
