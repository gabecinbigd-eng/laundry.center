import { loadSendPolicy, normalizeEmail, providerBackoff, reserveSend, subscriptionStatus } from './send-policy.mjs';
import { advanceAutomations, claimMarketingMail, finishMarketingMail } from './marketing.mjs';
import { sendMessage, emailPattern } from './mail-transport.mjs';
import { prepareTracking, pruneTracking } from './tracking.mjs';
import { digest, openStore, token } from './store.mjs';

const db=openStore();
advanceAutomations(db);
try { pruneTracking(db); } catch { console.error("Tracking cleanup deferred."); }
if (process.env.CMS_SEND_ENABLED!=='true') {
  console.log('Live workflow mail is paused.');
  process.exit(0);
}
const policy=loadSendPolicy();
if (!policy) throw Error('Marketing limits must be configured before enabling the worker.');
const origin=new URL(process.env.CMS_ORIGIN);
const mailingAddress=process.env.CMS_MAILING_ADDRESS?.trim();
if (origin.protocol!=='https:'||!mailingAddress) throw Error('Configure the public HTTPS origin and verified sender mailing address.');
const eligible=` FROM queue q
  JOIN owners o ON o.id=q.owner AND o.project=q.project
  JOIN steps s ON s.id=q.step AND s.project=q.project
  JOIN workflows w ON w.id=s.workflow AND w.project=q.project
  JOIN projects p ON p.slug=q.project
  WHERE q.state='scheduled' AND q.due_at<=? AND w.active=1
    AND NOT EXISTS(SELECT 1 FROM mail_deferrals d WHERE d.delivery='legacy:'||q.id AND d.until>unixepoch()*1000)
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
    const current=db.prepare('SELECT o.email'+eligible+' AND q.id=?').get(now,row.id);
    const decision=normalizeEmail(current?.email)===normalizeEmail(row.email)
      ?reserveSend(db,{...row,recipient:row.email,topic:'general',classification:'marketing'},'legacy:'+row.id,policy)
      :{state:'suppressed'};
    if (decision.state!=='eligible') {
      if (decision.state!=='deferred') db.prepare('UPDATE queue SET state=? WHERE id=?').run(decision.state,row.id);
      db.exec('COMMIT');
      continue;
    }
    db.prepare("UPDATE queue SET state='sending',message_id=? WHERE id=?").run(mid,row.id);
    db.prepare('INSERT INTO opt_out VALUES(?,?,?)').run(digest(secret),row.project,row.owner);
    db.prepare('INSERT INTO mail_preferences_tokens VALUES(?,?,?,NULL)').run(digest(secret),row.project,normalizeEmail(row.email));
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
  const unsubscribe=new URL('/unsubscribe/'+secret,origin).href;
  if (subscriptionStatus(db,row.project,row.email,'general')!=='subscribed') {
    db.prepare("UPDATE queue SET state='suppressed' WHERE id=?").run(row.id);
    continue;
  }
  const result=sendMessage({...row,classification:'marketing'},mid,unsubscribe,mailingAddress);
  if (result.status===75) providerBackoff(db,policy.provider,Date.now()+(policy.temporaryBackoffSeconds||300)*1000);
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
for (const candidate of db.prepare(`SELECT m.id FROM marketing_mail m WHERE m.state='queued' AND m.due_at<=?
  AND NOT EXISTS(SELECT 1 FROM mail_deferrals d WHERE d.delivery='marketing:'||m.id AND d.until>unixepoch()*1000)
  AND (m.enrollment IS NULL OR EXISTS(SELECT 1 FROM automation_enrollments a JOIN automation_definitions d
    ON d.project=a.project AND d.id=a.definition WHERE a.project=m.project AND a.id=m.enrollment AND d.active=1))
  ORDER BY m.due_at,m.id LIMIT 25`).all(now)) {
  const mail=claimMarketingMail(db,candidate.id,Date.now(),policy);
  if (!mail) continue;
  const unsubscribe=token();
  const url=mail.mode==='live'?new URL('/unsubscribe/'+unsubscribe,origin).href:null;
  if (url) {
    const hash=digest(unsubscribe);
    db.prepare('INSERT INTO opt_out VALUES(?,?,?)').run(hash,mail.project,mail.owner);
    db.prepare('INSERT INTO marketing_unsubscribe_links VALUES(?,?,?)').run(hash,mail.project,mail.id);
    db.prepare('INSERT INTO mail_preferences_tokens VALUES(?,?,?,?)').run(hash,mail.project,normalizeEmail(mail.recipient),mail.id);
  }
  let tracking;
  try { tracking=prepareTracking(db,mail,origin); } catch { console.error("Tracking preparation failed. Sending original email."); }
  const topic=db.prepare('SELECT topic FROM mail_delivery_policy WHERE id=?').get(mail.id)?.topic;
  if (mail.mode==='live'&&subscriptionStatus(db,mail.project,mail.recipient,topic)!=='subscribed') {
    db.prepare("UPDATE marketing_mail SET state='suppressed' WHERE id=?").run(mail.id);
    continue;
  }
  const result=sendMessage({...mail,email:mail.recipient,classification:mail.mode==='live'?'marketing':'operator-preview'},mail.message_id,url,mailingAddress,tracking);
  if (result.status===75) providerBackoff(db,policy.provider,Date.now()+(policy.temporaryBackoffSeconds||300)*1000);
  finishMarketingMail(db,mail,result.status===0?'accepted':'needs_review');
}
console.log('Workflow processing completed.');
