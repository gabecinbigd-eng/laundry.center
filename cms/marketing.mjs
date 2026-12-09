import { defaultTopic, loadSendPolicy, normalizeEmail, policyVersion, reserveSend, subscriptionEvent, subscriptionStatus, suppressAddress } from './send-policy.mjs';
import { digest } from './store.mjs';
import { audience, dbTime, emailAddress, transact, upsertContact } from './audiences.mjs';

export const triggerTypes=['form','tag','list','deal'];
export const dealStages=['new','researching','contacted','in_discussion','qualified','closed_won','closed_lost'];
export const stopMail=(db,project,owner,state)=>{
  db.prepare("UPDATE marketing_mail SET state=? WHERE project=? AND owner=? AND state='queued' AND mode='live'").run(state,project,owner);
  db.prepare("UPDATE automation_enrollments SET state=? WHERE project=? AND owner=? AND state='running'").run(state,project,owner);
};
export function recordConsent(db,project,owner,decision,source,topic=defaultTopic,now=Date.now(),version=policyVersion) {
  db.prepare('INSERT INTO consent_log(project,owner,decision,source) VALUES(?,?,?,?)').run(project,owner,decision,source);
  const address=db.prepare('SELECT email FROM owners WHERE project=? AND id=?').get(project,owner)?.email;
  if (decision==='opt_in') subscriptionEvent(db,project,address,topic,'opt_in',source,version,now);
  if (decision==='declined') subscriptionEvent(db,project,address,topic,'declined',source,version,now);
  if (decision==='unsubscribe') {
    subscriptionEvent(db,project,address,'*','opt_out',source,policyVersion);
    stopMail(db,project,owner,'unsubscribed');
  }
}
export const templateTopic=(db,project,id)=>db.prepare('SELECT topic FROM template_delivery_policy WHERE project=? AND template=?').get(project,id)?.topic||defaultTopic;
const templateFor=(db,project,id)=>db.prepare('SELECT * FROM message_templates WHERE project=? AND id=?').get(project,id);
export function renderMessage(template,owner,center) {
  const aliases={name:owner.name||'there',center:center?.name||'your Laundry Center'};
  const replace=value=>value.replace(/\{\{(name|center)\}\}/g,(_,key)=>aliases[key]);
  return {subject:replace(template.subject),body:replace(template.body)};
}

export function localSchedule(local,zone) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)||!zone) throw Error('Enter a date, time, and IANA timezone.');
  let formatter;
  try { formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short',timeStyle:'short',hourCycle:'h23'}); }
  catch { throw Error('Use a valid IANA timezone.'); }
  const guessed=Date.parse(local+'Z');
  if (!Number.isFinite(guessed)) throw Error('Invalid scheduled time.');
  const matches=[];
  for (let offset=-14*60;offset<=14*60;offset+=15) {
    const utc=guessed+offset*60000;
    if (formatter.format(utc).replace(' ','T')===local) matches.push(utc);
  }
  if (matches.length!==1) throw Error('Choose an unambiguous local time outside the daylight saving transition.');
  return dbTime(matches[0]);
}

