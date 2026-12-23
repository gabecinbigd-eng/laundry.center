import {randomUUID} from 'node:crypto';
import {escape as e} from './views.mjs';
import {actions,team,choices} from './agent-workflow.mjs';
import {stages,assignedTo,coreBlockers,relatedBugs,statusOf,isBug} from './ticket-flow.mjs';

const base='/admin/agents';
const hidden=(key,value)=>`<input type="hidden" name="${key}" value="${e(value)}">`;
const labels={
  suggest:'New ticket',bug:'Report a bug',clarify:'Add information',discover:'Complete intake',
  research:'Record research',prioritize:'Approve business justification',refine:'Review dependencies',
  screen:'Clear prompt for analysis',sendback:'Return unsafe prompt to Product',
  mastercheck:'Clear tested MASTER for promotion',monitor:'Record read-only production security check',
  ready:'Confirm definition of ready',claim:'Start development',submit:'Request product acceptance',
  accept:'Accept for QA',return:'Return for fixes',test:'Begin testing',reject:'Reject and file core bug',
  pass:'Record QA pass',preflight:'Check release readiness',merge:'Record STAGING to MASTER merge',
  release:'Record production promotion',verify:'Begin production verification',done:'Confirm smoke and sanity tests',
  fail:'Block and file production bug',block:'Block work',resume:'Resolve blocker',plan:'Plan milestone',
  cancel:'Cancel ticket',changed:'Invalidate changed submission',revise:'Revisit justification',configure:'Workflow settings'
};
const fieldNames={
  risk:'Security risks reviewed',safeguards:'Required safeguards for analysis and development',
  outcome:'MASTER security results and evidence',observations:'Production security observations and evidence',
  title:'Title',need:'Prompt',parentId:'Related ticket (LC number)',sourceRelease:'Release ID',reproduction:'Steps to reproduce',
  priority:'Priority (1 is highest)',evidence:'Business justification',criteria:'Acceptance criteria',roi:'ROI estimate and assumptions',
  ttr:'Time to return (TTR)',window:'Measurement window',sha:'Reviewed Git SHA',pr:'Pull request URL',
  prompt:'Development prompt',scenarios:'Test scenarios',masterSha:'MASTER commit SHA',releaseId:'Production release ID',
  checksPassed:'All required checks passed? Type yes',stagingEvidence:'STAGING tests',mergeEvidence:'Merge evidence',
  artifact:'Artifact digest',smoke:'Passed production smoke tests and evidence',sanity:'Passed production sanity tests and evidence',
  responsible:'Who can unblock it?',security:'Access, data and security rules',reason:'Reason',defect:'Defect summary',
  dependency:'What needs to change?',source:'Source or owner confirmation'
};
const fieldLabel=k=>fieldNames[k]||k[0].toUpperCase()+k.slice(1);
function field(key,optional=false,value=''){
  if(key==='impact') return '<label>Impact<select name="impact" required><option value="">Choose impact</option><option value="core">Core — prevents completion</option><option value="non-core">Non-core — can follow up</option></select></label>';
  const short=['title','priority','parentId','sourceRelease','ttr','sha','releaseId','masterSha','due','branch','pr'].includes(key);
  const options=`name="${key}" maxlength="3000" ${optional?'':'required'}`;
  return `<label>${e(fieldLabel(key))}${optional?' (optional)':''}
    ${short?`<input ${options} value="${e(value)}">`:`<textarea ${options} rows="${key==='need'?4:2}">${e(value)}</textarea>`}</label>`;
}
export const signedActions=['screen','mastercheck','monitor'];
export function signatureForm(user,claim){
  const {action,ticket,version,fields}=claim;
  return `<section class="lc-board"><h1>Bruce · LC-${ticket}</h1>
    <p>Review the evidence for ${e(labels[action])}. Copy the entire request and open Bruce Approvals in your Mac’s Applications folder. Verify the ticket and fields before signing.</p>
    <label>Review request<textarea readonly rows="9">${e(JSON.stringify(claim))}</textarea></label>
    <form method="post" action="${base}">
    ${Object.entries({csrf:user.csrf,request:randomUUID(),action,ticket,version,...fields}).map(([k,v])=>hidden(k,v)).join('')}
    <label>Paste the signed receipt within four minutes<textarea name="receipt" required rows="5" autocomplete="off"></textarea></label>
    <button type="submit">Verify and record</button></form><a href="?id=${ticket}">Cancel</a></section>`;
}
export function ticketForm(user,action,t,config){
  const create=['suggest','bug'].includes(action);
  const signing=user.bruceSigner && signedActions.includes(action);
  const label=(signing?'Bruce · ':'')+labels[action];
  let content;
  if(action==='configure'){
    content=`<label>Launch date<input type="date" name="launch" value="${e(config.launch)}"></label>
      <label>Workflow<select name="paused"><option value="1">Paused</option><option value="0" ${config.paused?'':'selected'}>Open</option></select></label>`;
  }else if(create){
    content=field('need')+field('title',true)+(action==='bug'?field('impact')+field('reproduction',true)+
      (t?hidden('parentId',t.id)+'<p>Linked to LC-'+t.id+'</p>':field('parentId',true))+field('sourceRelease',true,t?.releaseId):'');
  }else{
    content=actions[action][3].split(' ').map(key=>field(key,false,key==='artifact'?t.reviewedArtifact:t?.[key])).join('');
    if(action==='prioritize') content+=['roi','ttr','metric','baseline','target','window'].map(k=>field(k,true)).join('');
  }
  const ids=create?'':action==='configure'?hidden('version',config.id):hidden('ticket',t.id)+hidden('version',t.version);
  return `<details class="lc-action"><summary>${e(label)}</summary><form method="post" action="${base}">
    ${hidden('csrf',user.csrf)}${hidden('request',randomUUID())}${hidden('action',action)}${ids}${content}
    <button type="submit">${create?(action==='bug'?'Create bug':'Create ticket'):signing?'Prepare for signature':'Save'}</button></form></details>`;
}

