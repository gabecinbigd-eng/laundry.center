import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { actions, choices, openWorkflow, team, WorkflowError } from './agent-workflow.mjs';
import { escape as e } from './views.mjs';

const root='/admin/agents';
export function identify(user, env) {
  if(!user?.is_admin || user.account_status!=='active' || !user.id) return;
  const matches=['owner',...Object.keys(team)].filter(role=>env['LC_AGENT_'+role.toUpperCase()+'_ID']===String(user.id));
  if(matches.length===1) return {principal:String(user.id),role:matches[0]};
}

export function countdown(launch, today) {
  if(!launch) return 'Not set';
  const days=(Date.parse(launch)-Date.parse(today))/86400000;
  if(days<0) return launch+' · target passed';
  let weekdays=0;
  for(let i=0;i<days;i++) if((new Date(Date.parse(today)+86400000*i).getUTCDay()+6)%7<5) weekdays++;
  return launch+' · '+days+' calendar days / '+weekdays+' weekdays';
}

function report(store,day) {
  const rows=store.list();
  const work=rows.map(t=>'LC-'+t.id+' '+t.title+' · '+t.state+' · '+(t.milestone||'Unplanned')+' · '+(t.due||'No date'));
  const events=rows.flatMap(t=>store.history(t.id).filter(ev=>localDay(new Date(ev.recorded.replace(' ','T')+'Z'))===day)
    .map(ev=>({...ev,id:t.id})));
  return [
    '# Laundry.center · '+day+' · No release',
    '## Executive summary','Manual workflow · private staging unavailable · Launch '+countdown(store.settings().launch,day),
    '## Shipped changes','No release recorded. All ticket work remains unshipped.',
    '## Roadmap',...work,
    '## Agent activity',...Object.entries(team).map(([role,p])=>p.name+' · '+p.role+' · '+
      (events.filter(ev=>ev.role===role).map(ev=>'LC-'+ev.id+' '+ev.action).join(', ')||'No recorded actions')),
    '## Blockers','Protected CI and deployment adapter unavailable.',
    ...rows.filter(t=>t.state==='Blocked').map(t=>'LC-'+t.id+' '+store.history(t.id)[0].payload),
    '## Metrics',...rows.filter(t=>t.metric).map(t=>'LC-'+t.id+' '+t.metric+' · baseline '+t.baseline+' · target '+t.target+' · '+t.window+' · actual unmeasured'),
    '## Financial impact','Forecast and realized revenue unknown.',
    '## Quality and reliability',...rows.filter(t=>t.sha).map(t=>'LC-'+t.id+' '+t.sha+' · product '+(t.product?'accepted':'pending')+' · QA '+(t.qa?'passed':'pending')),
    '## Next working day',...rows.filter(t=>!['Canceled','Closed'].includes(t.state)).sort((a,b)=>(a.priority??Infinity)-(b.priority??Infinity)).map(t=>'LC-'+t.id+' · '+t.state)
  ].join('\n\n');
}
const localDay = date => new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago'}).format(date);
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
function form(user,action,ticket,config) {
  const input=action==='configure'
    ? `<label>Launch date<input type="date" name="launch" value="${e(config.launch)}"></label>
      <label>Manual workflow<select name="paused"><option value="1">Paused</option><option value="0" ${config.paused?'':'selected'}>Open</option></select></label>`
    : actions[action][3].split(' ').map(key=>`<label>${e(key==='checksPassed'?'All required checks passed? Type yes':key)}
      <textarea required maxlength="3000" name="${key}"></textarea></label>`).join('');
  return `<details><summary>${e(action)} → ${e(actions[action]?.[2]||'Update')}</summary>
    <form method="post" action="${root}">${hidden('csrf',user.csrf)}${hidden('request',randomUUID())}${hidden('action',action)}
    ${ticket?hidden('ticket',ticket.id)+hidden('version',ticket.version):action==='configure'?hidden('version',config.id):''}
    ${input}<button type="submit">Save ${e(action)}</button></form></details>`;
}