function queueMail(db,project,owner,center,template,key,due,campaign=null,enrollment=null,mode='live',recipient=owner.email) {
  if (!emailAddress(recipient)) return false;
  const linked=center?db.prepare('SELECT name FROM centers WHERE project=? AND id=?').get(project,center):null;
  const message=renderMessage(template,owner,linked);
  const queued=db.prepare(`INSERT OR IGNORE INTO marketing_mail(project,owner,center,campaign,enrollment,send_key,due_at,recipient,subject,body,mode)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(project,owner.id,center,campaign,enrollment,key,due,recipient,message.subject,message.body,mode);
  if (queued.changes) {
    const topic=templateTopic(db,project,template.id);
    db.prepare("INSERT INTO mail_delivery_policy VALUES(?,?,'marketing')").run(queued.lastInsertRowid,topic);
    recordMailEvent(db,project,queued.lastInsertRowid,'queued','queue',key);
  }
  return Boolean(queued.changes);
}
export function campaignRecipients(db,project,id) {
  const campaign=db.prepare(`SELECT c.*,s.rules FROM campaigns c JOIN audience_segments s ON s.project=c.project AND s.id=c.segment
    WHERE c.project=? AND c.id=?`).get(project,id);
  if (!campaign) throw Error('Campaign unavailable.');
  const seen=new Set();
  const topic=templateTopic(db,project,campaign.template);
  const contacts=audience(db,project,JSON.parse(campaign.rules),topic).filter(row=>{
    if (!emailAddress(row.email)||subscriptionStatus(db,project,row.email,topic)!=='subscribed') return false;
    const key=row.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  return {campaign,contacts};
}
export function scheduleCampaign(db,project,id,scheduled,zone,now=Date.now()) {
  const due=localSchedule(scheduled,zone);
  if (Date.parse(due)<=now) throw Error('Schedule in the future.');
  return transact(db,()=>{
    const {campaign,contacts}=campaignRecipients(db,project,id);
    if (campaign.state!=='draft'||!contacts.length) throw Error('A draft campaign with eligible contacts is required.');
    const template=templateFor(db,project,campaign.template);
    for (const owner of contacts) {
      const center=db.prepare('SELECT min(center) AS center FROM center_owners WHERE project=? AND owner=?').get(project,owner.id).center;
      queueMail(db,project,owner,center,template,'campaign:'+id+':'+owner.id,due,campaign.id);
    }
    db.prepare("UPDATE campaigns SET state='scheduled',due_at=?,timezone=? WHERE project=? AND id=?").run(due,zone,project,id);
    return contacts.length;
  });
}
export function cancelCampaign(db,project,id) {
  transact(db,()=>{
    db.prepare("UPDATE campaigns SET state='cancelled' WHERE project=? AND id=? AND state IN ('draft','scheduled')").run(project,id);
    db.prepare("UPDATE marketing_mail SET state='cancelled' WHERE project=? AND campaign=? AND state='queued'").run(project,id);
  });
}
export function queueTest(db,project,id,actor,key) {
  const {campaign}=campaignRecipients(db,project,id);
  const account=upsertContact(db,project,{email:actor,name:'Test contact',source:'Campaign test'});
  return queueMail(db,project,{id:account,name:'Test contact'},null,templateFor(db,project,campaign.template),
    'test:'+key,dbTime(Date.now()),campaign.id,null,'test',actor);
}
export function validateSteps(db,project,steps) {
  if (!Array.isArray(steps)||!steps.length||steps.length>30) throw Error('Enter 1–30 automation steps.');
  return steps.map((step,i)=>{
    if (step?.type==='wait'&&Number.isInteger(step.hours)&&step.hours>=0&&step.hours<=8760) return {type:'wait',hours:step.hours};
    if (step?.type==='email'&&Number.isInteger(step.template)&&templateFor(db,project,step.template)) return {type:'email',template:step.template};
    if (step?.type==='task'&&typeof step.title==='string'&&step.title.trim()&&step.title.length<=240&&Number.isInteger(step.hours)&&step.hours>=0&&step.hours<=8760)
      return {type:'task',title:step.title,hours:step.hours};
    if (step?.type==='if'&&['tag','list','consent'].includes(step.field)&&typeof step.value==='string'&&
      step.value.length<=240&&['yes','no'].every(key=>Number.isInteger(step[key])&&step[key]>i+1&&step[key]<=steps.length+1))
      return {type:'if',field:step.field,value:step.value,yes:step.yes,no:step.no};
    throw Error('Invalid step '+(i+1)+'. Branches must point to a later step or the end.');
  });
}
export function emitEvent(db,project,owner,center,event,value,now=Date.now()) {
  const id=db.prepare('INSERT INTO automation_events(project,owner,center,event,value,created_at) VALUES(?,?,?,?,?,?)')
    .run(project,owner,center,event,value,dbTime(now)).lastInsertRowid;
  db.prepare(`INSERT INTO automation_enrollments(project,definition,event,owner,center,due_at)
    SELECT project,id,?,?,?,? FROM automation_definitions WHERE project=? AND trigger=? AND active=1 AND match_value IN ('',?)`).run(id,owner,center,dbTime(now),project,event,value);
  return id;
}

function planStep(db,project,owner,step,index,due) {
  if (step.type==='wait') return {next:index+1,due:dbTime(Date.parse(due)+step.hours*3600000),note:'Wait '+step.hours+' hours'};
  if (step.type==='if') {
    const matches=step.field==='consent' ? (subscriptionStatus(db,project,owner.email,defaultTopic)==='subscribed')===(step.value==='yes') :
      Boolean(db.prepare('SELECT 1 FROM contact_properties WHERE project=? AND owner=? AND kind=? AND name=?')
        .get(project,owner.id,step.field,step.value));
    return {next:step[matches?'yes':'no']-1,due,note:step.field+' = '+step.value+' → '+(matches?'yes':'no')};
  }
  return {next:index+1,due,note:step.type==='task'?'Create task '+step.title:
    subscriptionStatus(db,project,owner.email,templateTopic(db,project,step.template))==='subscribed'?'Queue email template '+step.template:'Skip email because consent is unavailable'};
}

export function dryRun(db,project,owner,steps,now=Date.now()) {
  const trace=[];
  let due=dbTime(now);
  for (let index=0;index<steps.length;) {
    const result=planStep(db,project,owner,steps[index],index,due);
    trace.push({step:index+1,at:due,note:result.note});
    ({next:index,due}=result);
  }
  return trace;
}

export function advanceAutomations(db,now=Date.now()) {
  const date=dbTime(now);
  const due=db.prepare(`SELECT e.id,e.project FROM automation_enrollments e JOIN automation_definitions d
    ON d.id=e.definition AND d.project=e.project WHERE e.state='running' AND d.active=1 AND e.due_at<=? ORDER BY e.due_at,e.id LIMIT 100`).all(date);
  for (const item of due) transact(db,()=>{
    const entry=db.prepare(`SELECT e.*,d.steps FROM automation_enrollments e JOIN automation_definitions d ON d.id=e.definition AND d.project=e.project
      WHERE e.project=? AND e.id=? AND e.state='running' AND d.active=1 AND e.due_at<=?`).get(item.project,item.id,date);
    if (!entry) return;
    const {project,center}=entry;
    const owner=db.prepare('SELECT * FROM owners WHERE project=? AND id=?').get(project,entry.owner);
    const steps=JSON.parse(entry.steps);
    const trace=JSON.parse(entry.trace);
    let cursor=entry.cursor, scheduled=entry.due_at;
    while (cursor<steps.length&&scheduled<=date) {
      const step=steps[cursor];
      const result=planStep(db,project,owner,step,cursor,scheduled);
      trace.push({step:cursor+1,at:scheduled,note:result.note});
      if (step.type==='task') addTask(db,project,{owner:owner.id,center,title:step.title,due:dbTime(now+step.hours*3600000)});
      if (step.type==='email'&&subscriptionStatus(db,project,owner.email,templateTopic(db,project,step.template))==='subscribed')
        queueMail(db,project,owner,center,templateFor(db,project,step.template),'automation:'+entry.id+':'+cursor,scheduled,null,entry.id);
      cursor=result.next; scheduled=result.due;
    }
    db.prepare('UPDATE automation_enrollments SET cursor=?,due_at=?,trace=?,state=? WHERE project=? AND id=?')
      .run(cursor,scheduled,JSON.stringify(trace),cursor>=steps.length?'complete':'running',project,entry.id);
  });
  return due.length;
}

export function addTask(db,project,{center=null,owner=null,title,due,kind=null,assignee=null}) {
  return db.prepare('INSERT INTO followup_tasks(project,center,owner,kind,assignee,title,due_at) VALUES(?,?,?,?,?,?,?)')
    .run(project,center,owner,kind,assignee,title,due).lastInsertRowid;
}
export function submitInquiry(db,project,form,data,now=Date.now()) {
  if (!data.name||!emailAddress(data.email)||!data.message) throw Error('Enter a name, valid email, and message.');
  const fingerprint=digest(JSON.stringify([data.email,data.message,Boolean(data.consent)]));
  return transact(db,()=>{
    const page=db.prepare('SELECT * FROM lead_forms WHERE project=? AND id=? AND published=1').get(project,form);
    if (!page) throw Error('Form unavailable.');
    const duplicate=db.prepare('SELECT id FROM inquiries WHERE project=? AND form=? AND fingerprint=?').get(project,form,fingerprint);
    if (duplicate) return {duplicate:true,id:duplicate.id};
    const owner=upsertContact(db,project,{...data,source:'Website form '+page.slug});
    db.prepare("INSERT OR IGNORE INTO center_owners VALUES(?,?,?,'other')").run(project,page.center,owner);
    const time=dbTime(now);
    const result=db.prepare(`INSERT INTO inquiries(project,form,center,owner,message,source,consent,submitted_at,fingerprint)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(project,form,page.center,owner,data.message,data.source,data.consent?1:0,time,fingerprint);
    const topic=db.prepare('SELECT topic FROM form_subscription_topics WHERE project=? AND form=?').get(project,form)?.topic||defaultTopic;
    recordConsent(db,project,owner,data.consent?'opt_in':'declined','Form '+page.slug+' #'+result.lastInsertRowid,topic,now,policyVersion);
    if (data.consent) db.prepare('UPDATE owners SET opted_in=1 WHERE project=? AND id=? AND suppressed=0').run(project,owner);
    db.prepare("INSERT INTO activities(project,center,owner,channel,direction,body) VALUES(?,?,?,'note','inbound',?)")
      .run(project,page.center,owner,'Website inquiry · '+data.message);
    addTask(db,project,{center:page.center,owner,title:'Respond to '+page.kind+' inquiry',due:dbTime(now+86400000)});
    emitEvent(db,project,owner,page.center,'form',page.slug,now);
    return {id:result.lastInsertRowid,owner};
  });
}

