import { defaultTopic, evaluateSend, loadSendPolicy, topicPattern } from './send-policy.mjs';
import { templateTopic } from './marketing.mjs';
import { saveTracking } from './tracking.mjs';
import { token } from './store.mjs';
import { audience, contactPreview, dbTime, transact, upsertContact } from './audiences.mjs';
import { addTask, campaignRecipients, cancelCampaign, dealStages, dryRun, emitEvent, localSchedule, queueTest,
  renderMessage, scheduleCampaign, submitInquiry, triggerTypes, validateSteps } from './marketing.mjs';

const kinds=['service','consultation','acquisition'];
const labelKind={service:'Service inquiry',consultation:'Consultation request',acquisition:'Acquisition interest'};
const segments=['region','service','stage','before','consent','tag','list'];
const headings={audiences:'Contacts and audiences',forms:'Website forms and landing pages',campaigns:'Email campaigns',
  automations:'Event automations',deals:'Deal board and follow-up tasks'};

export function marketingUi(db,{e,text,input,select,formStart,list,reply,redirect,notFound,projectNav}) {
  const find=(table,project,id)=>db.prepare(`SELECT * FROM ${table} WHERE project=? AND id=?`).get(project,id);
  const rows=(table,project)=>db.prepare(`SELECT * FROM ${table} WHERE project=? ORDER BY id DESC LIMIT 100`).all(project);
  const area=(label,name,value='')=>`<label>${label}<textarea name="${name}">${e(value)}</textarea></label>`;
  const button=label=>`<button>${label}</button></form>`;
  const dateFields='<label>Local date and time<input type="datetime-local" name="at" required></label>'+
    '<label>IANA timezone<input name="zone" value="America/Chicago" required></label>';
  const picker=(label,name,options,title='name',current=null)=>`<label>${label}<select name="${name}" required>
    <option value="">Choose</option>${options.map(option=>`<option value="${option.id}"${current===option.id?' selected':''}>${e(option[title])}</option>`).join('')}</select></label>`;
  const required=(form,key,max)=>{const v=text(form,key,max); if (!v) throw Error('Enter '+key+'.'); return v;};
  const regionFields=segments.map(key=>input(key,key,false)).join('');
  const messageFields='<p>Template classification: Marketing</p>'+input('Subscription topic slug (defaults to general)','topic',false)+input('Template name','name')+input('Subject','subject')+area('Plain-text email','body');
  const nav=project=>projectNav(project);

  function leadMarkup(form,route,source,isPreview=false) {
    return `<section class="lead-panel"><p><strong>${e(labelKind[form.kind])}</strong></p><p>${e(form.intro)}</p>
      ${isPreview?'<p>Draft preview. Submit is unavailable.</p>':''}
      ${formStart(route)}${input('Name','name')}<label>Business email<input type="email" name="email" required maxlength="254"></label>
      ${input('Business phone','phone',false)}${area('How can we help?','message')}
      <div hidden><label>Website<input name="website" tabindex="-1"></label></div>
      <input type="hidden" name="source" value="${e(source)}">
      <label><input type="checkbox" name="consent" value="yes"> I want to receive marketing emails about ${e(db.prepare('SELECT topic FROM form_subscription_topics WHERE project=? AND form=?').get(form.project,form.id)?.topic||defaultTopic)} and can unsubscribe at any time.</label>
      <button${isPreview?' disabled':''}>Submit inquiry</button></form></section>`;
  }
  function publicForm(res,url,project,slug,embedded,f){
    const form=db.prepare('SELECT * FROM lead_forms WHERE project=? AND slug=? AND published=1').get(project,slug);
    if (!form||embedded&&!form.embed_origin) return notFound(res);
    if (embedded) res.setHeader('Content-Security-Policy',`default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors ${form.embed_origin}; form-action 'self'`);
    if (!f) {
      const parts=['utm_source','utm_medium','utm_campaign'].map(key=>(url.searchParams.get(key)||'').trim().slice(0,80)).filter(Boolean);
      return reply(res,200,form.title,leadMarkup(form,url.pathname,parts.join(' / ')|| (embedded?'embed':'hosted')));
    }
    if (text(f,'website')) return reply(res,202,'Inquiry received','<p>Thank you.</p>');
    try {
      submitInquiry(db,project,form.id,{name:text(f,'name'),email:text(f,'email',254).toLowerCase(),phone:text(f,'phone',80),
        message:text(f,'message',4000),source:text(f,'source')||'website',consent:f.get('consent')==='yes'});
      return reply(res,202,'Inquiry received','<p>Thank you. A member of the team will follow up.</p>');
    } catch(error) {
      if (error.code) throw error;
      return reply(res,422,'Check your inquiry','<p>'+e(error.message)+'</p>'+leadMarkup(form,url.pathname,text(f,'source')));
    }
  }

  function render(res,url,project,section,session) {
    const path='/p/'+project+'/'+section;
    const start=action=>formStart(path,session.csrf)+`<input type="hidden" name="action" value="${action}">`;
    let body='';
    if (section==='audiences') {
      const preview=db.prepare('SELECT * FROM contact_imports WHERE project=? AND actor=? AND id=? AND expires>?')
        .get(project,session.email,url.searchParams.get('import')||'',Date.now());
      body='<h2>Import contacts</h2>'+start('preview')+area('Paste CSV with headers','csv')+
        input('Name column header','name')+input('Email column header','email')+input('Optional phone column header','phone',false)+button('Preview import');
      if (preview) {
        const items=JSON.parse(preview.data);
        body+='<h3>Import preview</h3>'+list(items.map(row=>`Row ${row.line} · ${e(row.email)} · ${e(row.error||(row.existing?'Matches contact #'+row.existing:'New contact'))}`))+
          start('import')+`<input type="hidden" name="id" value="${e(preview.id)}">`+select('Existing contacts','resolution',['keep','update'])+button('Import valid rows');
      }
      body+='<h2>Contact tags, lists and custom fields</h2>'+start('property')+input('Contact ID','owner')+
        select('Type','kind',['tag','list','field'])+input('Name','name')+input('Field value','value',false)+
        select('Action','operation',['set','remove'])+button('Save contact property')+
        '<h2>Saved segments</h2>'+list(rows('audience_segments',project).map(row=>`${e(row.name)} · ${audience(db,project,JSON.parse(row.rules)).length} matches`))+
        start('segment')+input('Segment name','name')+regionFields+button('Save segment');
    }
    if (section==='forms') {
      const current=find('lead_forms',project,url.searchParams.get('id')||'');
      body='<h2>Templates</h2>'+start('form')+select('Template','kind',kinds)+input('URL slug','slug')+
        input('Title','title')+area('Intro','intro')+input('Center ID','center')+input('Optional allowed embed origin','embed',false)+input('Subscription topic slug (defaults to general)','topic',false)+button('Save draft')+
        '<h2>Pages</h2>'+list(rows('lead_forms',project).map(row=>{
          const hosted='/lead/'+project+'/'+row.slug;
          return `${e(row.title)} · ${row.published?'Published':'Draft'} · <a href="${path}?id=${row.id}">Preview</a>
            ${row.published?` · <a href="${hosted}">Hosted page</a>`:''}
            ${row.published&&row.embed_origin?`<p>Embed URL <code>${hosted}/embed</code> · ${e(row.embed_origin)}</p>`:''}
            ${start('publish')}<input type="hidden" name="id" value="${row.id}"><input type="hidden" name="published" value="${row.published?0:1}">${button(row.published?'Unpublish':'Publish')}`;
        }));
      if (current) body+='<h2>'+e(current.title)+'</h2>'+leadMarkup(current,path,'preview',true)+
        (current.published?'':start('form')+`<input type="hidden" name="id" value="${current.id}">
          <input type="hidden" name="slug" value="${e(current.slug)}"><label>Template<select name="kind">
          ${kinds.map(kind=>`<option${kind===current.kind?' selected':''}>${kind}</option>`).join('')}</select></label>
          <label>Title<input name="title" value="${e(current.title)}" required></label>`+area('Intro','intro',current.intro)+
          `<label>Center ID<input name="center" value="${current.center}" required></label>
          <label>Allowed embed origin<input name="embed" value="${e(current.embed_origin)}"></label>
          <label>Subscription topic slug<input name="topic" value="${e(db.prepare('SELECT topic FROM form_subscription_topics WHERE project=? AND form=?').get(project,current.id)?.topic||defaultTopic)}"></label>`+button('Update draft'));
      body+='<h2>Recent inquiries</h2>'+list(rows('inquiries',project).map(row=>
        `<a href="/p/${project}/centers/${row.center}">Center ${row.center}</a> · ${e(row.source)} · ${row.consent?'Opted in':'No opt-in'} · ${e(row.message)}`));
    }
    if (section==='campaigns') {
      body=`<p><a href="/p/${project}/emailprompt">Build an email writing prompt</a> · <a href="/profile">Build an email campaign link</a></p>`+'<h2>Templates</h2><p>Personalize with {{name}} and {{center}}.</p>'+start('template')+messageFields+button('Save template')+
        '<h2>Broadcasts</h2>'+start('campaign')+input('Campaign name','name')+
        picker('Audience','segment',rows('audience_segments',project))+picker('Template','template',rows('message_templates',project))+button('Create draft');
      const limits=loadSendPolicy();
      const sender=db.prepare('SELECT sender FROM projects WHERE slug=?').get(project).sender;
      body+='<p>'+(!limits?'Launch limits are awaiting configuration. ':'' )+
        (limits?.pool?'Outbound IP or pool limit configured.':'Outbound IP enforcement unavailable for this transport.')+'</p>';
      body+=list(rows('campaigns',project).map(row=>{
        const {contacts}=campaignRecipients(db,project,row.id);
        const metadata={project,sender,classification:'marketing',topic:templateTopic(db,project,row.template)};
        const countsByPolicy=new Map();
        const candidates=row.state==='draft'
          ?audience(db,project,JSON.parse(find('audience_segments',project,row.segment).rules),metadata.topic)
            .filter((owner,index,all)=>owner.email&&all.findIndex(other=>other.email?.trim().toLowerCase()===owner.email.trim().toLowerCase())===index)
            .map(owner=>({recipient:owner.email,due_at:new Date().toISOString(),...metadata}))
          :db.prepare(`SELECT m.recipient,m.due_at,m.state,p.topic,p.classification FROM marketing_mail m
            JOIN mail_delivery_policy p ON p.id=m.id WHERE m.project=? AND m.campaign=? AND m.mode='live'`).all(project,row.id)
            .map(mail=>({...metadata,...mail}));
        for (const entry of candidates) {
          const decision=!entry.state||entry.state==='queued'?evaluateSend(db,entry,limits):{state:entry.state,reason:entry.state};
          const label=decision.state+' — '+decision.reason;
          countsByPolicy.set(label,(countsByPolicy.get(label)||0)+1);
        }
        const policySummary=[...countsByPolicy].map(([label,total])=>e(label)+' '+total).join(' · ');
        const message=renderMessage(find('message_templates',project,row.template),{},null);
        const events=db.prepare(`SELECT ev.kind,count(DISTINCT ev.mail) AS total FROM mail_events ev JOIN marketing_mail m ON m.project=ev.project AND m.id=ev.mail
          WHERE m.project=? AND m.campaign=? AND m.mode='live' GROUP BY ev.kind`).all(project,row.id);
        const statuses=db.prepare("SELECT state,count(*) AS total FROM marketing_mail WHERE project=? AND campaign=? AND mode='live' GROUP BY state").all(project,row.id);
        const counts=items=>items.map(item=>`${e(item.kind||item.state)} ${item.total}`).join(' · ');
        const tracking=db.prepare('SELECT * FROM campaign_tracking WHERE project=? AND campaign=?').get(project,row.id);
        const hidden=`<input type="hidden" name="id" value="${row.id}">`;
        return `<h3>${e(row.name)} · ${e(row.state)}</h3><p>${contacts.length} currently eligible · ${e(row.due_at||'')}</p>
          <p><a href="/p/${project}/emailprompt?template=${row.template}">Build a prompt from this email</a></p><details><summary>Preview with fallback values</summary><p>${e(message.subject)}</p><pre>${e(message.body)}</pre></details>
          <p>Send policy ${policySummary||'no recipients'}</p><p>Current queue ${counts(statuses)||'empty'}</p><p>Recorded events ${counts(events)||'none'}</p>`+
          '<p><a href="/p/'+project+'/tracking/'+row.id+'">Email activity report</a></p>'+
          start('tracking')+hidden+'<label><input type="checkbox" name="enabled" value="yes" '+(tracking?.enabled?'checked':'')+'> Track campaign email activity</label>'+
          '<label>Public share copy (optional)<textarea name="share_body" maxlength="8000">'+e(tracking?.share_body||'')+'</textarea></label>'+
          '<p>Use public text without private information or links. Leave blank to omit the share link.</p>'+button('Save tracking preferences')+
          start('test')+hidden+`<input type="hidden" name="key" value="${token()}">`+button('Queue test to my account')+
          (row.state==='draft'?start('schedule')+hidden+dateFields+button('Schedule broadcast'):'')+
          (['draft','scheduled'].includes(row.state)?start('cancel')+hidden+button('Cancel'):'');
      }));
    }
    if (section==='automations') {
      body='<p>Each saved revision starts paused. Number branch targets from 1. A target after the last step ends the run.</p>'+
        start('automation')+input('Automation name','name')+select('Trigger','event',triggerTypes)+input('Match value; blank means any','match',false)+
        area('Steps as JSON','steps','[{"type":"wait","hours":24},{"type":"task","title":"Follow up","hours":24}]')+button('Save new version')+
        '<p>Supported steps: wait (hours), email (template ID), task (title and hours), if (field, value, yes step, no step). Form matches use the page slug; deals use pitch:stage or acquisition:stage.</p>'+
        '<p>Email template IDs: '+rows('message_templates',project).map(row=>row.id+' '+e(row.name)).join(' · ')+'</p>'+
        list(rows('automation_definitions',project).map(row=>{
          const hidden=`<input type="hidden" name="id" value="${row.id}">`;
          return `${e(row.name)} v${row.version} · ${e(row.trigger)} · ${row.active?'Active':'Paused'}`+
            start('toggle')+hidden+button(row.active?'Pause':'Activate')+
            start('dryrun')+hidden+input('Contact ID','owner')+button('Simulate timeline');
        }))+'<h2>Enrollment history</h2>'+list(rows('automation_enrollments',project).map(row=>
          `Automation ${row.definition} · Contact ${row.owner} · ${e(row.state)} · ${e(row.due_at)}
            <details><summary>Execution trace</summary>${list(JSON.parse(row.trace).map(step=>e(step.at+' · '+step.note)))}</details>`));
    }
    if (section==='deals') {
      const kind=url.searchParams.get('kind')==='acquisition'?'acquisition':'pitch';
      const all=db.prepare(`SELECT d.*,c.name,a.assignee,exists(SELECT 1 FROM followup_tasks t WHERE t.project=d.project AND t.center=d.center
        AND t.kind=d.kind AND t.done=0) AS next FROM opportunities d JOIN centers c ON c.project=d.project AND c.id=d.center
        LEFT JOIN deal_assignments a ON a.project=d.project AND a.center=d.center AND a.kind=d.kind
        WHERE d.project=? AND d.kind=? ORDER BY d.id DESC LIMIT 500`).all(project,kind);
      const members=db.prepare('SELECT email FROM memberships WHERE project=? ORDER BY email').all(project).map(row=>row.email);
      body=`<p><a href="${path}?kind=pitch">Service pitch</a> · <a href="${path}?kind=acquisition">Acquisition</a></p><div class="deal-board">`+
        dealStages.map(stage=>`<section><h2>${e(stage.replaceAll('_',' '))}</h2>`+
          list(all.filter(row=>row.stage===stage).map(row=>{
            const hidden=`<input type="hidden" name="center" value="${row.center}"><input type="hidden" name="kind" value="${kind}">`;
            return `<a href="/p/${project}/centers/${row.center}">${e(row.name)}</a><p>${e(row.assignee||'Unassigned')}</p>`+
              start('assign')+hidden+select('Assignee','assignee',members)+select('Stage','stage',[row.stage,...dealStages.filter(item=>item!==row.stage)])+button('Save deal')+
              start('task')+hidden+input('Next action','title')+select('Assignee','assignee',members)+dateFields+button('Add task')+
              '<details><summary>Stage history</summary>'+list(db.prepare('SELECT * FROM deal_stage_history WHERE project=? AND center=? AND kind=? ORDER BY id DESC LIMIT 20')
                .all(project,row.center,kind).map(change=>e(change.changed_at+' · '+change.stage+' · '+change.actor)))+'</details>';
          }))+'</section>').join('')+'</div>'+
        '<h2>Deals with no next action</h2>'+list(all.filter(row=>!row.next).map(row=>`<a href="/p/${project}/centers/${row.center}">${e(row.name)}</a>`))+
        '<h2>Open follow-ups</h2>'+list(db.prepare('SELECT * FROM followup_tasks WHERE project=? AND done=0 ORDER BY due_at LIMIT 200').all(project).map(row=>
          `${e(row.title)} · ${row.due_at<dbTime(Date.now())?'Overdue · ':''}${e(row.due_at)} · ${e(row.assignee||'Unassigned')}`+
          start('done')+`<input type="hidden" name="id" value="${row.id}">`+button('Complete')));
    }
    return reply(res,200,headings[section],nav(project)+body);
  }

  function change(res,project,section,session,f) {
    const path='/p/'+project+'/'+section;
    const id=text(f,'id');
    const action=text(f,'action');
    try {
      if (section==='audiences'&&action==='preview') {
        const preview=contactPreview(db,project,text(f,'csv',30000),Object.fromEntries(['name','email','phone'].map(k=>[k,text(f,k)])));
        const key=token();
        db.prepare('DELETE FROM contact_imports WHERE expires<=?').run(Date.now());
        db.prepare('INSERT INTO contact_imports VALUES(?,?,?,?,?)').run(key,project,session.email,JSON.stringify(preview),Date.now()+1800000);
        return redirect(res,path+'?import='+key);
      }
      if (section==='audiences'&&action==='import') transact(db,()=>{
        const preview=db.prepare('SELECT * FROM contact_imports WHERE project=? AND actor=? AND id=? AND expires>?').get(project,session.email,id,Date.now());
        if (!preview) throw Error('Import preview expired.');
        for (const row of JSON.parse(preview.data)) if (!row.error) upsertContact(db,project,{...row,source:'CSV import'},text(f,'resolution'));
        db.prepare('DELETE FROM contact_imports WHERE id=?').run(id);
      });
      else if (section==='audiences'&&action==='property') transact(db,()=>{
        const owner=find('owners',project,text(f,'owner'));
        const kind=text(f,'kind'), name=required(f,'name');
        if (!owner||!['tag','list','field'].includes(kind)) throw Error('Choose a project contact and property type.');
        const remove=text(f,'operation')==='remove';
        const old=db.prepare('SELECT value FROM contact_properties WHERE project=? AND owner=? AND kind=? AND name=?').get(project,owner.id,kind,name);
        if (remove) db.prepare('DELETE FROM contact_properties WHERE project=? AND owner=? AND kind=? AND name=?').run(project,owner.id,kind,name);
        else db.prepare('INSERT INTO contact_properties VALUES(?,?,?,?,?) ON CONFLICT(project,owner,kind,name) DO UPDATE SET value=excluded.value')
          .run(project,owner.id,kind,name,text(f,'value'));
        if (kind!=='field'&&Boolean(old)!==!remove) {
          const center=db.prepare('SELECT min(center) AS center FROM center_owners WHERE project=? AND owner=?').get(project,owner.id).center;
          emitEvent(db,project,owner.id,center,kind,remove?'removed:'+name:name);
        }
      });
      else if (section==='audiences'&&action==='segment') {
        const rules=Object.fromEntries(segments.map(key=>[key,text(f,key)]));
        if (rules.consent&&!['yes','no'].includes(rules.consent)) throw Error('Consent must be yes, no, or blank.');
        if (rules.before&&!/^\d{4}-\d\d-\d\d$/.test(rules.before)) throw Error('Use YYYY-MM-DD for last contact.');
        db.prepare('INSERT INTO audience_segments(project,name,rules) VALUES(?,?,?) ON CONFLICT(project,name) DO UPDATE SET rules=excluded.rules')
          .run(project,required(f,'name'),JSON.stringify(rules));
      } else if (section==='forms'&&action==='form') {
        const kind=text(f,'kind'), slug=text(f,'slug'), center=find('centers',project,text(f,'center'));
        const embed=text(f,'embed');
        const url=embed?URL.parse(embed):null;
        if (!kinds.includes(kind)||!/^([a-z0-9]+-)*[a-z0-9]+$/.test(slug)||!center||
          (embed&&(!url||url.protocol!=='https:'||url.origin!==embed))) throw Error('Enter a unique slug, project center, and optional HTTPS origin without a path.');
        const topic=text(f,'topic')||defaultTopic;
        if (!topicPattern.test(topic)) throw Error('Use a lowercase topic slug.');
        const setTopic=form=>db.prepare(`INSERT INTO form_subscription_topics VALUES(?,?,?) ON CONFLICT(project,form)
          DO UPDATE SET topic=excluded.topic`).run(project,form,topic);
        const values=[kind,required(f,'title'),text(f,'intro',4000),center.id,embed||null];
        if (id) {
          if (!db.prepare('UPDATE lead_forms SET kind=?,title=?,intro=?,center=?,embed_origin=? WHERE project=? AND id=? AND published=0')
            .run(...values,project,id).changes) throw Error('Unpublish the page before editing its settings.');
          setTopic(id);
          return redirect(res,path+'?id='+id);
        }
        transact(db,()=>setTopic(db.prepare('INSERT INTO lead_forms(kind,title,intro,center,embed_origin,project,slug) VALUES(?,?,?,?,?,?,?)')
          .run(...values,project,slug).lastInsertRowid));
      } else if (section==='forms'&&action==='publish') {
        if (!['0','1'].includes(text(f,'published'))) throw Error('Choose the page state.');
        db.prepare('UPDATE lead_forms SET published=? WHERE id=? AND project=?').run(Number(text(f,'published')),id,project);
      } else if (section==='campaigns'&&action==='template') {
        const topic=text(f,'topic')||defaultTopic;
        if (!topicPattern.test(topic)) throw Error('Use a lowercase topic slug.');
        transact(db,()=>{
          const template=db.prepare('INSERT INTO message_templates(project,name,subject,body) VALUES(?,?,?,?)')
            .run(project,required(f,'name'),required(f,'subject'),required(f,'body',8000)).lastInsertRowid;
          db.prepare("INSERT INTO template_delivery_policy VALUES(?,?,?,'marketing')").run(project,template,topic);
        });
      } else if (section==='campaigns'&&action==='campaign') {
        const segment=find('audience_segments',project,text(f,'segment')),template=find('message_templates',project,text(f,'template'));
        if (!segment||!template) throw Error('Choose a project audience and template.');
        db.prepare('INSERT INTO campaigns(project,name,segment,template) VALUES(?,?,?,?)').run(project,required(f,'name'),segment.id,template.id);
      } else if (section==='campaigns'&&action==='tracking') {
        saveTracking(db,project,id,f.get('enabled')==='yes',text(f,'share_body',8000));
      } else if (section==='campaigns'&&action==='schedule') scheduleCampaign(db,project,id,text(f,'at'),text(f,'zone'));
      else if (section==='campaigns'&&action==='test') {
        if (!/^[a-f\d]{64}$/.test(text(f,'key'))) throw Error('Refresh the campaign page.');
        transact(db,()=>queueTest(db,project,id,session.email,text(f,'key')));
      } else if (section==='campaigns'&&action==='cancel') cancelCampaign(db,project,id);
      else if (section==='automations'&&action==='automation') {
        const event=text(f,'event'),name=required(f,'name');
        if (!triggerTypes.includes(event)) throw Error('Choose a trigger.');
        const steps=validateSteps(db,project,JSON.parse(required(f,'steps',18000)));
        transact(db,()=>{
          const version=db.prepare('SELECT coalesce(max(version),0)+1 AS next FROM automation_definitions WHERE project=? AND name=?').get(project,name).next;
          db.prepare('INSERT INTO automation_definitions(project,name,version,trigger,match_value,steps) VALUES(?,?,?,?,?,?)')
            .run(project,name,version,event,text(f,'match'),JSON.stringify(steps));
        });
      } else if (section==='automations'&&action==='toggle') transact(db,()=>{
        const def=find('automation_definitions',project,id);
        if (!def) throw Error('Automation unavailable.');
        if (!def.active) db.prepare('UPDATE automation_definitions SET active=0 WHERE project=? AND name=?').run(project,def.name);
        db.prepare('UPDATE automation_definitions SET active=? WHERE project=? AND id=?').run(def.active?0:1,project,id);
      });
      else if (section==='automations'&&action==='dryrun') {
        const def=find('automation_definitions',project,id),owner=find('owners',project,text(f,'owner'));
        if (!def||!owner) throw Error('Choose an automation and contact in this project.');
        return reply(res,200,'Simulated automation timeline',nav(project)+list(dryRun(db,project,owner,JSON.parse(def.steps)).map(row=>e(row.at+' · '+row.note))));
      } else if (section==='deals'&&action==='done') {
        db.prepare('UPDATE followup_tasks SET done=1 WHERE project=? AND id=?').run(project,id);
      } else if (section==='deals'&&['assign','task'].includes(action)) transact(db,()=>{
        const center=text(f,'center'),kind=text(f,'kind'),assignee=text(f,'assignee');
        const deal=db.prepare('SELECT * FROM opportunities WHERE project=? AND center=? AND kind=?').get(project,center,kind);
        if (!deal||!db.prepare('SELECT 1 FROM memberships WHERE project=? AND email=?').get(project,assignee)) throw Error('Choose a project deal and assignee.');
        if (action==='task') addTask(db,project,{center,kind,assignee,title:required(f,'title'),due:localSchedule(text(f,'at'),text(f,'zone'))});
        else {
          const stage=text(f,'stage');
          if (!dealStages.includes(stage)) throw Error('Choose a stage.');
          db.prepare('INSERT INTO deal_assignments VALUES(?,?,?,?) ON CONFLICT(project,center,kind) DO UPDATE SET assignee=excluded.assignee')
            .run(project,center,kind,assignee);
          writeDeal(db,project,center,kind,stage,deal.notes,session.email);
        }
      });
      else return notFound(res);
      return redirect(res,path+(section==='deals'&&text(f,'kind')==='acquisition'?'?kind=acquisition':''));
    } catch(error) {
      if (error.code&&!String(error.code).startsWith('ERR_SQLITE')) throw error;
      return reply(res,422,'Check your entry','<p>'+e(error.code?'A record already exists or the selected record is unavailable.':error.message)+'</p>'+nav(project));
    }
  }
  return {publicForm,render,change};
}

export function writeDeal(db,project,center,kind,stage,notes,actor) {
  const previous=db.prepare('SELECT stage FROM opportunities WHERE project=? AND center=? AND kind=?').get(project,center,kind);
  db.prepare(`INSERT INTO opportunities(project,center,kind,stage,notes) VALUES(?,?,?,?,?)
    ON CONFLICT(project,center,kind) DO UPDATE SET stage=excluded.stage,notes=excluded.notes`).run(project,center,kind,stage,notes);
  if (previous?.stage===stage) return;
  db.prepare('INSERT INTO deal_stage_history(project,center,kind,previous,stage,actor) VALUES(?,?,?,?,?,?)')
    .run(project,center,kind,previous?.stage||null,stage,actor);
  const contacts=db.prepare('SELECT owner FROM center_owners WHERE project=? AND center=?').all(project,center);
  for (const item of contacts) emitEvent(db,project,item.owner,center,'deal',kind+':'+stage);
}
