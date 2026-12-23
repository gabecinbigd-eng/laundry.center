import { DatabaseSync } from 'node:sqlite';
import team from './agent-team.json' with {type:'json'};
import {coreBlockers, workOrder, isBug, actionable} from './ticket-flow.mjs';
export {team};

export class WorkflowError extends Error {}
function check(ok, message='Invalid workflow request') {
  if (!ok) throw new WorkflowError(message);
}

export const actions = {
  suggest: ['owner po pdm', '', 'Suggested Improvement', 'title need'],
  bug: ['owner pm po pdm sec ba dev qa ops','','Suggested Improvement','title need impact'],
  clarify: ['owner po pdm','Suggested Improvement|Discovery',null,'note'],
  discover: ['owner po pdm','Suggested Improvement','Discovery','source'],
  research: ['po pdm','Discovery','Discovery','finding assumptions'],
  prioritize: ['pdm','Discovery','Prioritized Backlog','priority evidence criteria'],
  screen: ['sec','Prioritized Backlog','Prompt Cleared','risk safeguards'],
  sendback: ['sec','Prioritized Backlog','Discovery','reason'],
  refine: ['ba','Prompt Cleared','Refinement','dependencies'],
  ready: ['ba','Refinement','Ready for Development','prompt security estimate scenarios rollout rollback'],
  claim: ['dev','Ready for Development|Returned for Fix','In Development','branch'],
  submit: ['dev','In Development','Ready for Acceptance','pr sha checksPassed tests mapping'],
  accept: ['pdm','Ready for Acceptance','Ready for Testing','sha walkthrough'],
  return: ['pdm','Ready for Acceptance','Returned for Fix','sha reason'],
  test: ['qa','Ready for Testing','In Testing','sha checkout'],
  reject: ['qa','In Testing','Returned for Fix','sha defect severity reproduction'],
  pass: ['qa','In Testing','Ready for Release','sha checksPassed regression telemetry'],
  preflight: ['ops','Ready for Release','Ready for Release','sha provenance recovery blockers'],
  merge: ['ops','Ready for Release','Merged','sha masterSha stagingEvidence mergeEvidence'],
  mastercheck: ['sec','Merged','MASTER Cleared','sha masterSha artifact outcome'],
  monitor: ['sec','Released|Production Verification|Done',null,'sha masterSha releaseId observations'],
  release: ['ops','MASTER Cleared','Released','sha masterSha releaseId artifact health'],
  verify: ['qa','Released','Production Verification','sha releaseId'],
  done: ['qa','Production Verification','Done','sha releaseId smoke sanity'],
  fail: ['qa','Production Verification','Blocked','sha releaseId defect reproduction'],
  queue: ['ops','Ready for Release','Release Queued','sha ci'],
  revise: ['pdm','Prioritized Backlog|Prompt Cleared|Refinement|Ready for Development|In Development|Ready for Acceptance|Ready for Testing|In Testing|Ready for Release|Returned for Fix','Discovery','reason'],
  changed: ['dev','Blocked|Ready for Acceptance|Ready for Testing|In Testing|Ready for Release','Returned for Fix','reason'],
  plan: ['pm','*',null,'milestone due dependencies'],
  cancel: ['pdm','*','Canceled','reason'],
  block: [['owner',...Object.keys(team)].join(' '),'*','Blocked','reason dependency responsible'],
  resume: ['owner pm','Blocked',null,'resolution'],
};
const active = state => state && !['Done','Closed','Canceled','Blocked','Rollback / Incident','Deploying','Monitoring'].includes(state);
export function choices(role,state='') {
  return Object.keys(actions).filter(key=>{
    const [roles,from] = actions[key];
    if(key==='cancel' && ['Merged','MASTER Cleared','Released','Production Verification'].includes(state)) return false;
    return roles.split(' ').includes(role) && (from==='*'?active(state):from.split('|').includes(state));
  });
}