export function recordMailEvent(db,project,id,kind,source,key) {
  if (!['queued','accepted','delivered','bounced','complaint','temporary_failure','throttled','replied','clicked','unsubscribed','simulated','needs_review','suppressed','cancelled'].includes(kind))
    throw Error('Unsupported mail event.');
  const mail=db.prepare('SELECT * FROM marketing_mail WHERE project=? AND id=?').get(project,id);
  if (!mail) throw Error('Message unavailable.');
  const inserted=db.prepare('INSERT OR IGNORE INTO mail_events(project,mail,kind,source,event_key) VALUES(?,?,?,?,?)')
    .run(project,id,kind,source,key).changes;
  if (inserted&&kind==='replied'&&mail.mode==='live') stopMail(db,project,mail.owner,'replied');
  if (inserted&&kind==='unsubscribed'&&mail.mode==='live') recordConsent(db,project,mail.owner,'unsubscribe',source);
  if (inserted&&['bounced','complaint'].includes(kind)&&mail.mode==='live') {
    suppressAddress(db,project,mail.recipient,kind==='bounced'?'hard bounce':'spam complaint');
    db.prepare('UPDATE owners SET suppressed=1 WHERE project=? AND id=?').run(project,mail.owner);
    stopMail(db,project,mail.owner,'bounced');
  }
  return Boolean(inserted);
}

