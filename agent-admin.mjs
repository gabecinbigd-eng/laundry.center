import {evidenceReader,ownerReceipt} from './ticket-evidence.mjs';
import {signedActions,signatureForm,ticketDetail,ticketForm,ticketList} from './ticket-views.mjs';
import {statusOf,workOrder} from './ticket-flow.mjs';
import { isAbsolute } from 'node:path';
import { choices, openWorkflow, team, WorkflowError } from './agent-workflow.mjs';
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
  const work=rows.map(t=>'LC-'+t.id+' '+t.title+' · '+statusOf(t)+' · '+(t.milestone||'Unplanned')+' · '+(t.due||'No date'));
  const events=rows.flatMap(t=>store.history(t.id).filter(ev=>localDay(new Date(ev.recorded.replace(' ','T')+'Z'))===day)
    .map(ev=>({...ev,id:t.id})));
  const releases=events.filter(ev=>ev.action==='release').map(ev=>{
    const {releaseId,masterSha}=JSON.parse(ev.payload);
    return 'LC-'+ev.id+' · Production · '+releaseId+' · '+masterSha;
  });
  return [
    '# Laundry.center · '+day+' · '+(releases.length?'Production release':'No release recorded in tickets'),
    '## Executive summary','Launch '+countdown(store.settings().launch,day),
    '## Shipped changes',...(releases.length?releases:['No release event found. Check the deployment log for releases outside this board.']),
    '## Roadmap',...work,
    '## Agent activity',...Object.entries(team).map(([role,p])=>p.name+' · '+p.role+' · '+
      (events.filter(ev=>ev.role===role).map(ev=>'LC-'+ev.id+' '+ev.action).join(', ')||'No recorded actions')),
    '## Blockers',
    ...rows.filter(t=>t.state==='Blocked').map(t=>'LC-'+t.id+' '+[t.reason,t.dependency,t.responsible].filter(Boolean).join(' · ')),
    '## Metrics',...rows.filter(t=>t.metric).map(t=>'LC-'+t.id+' '+t.metric+' · baseline '+t.baseline+' · target '+t.target+' · '+t.window+' · actual unmeasured'),
    '## Financial impact','Forecast and realized revenue unknown.',...rows.filter(t=>t.roi||t.ttr).map(t=>'LC-'+t.id+' · ROI '+(t.roi||'unknown')+' · TTR '+(t.ttr||'unknown')),
    '## Quality and reliability',...rows.filter(t=>t.sha).map(t=>'LC-'+t.id+' '+t.sha+' · product '+(t.product?'accepted':'pending')+' · QA '+(t.qa?'passed':'pending')),
    '## Next working day',...rows.filter(t=>!['Canceled','Done'].includes(statusOf(t))).sort(workOrder).map(t=>'LC-'+t.id+' · '+statusOf(t))
  ].join('\n\n');
}
const localDay = date => new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago'}).format(date);
// A preparation aborts the transaction. The signed submission runs all checks again.
class PrepareSignature extends Error {
  constructor(claim){super();this.claim=claim;}
}
function applySecurityReview(env,agent,body){
  const review=openWorkflow(env.LC_AGENT_DATABASE,claim=>{
    if(!body.receipt) throw new PrepareSignature(claim);
    return ownerReceipt(env.LC_BRUCE_PUBLIC_KEY,claim,body.receipt);
  });
  try {return review.apply({principal:agent.principal,role:'sec'},body);}
  finally {review.close();}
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
    res.set('Cache-Control','private, no-store');
    req.user.bruceSigner=req.agent.role==='owner' && env.LC_BRUCE_OWNER_ID===req.agent.principal &&
      Boolean(env.LC_BRUCE_PUBLIC_KEY) && !env.LC_AGENT_SEC_ID;
    store??=openWorkflow(env.LC_AGENT_DATABASE,evidenceReader(env.LC_TICKET_EVIDENCE));
    next();
  });
  app.post(root,protectedWrite,(req,res,next)=>{
    try {
      const ticket=req.user.bruceSigner && signedActions.includes(req.body.action)
        ? applySecurityReview(env,req.agent,req.body) : store.apply(req.agent,req.body);
      res.redirect(303,root+(req.body.action==='configure'?'':'?id='+ticket.id));
    } catch(err) {
      if(err instanceof PrepareSignature) return res.page('Bruce approval',signatureForm(req.user,err.claim));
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
    const rows=store.list().sort(workOrder);
    const selected=rows.find(t=>String(t.id)===req.query.id);
    if(req.query.id&&!selected) return res.sendStatus(404);
    const intake=config.paused?'':choices(role).map(a=>ticketForm(req.user,a,null,config)).join('');
    res.page('Tickets',`<section class="lc-board">
      <p class="eyebrow">Admin · ${e(team[role]?.name||'Owner')} · ${config.paused?'Paused':'Open'}</p>
      <h1>Tickets</h1>
      <p><a href="${root}?filter=all">All tickets (${rows.length})</a> · <a href="${root}/report">Daily report</a> · Launch ${e(countdown(config.launch,localDay(new Date())))}</p>
      ${selected?ticketDetail(selected,rows,store.history(selected.id),role,req.user,config):
        '<p>Start with a prompt. Include the outcome you want and how you’ll know it works.</p>'+intake+ticketList(rows,req.query)}
      <aside><details><summary>AI team</summary><ul>${Object.values(team).map(p=>`<li>${e(p.name)} · ${e(p.role)} · ${e(p.email)}</li>`).join('')}</ul></details>
      ${role==='owner'?ticketForm(req.user,'configure',null,config):''}</aside>
      </section>`);
  });
}