// Only a trusted adapter can provide an attestation. Form values never supply this callback.
export function openWorkflow(path, verifyCandidate = () => false) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS controls (
      id INTEGER PRIMARY KEY, principal TEXT NOT NULL, request TEXT UNIQUE NOT NULL,
      paused INTEGER NOT NULL, launch TEXT NOT NULL, recorded TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS events (
      ticket INTEGER NOT NULL, version INTEGER NOT NULL, request TEXT UNIQUE NOT NULL,
      principal TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL,
      recorded TEXT DEFAULT CURRENT_TIMESTAMP, payload TEXT NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY(ticket,version)
    );
    CREATE TRIGGER IF NOT EXISTS immutable_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
  const list = () => db.prepare(`SELECT e.snapshot,first.payload AS intake
    FROM events e JOIN (SELECT ticket,max(version) version FROM events GROUP BY ticket) USING(ticket,version)
    JOIN events first ON first.ticket=e.ticket AND first.version=1 ORDER BY e.ticket DESC`)
    .all().map(row=>({kind:'ticket',need:JSON.parse(row.intake).need,...JSON.parse(row.snapshot)}));
  const history = ticket => db.prepare('SELECT version,recorded,principal,role,action,payload FROM events WHERE ticket=? ORDER BY version DESC').all(ticket);
  const settings = () => db.prepare('SELECT * FROM controls ORDER BY id DESC LIMIT 1').get() || {id:0,paused:1,launch:''};
  function append(next,request,principal,role,action,fields) {
    db.prepare('INSERT INTO events(ticket,version,request,principal,role,action,payload,snapshot) VALUES(?,?,?,?,?,?,?,?)')
      .run(next.id,next.version,request,String(principal),role,action,JSON.stringify(fields),JSON.stringify(next));
  }
  function apply({role,principal}, {action,request,ticket,version,...body}) {
    check(typeof request==='string' && /^[\w-]{8,80}$/.test(request) && principal);
    db.exec('BEGIN IMMEDIATE');
    try {
      const config=settings();
      check(!db.prepare('SELECT 1 FROM controls WHERE request=? UNION ALL SELECT 1 FROM events WHERE request=?').get(request,request),'Duplicate request');
      if(action==='configure') {
        check(role==='owner' && Number(version)===config.id && ['0','1'].includes(body.paused));
        check(body.launch==='' || (/^\d{4}-\d{2}-\d{2}$/.test(body.launch) && Number.isFinite(Date.parse(body.launch)) &&
          new Date(body.launch).toISOString().slice(0,10)===body.launch));
        db.prepare('INSERT INTO controls(principal,request,paused,launch) VALUES(?,?,?,?)').run(String(principal),request,+body.paused,body.launch);
        db.exec('COMMIT');
        return settings();
      }
      check(!config.paused,'Workflow paused');
      const records=list();
      const old=records.find(t=>t.id===Number(ticket));
      const creating=action==='suggest'||action==='bug';
      if(creating && (body.title==null || (typeof body.title==='string'&&!body.title.trim())) && typeof body.need==='string') body.title=body.need.trim().split('\n')[0].slice(0,96);
      check(creating ? !ticket && !version : old && old.version===Number(version),'Stale or missing ticket');
      check(choices(role,old?.state).includes(action),'Action denied');
      const fields={};
      for(const key of actions[action][3].split(' ')) {
        check(typeof body[key]==='string' && body[key].trim() && body[key].length<=3000,'Required field: '+key);
        fields[key]=body[key].trim();
      }
      const optional={prioritize:['roi','ttr','metric','baseline','target','window'],bug:['parentId','sourceRelease','reproduction']};
      for(const key of optional[action]||[]) {
        if(body[key]==null||body[key]==='') continue;
        check(typeof body[key]==='string'&&body[key].length<=3000,'Invalid '+key);
        if(body[key].trim()) fields[key]=body[key].trim();
      }
      if(action==='bug'){
        check(['core','non-core'].includes(fields.impact),'Choose core or non-core');
        if(fields.parentId){
          const parent=records.find(t=>String(t.id)===fields.parentId.replace(/^LC-/i,''));
          check(parent,'Unknown parent ticket');
          fields.parentId=parent.id;
          if(parent.releaseId) {
            check(!fields.sourceRelease||fields.sourceRelease===parent.releaseId,'Release does not match parent');
            fields.sourceRelease=parent.releaseId;
          }
        }
      }
      if(fields.priority) check(/^[1-9]\d{0,3}$/.test(fields.priority),'Use priority 1 to 9999');
      if(fields.checksPassed) check(fields.checksPassed==='yes','Checks must pass');
      if(fields.sha) check(/^[a-f0-9]{40}$/.test(fields.sha) && (action==='submit'||fields.sha===old.sha),'Candidate mismatch');
      const nextId=(records[0]?.id||0)+1;
      const next=old?{...old}:{id:nextId,version:0,kind:action==='bug'?'bug':'ticket'};
      next.version++;
      next.state=actions[action][2] || old.state;
      if(action==='prioritize') next.justifier=principal;
      if(['screen','sendback'].includes(action)) {
        const author=old.justifier || history(old.id).find(ev=>ev.action==='prioritize')?.principal;
        check(author && author!==principal,'Independent prompt reviewer required');
        if(action==='screen') {
          check(verifyCandidate({ticket:old.id,version:old.version,role,principal,action,fields})===true,
            'Verified security review required');
          Object.assign(next,{screenedBy:principal,safeguards:fields.safeguards,risk:fields.risk});
        }
      }
      if(['revise','sendback'].includes(action)) {
        for(const key of ['justifier','screenedBy','risk','safeguards','analyst']) delete next[key];
      }
      if(['refine','ready','claim','submit','accept','test','pass','preflight','merge','mastercheck','release'].includes(action)){
        check(old.screenedBy,'Prompt security review required. Return to Product for revision.');
        check(action==='mastercheck'||old.screenedBy!==principal,'Security reviewer must remain independent');
      }
      if(action==='refine') next.analyst=principal;
      if(['mastercheck','monitor'].includes(action)){
        check(old.masterSha===fields.masterSha,'Master commit mismatch');
        check(![old.justifier,old.analyst,old.author,old.product,old.qa,old.preflight,old.merger,old.deployer,old.verifier].includes(principal),
          'Independent security reviewer required');
        if(action==='mastercheck'){
          check(/^[a-f0-9]{64}$/.test(fields.artifact) && !/^0+$/.test(fields.artifact),'Expected SHA-256 artifact digest');
          check(old.qa && old.preflight && old.merger,'Tested MASTER required');
          Object.assign(next,{masterReviewer:principal,reviewedArtifact:fields.artifact,outcome:fields.outcome});
        }else{
          check(old.releaseId===fields.releaseId && old.artifact,'Release mismatch');
          next.observations=fields.observations;
        }
      }
      if(action==='cancel') check(old.impact!=='core','Core bugs require verification');
      if(action==='queue') throw new WorkflowError('Legacy release queue unavailable. Use verified merge.');
      if(['merge','mastercheck','release','done'].includes(action))
        check(!coreBlockers(records,action==='release'?{...old,releaseId:fields.releaseId}:old).length,'Resolve linked core bugs first');
      if(action==='merge'){
        check(old.qa&&old.product&&old.preflight,'QA pass and operations preflight required');
        check(/^[a-f0-9]{40}$/.test(fields.masterSha)&&!/^0+$/.test(fields.masterSha),'Invalid master commit');
      }
      if(action==='release') {
        check(old.masterReviewer && old.masterReviewer!==principal && old.reviewedArtifact===fields.artifact,
          'Independent MASTER clearance for this artifact required');
        check(old.masterSha===fields.masterSha,'Master commit mismatch');
        check(!records.some(t=>t.releaseId===fields.releaseId && (t.masterSha!==fields.masterSha||t.artifact!==fields.artifact)),'Release artifact mismatch');
      }
      if(['verify','done','fail'].includes(action)) {
        check(old.releaseId===fields.releaseId && old.masterSha && old.artifact,'Release mismatch');
        check(![old.author,old.product,old.deployer,old.masterReviewer,old.screenedBy].includes(principal),'Independent production QA required');
        if(action!=='verify') check(old.verifier===principal,'Assigned production QA required');
      }
      if(['submit','accept','test','pass','preflight','merge','mastercheck','release','monitor','verify','done'].includes(action)) {
        check(!/^0+$/.test(fields.sha) && verifyCandidate({
          ticket:old.id,version:old.version,action,sha:fields.sha,pr:fields.pr || old.pr,principal,role,fields,artifact:fields.artifact||old.artifact,masterSha:fields.masterSha||old.masterSha,releaseId:fields.releaseId||old.releaseId
        })===true,'Verified candidate evidence required');
      }
      if(action==='changed') {
        check(old.author===principal,'Original developer required');
        if(old.state==='Blocked') {
          check(['Ready for Acceptance','Ready for Testing','In Testing','Ready for Release'].includes(old.previous));
          next.state='Blocked';
          next.previous='Returned for Fix';
        }
      }
      if(action==='block') {
        next.previous=old.state;
        if(old.state==='MASTER Cleared'){
          next.previous='Merged';
          for(const key of ['masterReviewer','outcome','reviewedArtifact']) delete next[key];
        }
        Object.assign(next,fields);
      }
      if(action==='resume') {
        check(old.reviewDecision!=='rework','Fresh automated review required');
        if(old.previous==='Released') check(!coreBlockers(records,old).length,'Resolve linked core bugs first');
        if(old.previous==='In Development') check(!records.some(t=>t.state==='In Development'),'Development busy');
        // A block interrupts review. Require a new submission even if the head appears unchanged.
        next.state=['Ready for Acceptance','Ready for Testing','In Testing','Ready for Release'].includes(old.previous)
          ? 'Returned for Fix' : old.previous;
        for(const key of ['previous','reason','responsible','dependency']) delete next[key];
      }
      if(action==='refine'||action==='claim') {
        const eligible=records.filter(t=>choices(role,t.state).includes(action)).sort(workOrder);
        if(isBug(old)) check(!records.some(t=>!isBug(t)&&actionable(t)),'Regular work comes first');
        check(eligible[0].id===old.id,'Take the highest priority ticket first');
      }
      if(action==='claim') {
        check(!records.some(t=>t.state==='In Development'),'Development busy');
        next.author=principal;
      }
      if(['preflight','merge','release'].includes(action)) check(![old.author,old.product,old.qa].includes(principal),'Independent operations review required');
      if(action==='preflight') next.preflight=principal;
      if(action==='merge') Object.assign(next,{masterSha:fields.masterSha,merger:principal});
      if(action==='release') Object.assign(next,{releaseId:fields.releaseId,artifact:fields.artifact,deployer:principal});
      if(action==='verify') next.verifier=principal;
      if(action==='revise'||action==='sendback') {
        for(const key of ['priority','metric','target','baseline','window','evidence','criteria','roi','ttr','prompt']) delete next[key];
      }
      if(action==='submit') check(principal===old.author,'Claim required');
      if(['accept','pass','test'].includes(action)) check(principal!==old.author,'Self review denied');
      if(action==='accept') next.product=principal;
      if(action==='test') next.tester=principal;
      if(['test','pass','reject'].includes(action)) check(old.product!==principal && (action==='test'||old.tester===principal),'Independent QA required');
      if(action==='pass') next.qa=principal;
      if(action==='reject'||action==='fail'){
        const production=action==='fail';
        const bug={kind:'bug',id:nextId,version:1,state:'Suggested Improvement',
          parentId:old.id,impact:'core',title:fields.defect.slice(0,96),need:fields.defect,
          reproduction:fields.reproduction,...(production?{sourceRelease:old.releaseId}:{})};
        append(bug,request+'-bug',principal,role,'bug',bug);
        fields.bugId=nextId;
        if(production) Object.assign(next,{previous:'Released',reason:fields.defect,dependency:'LC-'+nextId,responsible:'QA'});
      }
      if(action==='changed'||(['Returned for Fix','Discovery'].includes(next.state) && action!=='research')) {
        for(const key of ['sha','author','product','tester','qa','pr','preflight']) delete next[key];
      }
      if(creating||action==='prioritize') Object.assign(next,fields);
      for(const key of ['milestone','due','sha','pr','prompt'])
        if(fields[key] && !['reject','return'].includes(action)) next[key]=fields[key];
      append(next,request,principal,role,action,fields);
      db.exec('COMMIT');
      return next;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {settings,list,history,apply,close:()=>db.close()};
}
