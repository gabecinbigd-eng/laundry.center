import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from './store.mjs';
import { claimMarketingMail, finishMarketingMail, queueIntegrationMarketing } from './marketing.mjs';
import { formatMessage, sendMessage } from './mail-transport.mjs';
import { evaluateSend, loadSendPolicy, signupAllowed, subscriptionEvent, subscriptionStatus } from './send-policy.mjs';
import { receiveProviderEvent } from './provider-events.mjs';

const time=Date.parse('2026-12-09T16:00:00Z');
const address='owner+sales@example.com';
const limits=loadSendPolicy(JSON.stringify({spacingMinutes:60,cap24h:2,cap7d:3,
  startHour:9,endHour:17,fallbackZone:'America/Chicago',provider:'sandbox',providerPerMinute:20,
  domainPerMinute:10,expirationHours:72,groups:[{kind:'list',name:'weekly',spacingMinutes:60,cap24h:1,cap7d:1}]}));

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'cms-send-policy-'));
  const file=join(dir,'cms.sqlite');
  const db=openStore(file);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  db.exec(`INSERT INTO projects VALUES('one','One','sender@example.com'),('two','Two','sender@example.com');
    INSERT INTO owners(project,name,email,source,opted_in) VALUES
      ('one','First','OWNER+Sales@example.com','test',1),('two','Second','owner+sales@example.com','test',1);
    INSERT INTO message_templates(project,name,subject,body) VALUES('one','One','First','Body'),('two','Two','Second','Body');
    INSERT INTO template_delivery_policy VALUES('one',1,'general','marketing'),('two',2,'general','marketing');`);
  return {db,file};
}
const optIn=(db,project)=>subscriptionEvent(db,project,address,'general','opt_in','fixture','v1',time);
const entry=(project='one',recipient=address)=>({project,recipient,classification:'marketing',topic:'general',sender:'sender@example.com',due_at:new Date(time).toISOString()});

