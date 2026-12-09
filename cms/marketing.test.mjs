import { emailCampaignLink, saveSocialIntegration } from './social-profile.mjs';
import { searchContact } from './contact-research.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { addCenter, hashPassword, openStore } from './store.mjs';
import { audience, contactPreview, transact, upsertContact } from './audiences.mjs';
import { advanceAutomations, cancelCampaign, simulateMarketingClaim, finishMarketingMail, localSchedule,
  recordMailEvent, scheduleCampaign, submitInquiry } from './marketing.mjs';
import { receiveProviderEvent } from './provider-events.mjs';

const start=Date.parse('2026-12-09T12:00:00Z');
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'cms-marketing-'));
  const file=join(dir,'test.sqlite');
  const db=openStore(file);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  db.exec(`INSERT INTO projects VALUES('laundrocat','LaundroCat','gabe@4dfw.biz'),('myjobs','My Jobs','work@example.com');
    INSERT INTO message_templates(project,name,subject,body) VALUES('laundrocat','Welcome','Hi {{name}}','For {{center}}');
    INSERT INTO audience_segments(project,name,rules) VALUES('laundrocat','Eligible','{"consent":"yes"}');`);
  const center=addCenter(db,'laundrocat',{name:'Demo Laundry',street:'100 Main St',city:'Dallas',region:'TX',
    postal:'75201',source:'test',source_id:'test',source_url:'https://example.com',observed:'2026-12-09',services:['wash and fold']});
  const form=db.prepare("INSERT INTO lead_forms(project,slug,kind,title,intro,center,embed_origin,published) VALUES('laundrocat','service','service','Service inquiry','Tell us more',?,'https://laundrocat.4dfw.biz',1)").run(center).lastInsertRowid;
  const steps=[{type:'if',field:'consent',value:'yes',yes:2,no:5},{type:'email',template:1},{type:'wait',hours:24},{type:'email',template:1}];
  db.prepare("INSERT INTO automation_definitions(project,name,version,trigger,match_value,steps,active) VALUES('laundrocat','Follow-up',1,'form','service',?,1)").run(JSON.stringify(steps));
  return {db,file,center,form};
}

test('CSV preview and repeat import preserve project membership, consent, and duplicate records',t=>{
  const {db}=fixture(t);
  upsertContact(db,'myjobs',{name:'Other account',email:'owner@example.com',source:'operator'});
  const csv='Full name,Email,Phone\n"Lee, Sam",OWNER@example.com,123\nDuplicate,owner@example.com,521\nMissing,broken,';
  const mapping={name:'Full name',email:'Email',phone:'Phone'};
  const preview=contactPreview(db,'laundrocat',csv,mapping);
  assert.deepEqual(preview.map(row=>[row.name,row.error,row.existing]),[
    ['Lee, Sam','',null],['Duplicate','Repeated in file',null],['Missing','Valid email required',null]]);
  for (let i=0;i<2;i++) transact(db,()=>upsertContact(db,'laundrocat',{...preview[0],source:'CSV'}));
  const own=db.prepare('SELECT * FROM owners WHERE project=?').all('laundrocat');
  assert.equal(own.length,1);
  assert.equal(own[0].opted_in,0);
  assert.equal(audience(db,'laundrocat',{consent:'yes'}).length,0);
  assert.equal(audience(db,'myjobs',{})[0].name,'Other account');
});