function link(t){
  return `<a class="lc-row" href="${base}?id=${t.id}">
    <span class="lc-number">LC-${t.id}<small>${isBug(t)?'Bug · '+e(t.impact):'Ticket'}</small></span>
    <span><strong>${e(t.title)}</strong><small>${e(assignedTo(t))}${t.parentId?' · LC-'+t.parentId:''}
    ${t.sourceRelease?' · '+e(t.sourceRelease):''}${t.milestone?' · '+e(t.milestone):''}${t.due?' · '+e(t.due):''}</small></span>
    <span class="lc-state ${t.state==='Blocked'?'lc-alert':''}">${e(statusOf(t))}</span></a>`;
}
export function ticketList(rows,query){
  const q=String(query.q||'').trim().toLowerCase();
  const filter=String(query.filter||'open');
  const options={open:'Open work',all:'All tickets',bug:'Bugs',ticket:'Regular tickets',Blocked:'Blocked',Done:'Done'};
  const filtered=rows.filter(t=>{
    const state=statusOf(t);
    const match=filter==='all'||(filter==='open'&&!['Done','Canceled'].includes(state))||t.kind===filter||state===filter;
    return match && ['LC-'+t.id,t.title,t.need,t.prompt,t.milestone,t.sourceRelease,t.releaseId,state,assignedTo(t)]
      .join(' ').toLowerCase().includes(q);
  });
  const page=Math.min(Math.max(1,Math.ceil(filtered.length/25)),Math.max(1,parseInt(query.page,10)||1));
  const nav=n=>`<a href="?${e(new URLSearchParams({page:n,q,filter}).toString())}">Page ${n}</a>`;
  return `<form class="lc-filters"><label>Search tickets<input type="search" name="q" placeholder="Prompt, LC number or release" value="${e(q)}"></label>
    <label>Show<select name="filter">${Object.entries(options).map(([id,name])=>`<option value="${id}" ${filter===id?'selected':''}>${name}</option>`).join('')}</select></label>
    <button>Filter</button></form>
    ${filtered.slice((page-1)*25,page*25).map(link).join('')||'<p>No tickets match this view.</p>'}
    ${page>1?nav(page-1):''} ${filtered.length>page*25?nav(page+1):''}`;
}