export function registerAgentAdmin(app,privatePage,protectedWrite,env=process.env) {
  if(!env.LC_AGENT_DATABASE || !isAbsolute(env.LC_AGENT_DATABASE)) return;
  let store;
  app.use((req,res,next)=>{
    req.agent=identify(req.user,env);
    if(req.agent) req.user.agentRole=req.agent.role;
    next();
  });
  app.use(root,privatePage,(req,res,next)=>{
    if(!req.agent) return res.sendStatus(403);
    store??=openWorkflow(env.LC_AGENT_DATABASE);
    next();
  });
  app.post(root,protectedWrite,(req,res,next)=>{
    try {
      const ticket=store.apply(req.agent,req.body);
      res.redirect(303,root+(req.body.action==='configure'?'':'?id='+ticket.id));
    } catch(err) {
      if(err instanceof WorkflowError) return res.status(409).type('text').send(err.message);
      next(err);
    }
  });
  app.get(root+'/report',(req,res)=>{
    const day=localDay(new Date());
    res.attachment('laundry-center-'+day+'.md').type('text/plain').send(report(store,day));
  });
  app.get(root,(req,res)=>{
    const config=store.settings(), role=req.agent.role;
    const rows=store.list().sort((a,b)=>(a.priority??Infinity)-(b.priority??Infinity));
    const selected=rows.find(t=>String(t.id)===req.query.id);
    if(req.query.id&&!selected) return res.sendStatus(404);
    const search=String(req.query.q||'').toLowerCase();
    const matches=rows.filter(t=>[t.title,t.state,t.milestone,'LC-'+t.id].join(' ').toLowerCase().includes(search));
    const page=Math.max(1,parseInt(req.query.page,10)||1);
    const nav=n=>`<a href="?page=${n}&amp;q=${encodeURIComponent(search)}">Page ${n}</a>`;
    const history=selected?store.history(selected.id):[];
    const handoff=selected && JSON.stringify({ticket:'LC-'+selected.id,version:selected.version,state:selected.state,
      candidate:selected.sha,events:history.map(ev=>({version:ev.version,action:ev.action,role:ev.role,fields:JSON.parse(ev.payload)}))},null,2);
    const options=config.paused?[]:choices(role,selected?.state).filter(a=>a!=='queue');
    res.page('Agent operations',`<h1>Agent operations</h1>
      <p>${e(team[role]?.name||'Owner')} · ${config.paused?'Paused':'Manual handoffs'} · Automation, email and deployment disabled</p>
      <p>Launch · ${e(countdown(config.launch,localDay(new Date())))}</p>
      <p><a href="${root}">All tickets (${rows.length})</a> · <a href="${root}/report">Download today’s report</a></p>
      ${role==='owner'?form(req.user,'configure',null,config):''}
      <details><summary>AI team · mailbox identities unverified</summary><ul>${Object.values(team).map(p=>`<li>${e(p.name)} · ${e(p.role)} · ${e(p.email)}</li>`).join('')}</ul></details>
      ${selected?`<h2>LC-${selected.id} · ${e(selected.title)}</h2><p>${e(selected.state)} · version ${selected.version}</p>
        <details><summary>Codex handoff</summary><label>Review and redact before sharing
        <textarea readonly rows="12">${e(handoff)}</textarea></label></details>`:
      `<h2>Roadmap and backlog</h2><form><label>Search tickets<input name="q" value="${e(search)}"></label><button>Search</button></form>
      <ul>${matches.slice((page-1)*25,page*25).map(t=>`<li><a href="?id=${t.id}">LC-${t.id} · ${e(t.title)}</a> · ${e(t.state)} · ${e(t.milestone||'Unplanned')} · ${e(t.due)} · Priority ${e(t.priority||'unset')}</li>`).join('')}</ul>
      ${page>1?nav(page-1):''} ${matches.length>page*25?nav(page+1):''}`}
      ${options.map(action=>form(req.user,action,selected,config)).join('')}
      ${selected?`<h2>History</h2>`+history.map(ev=>`<article><h3>v${ev.version} · ${e(team[ev.role]?.name||'Owner')} · ${e(ev.action)}</h3>
        <p>${e(ev.recorded)} UTC · Account ${e(ev.principal)}</p><dl>${Object.entries(JSON.parse(ev.payload)).map(([key,value])=>`<dt>${e(key)}</dt><dd>${e(value)}</dd>`).join('')}</dl></article>`).join(''):''}`);
  });
}