test('affirmative topic consent is required and unsubscribe cancels queued sends idempotently',t=>{
  const {db}=fixture(t);
  assert.equal(queueIntegrationMarketing(db,'one',1,1,'fixture',time),false);
  optIn(db,'one');
  assert.equal(queueIntegrationMarketing(db,'one',1,1,'fixture',time),true);
  assert.equal(queueIntegrationMarketing(db,'one',1,1,'fixture',time),false);
  assert.equal(subscriptionStatus(db,'one',address,'news'),'consent unknown');
  for (let i=0;i<2;i++) subscriptionEvent(db,'one',address,'*','opt_out','fixture','v1',time+1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM subscription_events WHERE decision='opt_out'").get().n,1);
  assert.equal(claimMarketingMail(db,1,time+2,limits),null);
  assert.equal(db.prepare('SELECT state FROM marketing_mail').get().state,'unsubscribed');
  assert.equal(subscriptionStatus(db,'one',address,'general'),'unsubscribed');
  optIn(db,'one');
  assert.equal(subscriptionStatus(db,'one',address,'general'),'subscribed');
  assert.equal(subscriptionStatus(db,'one','owner@example.com','general'),'consent unknown');
});

test('simultaneous worker processes share normalized address limits across projects',async t=>{
  const {db,file}=fixture(t);
  for (const [index,project] of ['one','two'].entries()) {
    optIn(db,project);
    queueIntegrationMarketing(db,project,index+1,index+1,'race',time);
  }
  db.exec("INSERT INTO contact_properties VALUES('two',2,'list','weekly','1')");
  const claim=id=>new Promise((resolve,reject)=>{
    const source=`import {openStore} from './cms/store.mjs'; import {claimMarketingMail} from './cms/marketing.mjs';
      const db=openStore(process.env.TEST_DATABASE); console.log(Boolean(claimMarketingMail(db,${id},${time},${JSON.stringify(limits)})));`;
    const worker=spawn(process.execPath,['--input-type=module','-e',source],{
      cwd:new URL('..',import.meta.url),env:{...process.env,TEST_DATABASE:file}
    });
    let output='',errors='';
    worker.stdout.on('data',chunk=>{output+=chunk;});
    worker.stderr.on('data',chunk=>{errors+=chunk;});
    worker.once('error',reject);
    once(worker,'close').then(([status])=>status===0?resolve(output.trim()):reject(Error(errors)));
  });
  assert.deepEqual((await Promise.all([claim(1),claim(2)])).sort(),['false','true']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM send_reservations').get().n,1);
  assert.equal(evaluateSend(db,entry(),limits,time+2*3600000).reason,'next eligible time exceeds expiration');
  const other='other@example.com';
  subscriptionEvent(db,'one',other,'general','opt_in','fixture','v1',time);
  db.prepare('INSERT INTO recipient_delivery_settings VALUES(?,?,?)').run('one',other,'America/Los_Angeles');
  const local=evaluateSend(db,entry('one',other),limits,time);
  assert.equal(local.reason,'recipient local sending hours');
  assert.equal(new Date(local.until).toISOString(),'2026-12-09T17:00:00.000Z');
});

test('authenticated throttling and permanent failures, signup limits, and transport separation',t=>{
  const {db}=fixture(t);
  optIn(db,'one');optIn(db,'two');
  queueIntegrationMarketing(db,'one',1,1,'send',time);
  queueIntegrationMarketing(db,'two',2,2,'pending',time);
  const mail=claimMarketingMail(db,1,time,limits);
  finishMarketingMail(db,mail,'accepted');
  const secret='sandbox-event-secret-at-least-32-bytes';
  const sendEvent=(kind,id,fields={})=>{
    const body=Buffer.from(JSON.stringify({id,kind,messageId:mail.message_id,...fields}));
    const signature=time+'.'+createHmac('sha256',secret).update(time+'.').update(body).digest('hex');
    assert.equal(receiveProviderEvent(db,body,signature,secret,time),true);
  };
  sendEvent('throttled','cooldown',{retryAfterSeconds:120});
  assert.equal(db.prepare('SELECT until FROM provider_send_backoff').get().until,time+120000);
  sendEvent('temporary_failure','temp');
  assert.equal(subscriptionStatus(db,'two',address,'general'),'subscribed');
  sendEvent('complaint','complaint');
  sendEvent('complaint','complaint');
  sendEvent('bounced','hard');
  assert.equal(subscriptionStatus(db,'two',address,'general'),'spam complaint');
  assert.equal(db.prepare('SELECT state FROM marketing_mail WHERE id=2').get().state,'suppressed');
  assert.equal(db.prepare("SELECT count(*) AS n FROM mail_events WHERE kind='complaint'").get().n,1);
  for (let i=0;i<5;i++) assert.equal(signupAllowed(db,'192.0.2.5',address,time),true);
  assert.equal(signupAllowed(db,'192.0.2.6',address.toUpperCase(),time),false);
  assert.equal(signupAllowed(db,'192.0.2.6','other@example.com',time),true);
  const message={sender:'sender@example.com',email:address,subject:'Test',body:'Hello'};
  assert.match(formatMessage(message,mail.message_id,'https://cms.4dfw.biz/unsubscribe/fixture','Address'),/List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
  assert.doesNotMatch(formatMessage(message,mail.message_id,null,''),/List-Unsubscribe/);
  assert.deepEqual(sendMessage({...message,classification:'transactional'},mail.message_id,null,''),{status:1});
});

test('HTTP one-click unsubscribe works without cookies and GET leaves consent intact',async t=>{
  const {db,file}=fixture(t);
  optIn(db,'one');
  queueIntegrationMarketing(db,'one',1,1,'http',time);
  const secret='a'.repeat(64);
  const {digest}=await import('./store.mjs');
  db.prepare('INSERT INTO mail_preferences_tokens VALUES(?,?,?,?)').run(digest(secret),'one',address,1);
  const {createServer}=await import('node:net');
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address();
  await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,[new URL('./app.mjs',import.meta.url).pathname],{env:{...process.env,
    PORT:String(port),CMS_ORIGIN:origin,CMS_DATABASE:file},stdio:['ignore','pipe','pipe']});
  t.after(()=>child.kill());
  let ready=false;
  for (let i=0;i<50&&!ready;i++) {
    await new Promise(resolve=>setTimeout(resolve,40));
    try { ready=(await fetch(origin+'/healthz')).ok; } catch { /* startup */ }
  }
  assert.ok(ready);
  const url=origin+'/unsubscribe/'+secret;
  assert.equal((await fetch(url)).status,200);
  assert.equal(subscriptionStatus(db,'one',address,'general'),'subscribed');
  assert.equal((await fetch(url,{method:'POST',body:new URLSearchParams({wrong:'value'})})).status,400);
  for (let i=0;i<2;i++) {
    const form=new FormData();
    form.set('List-Unsubscribe','One-Click');
    assert.equal((await fetch(url,{method:'POST',body:form})).status,204);
  }
  assert.equal(subscriptionStatus(db,'one',address,'general'),'unsubscribed');
  assert.equal(db.prepare('SELECT state FROM marketing_mail').get().state,'unsubscribed');
  assert.match(await (await fetch(origin+'/preferences/'+secret)).text(),/Subscribe/);
});