test('service inquiry, consent, task, simulated email, and reply suppression',t=>{
  const {db,center,form}=fixture(t);
  const data={name:'Sam',email:'owner@example.com',phone:'',source:'website',message:'Help with pickup service',consent:true};
  assert.throws(()=>submitInquiry(db,'myjobs',form,data,start),/unavailable/);
  const {owner}=submitInquiry(db,'laundrocat',form,data,start);
  assert.equal(submitInquiry(db,'laundrocat',form,data,start).duplicate,true);
  assert.equal(db.prepare('SELECT center FROM inquiries').get().center,center);
  assert.equal(db.prepare('SELECT decision FROM consent_log').get().decision,'opt_in');
  assert.equal(db.prepare('SELECT count(*) AS n FROM followup_tasks').get().n,1);
  assert.equal(audience(db,'laundrocat',{region:'TX',service:'wash and fold',consent:'yes'})[0].id,owner);
  advanceAutomations(db,start);
  const mail=simulateMarketingClaim(db,1,start);
  assert.equal(mail.subject,'Hi Sam');
  assert.match(mail.body,/Demo Laundry/);
  assert.equal(simulateMarketingClaim(db,1,start),null);
  finishMarketingMail(db,mail,'simulated');
  assert.equal(finishMarketingMail(db,mail,'simulated'),false);
  advanceAutomations(db,start+86400000);
  assert.equal(db.prepare("SELECT count(*) AS n FROM marketing_mail WHERE state='queued'").get().n,1);
  assert.equal(recordMailEvent(db,'laundrocat',1,'replied','fixture','reply-1'),true);
  assert.equal(recordMailEvent(db,'laundrocat',1,'replied','fixture','reply-1'),false);
  assert.equal(simulateMarketingClaim(db,2,start+86400000),null);
  assert.equal(db.prepare('SELECT state FROM marketing_mail WHERE id=2').get().state,'replied');
  const decline=submitInquiry(db,'laundrocat',form,{...data,email:'declined@example.com',consent:false},start);
  advanceAutomations(db,start+172800000);
  assert.equal(db.prepare('SELECT opted_in FROM owners WHERE id=?').get(decline.owner).opted_in,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM marketing_mail WHERE owner=?').get(decline.owner).n,0);
});

test('broadcast scheduling, opt-out, cancellation and signed provider evidence',t=>{
  const {db,form}=fixture(t);
  submitInquiry(db,'laundrocat',form,{name:'Sam',email:'owner@example.com',source:'web',message:'Hello',consent:true},start);
  db.exec("INSERT INTO campaigns(project,name,segment,template) VALUES('laundrocat','A',1,1),('laundrocat','B',1,1),('laundrocat','C',1,1)");
  assert.equal(localSchedule('2026-12-09T08:00','America/Chicago'),'2026-12-09T14:00:00.000Z');
  assert.throws(()=>localSchedule('2026-11-01T01:30','America/Chicago'),/unambiguous/);
  assert.throws(()=>localSchedule('2026-03-08T02:30','America/Chicago'),/unambiguous/);
  const due=Date.parse('2026-12-09T14:00:00Z');
  for (const id of [1,2,3]) assert.equal(scheduleCampaign(db,'laundrocat',id,'2026-12-09T08:00','America/Chicago',start),1);
  assert.throws(()=>scheduleCampaign(db,'laundrocat',1,'2026-12-09T08:00','America/Chicago',start),/draft/);
  assert.equal(simulateMarketingClaim(db,1,start),null);
  const mail=simulateMarketingClaim(db,1,due);
  finishMarketingMail(db,mail,'accepted');
  const raw=Buffer.from(JSON.stringify({id:'delivery-one',messageId:mail.message_id,kind:'delivered'}));
  const secret='fixture-secret-with-at-least-32-bytes';
  const signature=due+'.'+createHmac('sha256',secret).update(due+'.').update(raw).digest('hex');
  assert.equal(receiveProviderEvent(db,raw,signature,'wrong',due),false);
  assert.equal(receiveProviderEvent(db,raw,signature,secret,due),true);
  assert.equal(receiveProviderEvent(db,raw,signature,secret,due),true);
  assert.equal(db.prepare("SELECT count(*) AS n FROM mail_events WHERE kind='delivered'").get().n,1);
  cancelCampaign(db,'laundrocat',3);
  recordMailEvent(db,'laundrocat',1,'unsubscribed','fixture','unsub-1');
  assert.equal(simulateMarketingClaim(db,2,due),null);
  assert.equal(db.prepare('SELECT state FROM marketing_mail WHERE id=2').get().state,'unsubscribed');
  assert.equal(db.prepare('SELECT state FROM marketing_mail WHERE id=3').get().state,'cancelled');
});

test('HTTP hosted form rejects cross-site writes and keeps project administration private',async t=>{
  const {db,file,center}=fixture(t);
  db.prepare("INSERT INTO accounts VALUES('admin@example.com',?)").run(hashPassword('fixture-password'));
  db.exec("INSERT INTO memberships VALUES('laundrocat','admin@example.com')");
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['app.mjs'],{cwd:new URL('./',import.meta.url),env:{...process.env,
    CMS_DATABASE:file,CMS_ORIGIN:base,CMS_BIND:'127.0.0.1',PORT:String(port)},stdio:'ignore'});
  t.after(()=>{child.kill();});
  for (let tries=0;;tries++) {
    try { if ((await fetch(base+'/healthz')).ok) break; } catch(error) { if(tries===30) throw error; }
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  const route='/lead/laundrocat/service';
  const send=(path,fields,origin=base)=>fetch(base+path,{method:'POST',headers:{Origin:origin},body:new URLSearchParams(fields),redirect:'manual'});
  assert.match((await fetch(base+route+'/embed')).headers.get('content-security-policy'),/frame-ancestors https:\/\/laundrocat.4dfw.biz/);
  const data={name:'Sam',email:'sam@example.com',message:'Price for laundry',source:'test-ad',consent:'yes'};
  assert.equal((await send(route,data,'https://unrelated.example')).status,403);
  assert.equal((await send(route,{...data,website:'bot'})).status,202);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inquiries').get().n,0);
  assert.equal((await send(route,data)).status,202);
  assert.equal((await send(route,data)).status,202);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inquiries').get().n,1);
  assert.equal((await fetch(base+'/p/laundrocat/forms',{redirect:'manual'})).status,303);
  const login=await send('/login',{email:'admin@example.com',password:'fixture-password'});
  assert.equal(login.status,303);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  for (const route of ['audiences','forms','campaigns','automations','deals'])
    assert.equal((await fetch(base+'/p/laundrocat/'+route,{headers:{Cookie:cookie}})).status,200);
  assert.equal((await fetch(base+'/p/myjobs/forms',{headers:{Cookie:cookie}})).status,404);
  const contact=db.prepare("SELECT id FROM owners WHERE email='sam@example.com'").get().id;
  const research='/p/laundrocat/contacts/'+contact+'/research';
  const prompt='/p/laundrocat/emailprompt?owner='+contact;
  assert.equal((await fetch(base+research,{headers:{Cookie:cookie}})).status,200);
  assert.equal((await fetch(base+'/p/myjobs/contacts/'+contact+'/research',{headers:{Cookie:cookie}})).status,404);
  const save=(status,note)=>fetch(base+research,{method:'POST',redirect:'manual',
    headers:{Cookie:cookie,Origin:base},body:new URLSearchParams({csrf:db.prepare('SELECT csrf FROM sessions').get().csrf,
      category:'news',title:status,url:'https://example.com/'+status,status,note})});
  assert.equal((await save('candidate','Speculative expansion')).status,303);
  assert.equal((await save('verified','Published new pickup schedule')).status,303);
  const generated=await (await fetch(base+prompt,{headers:{Cookie:cookie}})).text();
  assert.match(generated,/Published new pickup schedule/);
  assert.match(generated,/https:\/\/laundry.center/);
  assert.doesNotMatch(generated,/Speculative expansion|sam@example.com/);
  const csrf=db.prepare('SELECT csrf FROM sessions').get().csrf;
  const admin=(section,fields)=>fetch(base+'/p/laundrocat/'+section,{method:'POST',redirect:'manual',
    headers:{Cookie:cookie,Origin:base},body:new URLSearchParams({csrf,...fields})});
  assert.equal((await admin('forms',{action:'form',title:'Consult',slug:'consult',kind:'consultation',center})).status,303);
  assert.equal((await fetch(base+'/lead/laundrocat/consult')).status,404);
  assert.equal((await admin('forms',{action:'publish',id:2,published:1})).status,303);
  assert.equal((await fetch(base+'/lead/laundrocat/consult')).status,200);
  const draft=await admin('audiences',{action:'preview',csv:'Name,Email\nNew,import@example.com',name:'Name',email:'Email'});
  assert.equal(draft.status,303);
  const preview=new URL(draft.headers.get('location'),base).searchParams.get('import');
  assert.equal((await admin('audiences',{action:'import',id:preview,resolution:'keep'})).status,303);
  assert.equal((await admin('audiences',{action:'import',id:preview,resolution:'keep'})).status,422);
  assert.equal(db.prepare("SELECT opted_in FROM owners WHERE email='import@example.com'").get().opted_in,0);
  db.prepare("INSERT INTO opportunities(project,center,kind,stage,notes) VALUES('laundrocat',?,'acquisition','new','Sensitive')").run(center);
  assert.equal((await admin('deals',{action:'assign',center,kind:'acquisition',stage:'researching',assignee:'admin@example.com'})).status,303);
  assert.equal(db.prepare('SELECT stage FROM deal_stage_history').get().stage,'researching');
  assert.doesNotMatch(await (await fetch(base+'/lead/laundrocat/consult')).text(),/Sensitive/);
});

test('contact research sends only public search context and rejects unsafe source links',async()=>{
  const requests=[];
  const results=await searchContact({owner:{name:'Sample Operator',email:'private@example.com'},
    centers:[{name:'Sample Laundry',city:'Dallas',region:'TX'}]},'test-only-key',async (url,options)=>{
    requests.push(url);
    assert.equal(url.hostname,'api.search.brave.com');
    assert.equal(options.headers['X-Subscription-Token'],'test-only-key');
    assert.doesNotMatch(url.searchParams.get('q'),/private@example.com/);
    return {ok:true,json:async()=>({web:{results:[{url:'https://example.com/news',title:'Local news'},
      {url:'javascript:alert(1)',title:'Unsafe'}]}})};
  });
  assert.equal(requests.length,3);
  assert.equal(results[2].items.length,1);
  assert.equal(requests[2].searchParams.get('freshness'),'py');
});

test('social profile IDs are owned by the account and imports preserve edits',t=>{
  const {db}=fixture(t);
  db.exec("INSERT INTO accounts VALUES('owner@example.com','fixture'),('other@example.com','fixture')");
  saveSocialIntegration(db,'owner@example.com','linkedin','','10605612');
  saveSocialIntegration(db,'other@example.com','linkedin','','200');
  saveSocialIntegration(db,'owner@example.com','linkedin','','300');
  saveSocialIntegration(db,'owner@example.com','linkedin','','10605612',{keepExisting:true});
  assert.equal(db.prepare("SELECT identifier FROM profile_social_integrations WHERE email='owner@example.com'").get().identifier,'300');
  assert.equal(db.prepare("SELECT identifier FROM profile_social_integrations WHERE email='other@example.com'").get().identifier,'200');
  assert.throws(()=>saveSocialIntegration(db,'owner@example.com','linkedin','','<script>bad</script>'));
  const link=new URL(emailCampaignLink('https://laundry.center/?offer=one#intro','Owner outreach'));
  assert.equal(link.searchParams.get('utm_medium'),'email');
  assert.equal(link.searchParams.get('offer'),'one');
  assert.equal(link.hash,'#intro');
  assert.throws(()=>emailCampaignLink('javascript:alert(1)','Campaign'));
});