export function ticketDetail(t,rows,history,role,user,config){
  const bugs=relatedBugs(rows,t);
  const blockers=coreBlockers(rows,t);
  const status=statusOf(t);
  const data=history.map(ev=>({...ev,fields:JSON.parse(ev.payload)}));
  const handoff={ticket:'LC-'+t.id,version:t.version,state:t.state,status,candidate:t.sha,
    events:data.map(({version,role,action,fields})=>({version,role,action,fields}))};
  const options=choices(role,t.state).filter(a=>a!=='queue' && !(a==='cancel'&&t.impact==='core') && (a!=='changed'||t.author===String(user.id)));
  if(user.bruceSigner) options.push(...choices('sec',t.state).filter(a=>signedActions.includes(a)));
  const source=t.sourceRelease||t.releaseId;
  return `<p class="eyebrow">LC-${t.id} · ${isBug(t)?'Bug · '+e(t.impact):'Ticket'} · v${t.version}</p>
    <h2>${e(t.title)}</h2><p><strong>${e(status)}</strong> · ${e(assignedTo(t))}
    ${t.parentId?` · <a href="?id=${t.parentId}">Parent LC-${t.parentId}</a>`:''}${source?' · Release '+e(source):''}</p>
    <ol class="lc-progress">${stages.map((s,i)=>`<li ${s===status?'aria-current="step"':''}>${i+1}. ${s}</li>`).join('')}</ol>
    ${status==='Blocked'?`<p class="lc-alert">Blocked · ${e(t.reason)} · ${e(t.dependency)} · ${e(t.responsible)}</p>`:''}
    ${blockers.length?`<p class="lc-alert">Core bugs prevent completion · ${blockers.map(b=>'LC-'+b.id).join(', ')}</p>`:''}
    <h3>Prompt</h3><p class="lc-text">${e(t.need)}</p>
    ${t.prompt?`<h3>Development prompt</h3><p class="lc-text">${e(t.prompt)}</p>`:''}
    <h3>Business justification</h3><p class="lc-text">${e(t.evidence||'Awaiting product review')}</p>
    ${t.criteria?`<p class="lc-text">Acceptance criteria · ${e(t.criteria)}</p>`:''}
    <p>ROI · ${e(t.roi||'Not estimated')} &nbsp; Time to return · ${e(t.ttr||'Not estimated')}</p>
    <h3>Security review · Bruce</h3>
    <p class="lc-text">Prompt · ${t.screenedBy?e(t.risk)+'<br>Safeguards · '+e(t.safeguards):'No clearance recorded'}</p>
    <p class="lc-text">MASTER · ${t.masterReviewer?e(t.outcome)+'<br>'+e(t.masterSha)+' · '+e(t.reviewedArtifact):'No clearance recorded'}</p>
    ${t.observations?'<p class="lc-text">Production · '+e(t.observations)+'</p>':''}
    ${bugs.length?'<h3>Linked bugs</h3>'+bugs.map(link).join(''):''}
    ${config.paused?'':ticketForm(user,'bug',t,config)+options.map(a=>ticketForm(user,a,t,config)).join('')}
    <details><summary>Codex handoff</summary><label>Review and redact before sharing<textarea readonly rows="10">${e(JSON.stringify(handoff,null,2))}</textarea></label></details>
    <h3>History</h3>${data.map(ev=>`<details><summary>v${ev.version} · ${e(labels[ev.action]||ev.action)} · ${e(team[ev.role]?.name||'Owner')} · ${e(ev.recorded)} UTC</summary>
      <p>Account ${e(ev.principal)}</p><dl>${Object.entries(ev.fields).map(([k,v])=>`<dt>${e(fieldLabel(k))}</dt><dd class="lc-text">${e(v)}</dd>`).join('')}</dl></details>`).join('')}`;
}