export function claimMarketingMail(db,id,now=Date.now(),policy=loadSendPolicy()) {
  return claimQueuedMail(db,id,now,policy);
}

export function simulateMarketingClaim(db,id,now) {
  return claimQueuedMail(db,id,now,undefined);
}

// Authenticated integrations can enqueue approved marketing templates with a caller-stable event identifier.
export function queueIntegrationMarketing(db,project,ownerId,templateId,eventId,now=Date.now()) {
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(eventId)) throw Error('A stable integration event ID is required.');
  return transact(db,()=>{
    const owner=db.prepare('SELECT * FROM owners WHERE project=? AND id=?').get(project,ownerId);
    const template=templateFor(db,project,templateId);
    if (!owner||!template) throw Error('Project contact or marketing template unavailable.');
    if (subscriptionStatus(db,project,owner.email,templateTopic(db,project,templateId))!=='subscribed') return false;
    return queueMail(db,project,owner,null,template,'integration:'+eventId,dbTime(now));
  });
}

function claimQueuedMail(db,id,now,policy) {
  return transact(db,()=>{
    const mail=db.prepare(`SELECT m.*,o.email,o.opted_in,o.suppressed,p.sender, a.state AS enrollment_state,
      d.active AS workflow_active,c.state AS campaign_state
      FROM marketing_mail m JOIN projects p ON p.slug=m.project JOIN owners o ON o.project=m.project AND o.id=m.owner
      LEFT JOIN campaigns c ON c.project=m.project AND c.id=m.campaign
      LEFT JOIN automation_enrollments a ON a.project=m.project AND a.id=m.enrollment
      LEFT JOIN automation_definitions d ON d.project=a.project AND d.id=a.definition
      WHERE m.id=? AND m.state='queued' AND m.due_at<=?`).get(id,dbTime(now));
    if (!mail||!emailAddress(mail.sender)) return null;
    if (mail.mode==='test'&&!db.prepare('SELECT 1 FROM memberships WHERE project=? AND email=?').get(mail.project,mail.recipient)) return null;
    if (mail.mode==='live') {
      if (mail.enrollment&&mail.workflow_active!==1) return null;
      const topic=db.prepare('SELECT topic FROM mail_delivery_policy WHERE id=?').get(id)?.topic||defaultTopic;
      if (subscriptionStatus(db,mail.project,mail.recipient,topic)!=='subscribed'||normalizeEmail(mail.email)!==normalizeEmail(mail.recipient)||
        (mail.campaign&&mail.campaign_state!=='scheduled')||
        (mail.enrollment&&!['running','complete'].includes(mail.enrollment_state))) {
        db.prepare("UPDATE marketing_mail SET state='suppressed' WHERE id=?").run(id);
        return null;
      }
    }
    if (mail.mode==='live' && policy!==undefined) {
      const metadata=db.prepare('SELECT topic,classification FROM mail_delivery_policy WHERE id=?').get(id);
      const decision=reserveSend(db,{...mail,...metadata},'marketing:'+id,policy,now);
      if (decision.state!=='eligible') {
        if (decision.state!=='deferred') db.prepare('UPDATE marketing_mail SET state=? WHERE id=?').run(decision.state,id);
        return null;
      }
    }
    const messageId=(policy===undefined?'<cms-simulation-':'<cms-marketing-')+digest(mail.project+':'+id).slice(0,32)+'@'+mail.sender.split('@')[1]+'>';
    db.prepare("UPDATE marketing_mail SET state='sending',message_id=? WHERE id=?").run(messageId,id);
    return {...mail,message_id:messageId};
  });
}

export function finishMarketingMail(db,mail,state) {
  if (!['accepted','needs_review','simulated'].includes(state)) throw Error('Invalid send outcome.');
  return transact(db,()=>{
    if (!db.prepare("UPDATE marketing_mail SET state=? WHERE project=? AND id=? AND state='sending'").run(state,mail.project,mail.id).changes) return false;
    recordMailEvent(db,mail.project,mail.id,state,'worker',mail.message_id);
    if (state==='needs_review'&&mail.mode==='live') stopMail(db,mail.project,mail.owner,'needs_review');
    return true;
  });
}
