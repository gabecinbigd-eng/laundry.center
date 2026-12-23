import { DatabaseSync } from 'node:sqlite';
import team from './agent-team.json' with {type:'json'};
export {team};

export class WorkflowError extends Error {}
function check(ok, message='Invalid workflow request') {
  if (!ok) throw new WorkflowError(message);
}

export const actions = {
  suggest: ['owner po pdm', '', 'Suggested Improvement', 'title need'],
  discover: ['po pdm','Suggested Improvement','Discovery','source'],
  research: ['po pdm','Discovery','Discovery','finding assumptions'],
  prioritize: ['pdm','Discovery','Prioritized Backlog','priority evidence roi ttr criteria metric baseline target window'],
  refine: ['ba','Prioritized Backlog','Refinement','dependencies'],
  ready: ['ba','Refinement','Ready for Development','prompt security estimate scenarios rollout rollback'],
  claim: ['dev','Ready for Development|Returned for Fix','In Development','branch'],
  submit: ['dev','In Development','Ready for Acceptance','pr sha checksPassed tests mapping'],
  accept: ['pdm','Ready for Acceptance','Ready for Testing','sha walkthrough'],
  return: ['pdm','Ready for Acceptance','Returned for Fix','sha reason'],
  test: ['qa','Ready for Testing','In Testing','sha checkout'],
  reject: ['qa','In Testing','Returned for Fix','sha defect severity reproduction'],
  pass: ['qa','In Testing','Ready for Release','sha checksPassed regression telemetry'],
  preflight: ['ops','Ready for Release','Ready for Release','sha provenance recovery blockers'],
  queue: ['ops','Ready for Release','Release Queued','sha ci'],
  stage: ['ops','Release Queued','Deploying','sha artifact backup releaseId'],
  smoke: ['qa','Deploying','Deploying','sha artifact evidence'],
  release: ['ops','Deploying','Released','sha artifact health'],
  incident: ['ops','Deploying|Released|Monitoring','Rollback / Incident','defect runbook'],
  restored: ['qa','Rollback / Incident','Returned for Fix','health'],
  monitor: ['pdm','Released','Monitoring','observations'],
  close: ['pdm','Monitoring','Closed','outcome'],
  revise: ['pdm','Prioritized Backlog|Refinement|Ready for Development|In Development|Ready for Acceptance|Ready for Testing|In Testing|Ready for Release|Returned for Fix','Discovery','reason'],
  changed: ['dev','Blocked|Ready for Acceptance|Ready for Testing|In Testing|Ready for Release','Returned for Fix','reason'],
  plan: ['pm','*',null,'milestone due dependencies'],
  cancel: ['pdm','*','Canceled','reason'],
  block: [Object.keys(team).join(' '),'*','Blocked','reason dependency responsible'],
  resume: ['pm','Blocked',null,'resolution'],
};
const active = state => state && !['Closed','Canceled','Blocked','Rollback / Incident','Deploying','Released','Monitoring'].includes(state);
export function choices(role,state='') {
  return Object.keys(actions).filter(key=>{
    const [roles,from] = actions[key];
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
  const list = () => db.prepare('SELECT snapshot FROM events JOIN (SELECT ticket,max(version) version FROM events GROUP BY ticket) USING(ticket,version) ORDER BY ticket DESC')
    .all().map(row=>JSON.parse(row.snapshot));
  const history = ticket => db.prepare('SELECT version,recorded,principal,role,action,payload FROM events WHERE ticket=? ORDER BY version DESC').all(ticket);
  const settings = () => db.prepare('SELECT * FROM controls ORDER BY id DESC LIMIT 1').get() || {id:0,paused:1,launch:''};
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
      const creating=action==='suggest';
      check(creating ? !ticket && !version : old && old.version===Number(version),'Stale or missing ticket');
      check(choices(role,old?.state).includes(action),'Action denied');
      const fields={};
      for(const key of actions[action][3].split(' ')) {
        check(typeof body[key]==='string' && body[key].trim() && body[key].length<=3000,'Required field: '+key);
        fields[key]=body[key].trim();
      }
      if(fields.priority) check(/^[1-9]\d{0,3}$/.test(fields.priority),'Use priority 1 to 9999');
      if(fields.checksPassed) check(fields.checksPassed==='yes','Checks must pass');
      if(fields.sha) check(/^[a-f0-9]{40}$/.test(fields.sha) && (action==='submit'||fields.sha===old.sha),'Candidate mismatch');
      const next=old?{...old}:{id:(records[0]?.id||0)+1,version:0};
      next.version++;
      next.state=actions[action][2] || old.state;
      if(['submit','accept','test','pass','preflight'].includes(action)) {
        check(!/^0+$/.test(fields.sha) && verifyCandidate({
          ticket:old.id,version:old.version,action,sha:fields.sha,pr:fields.pr || old.pr,principal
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
      if(action==='block') next.previous=old.state;
      if(action==='resume') {
        if(old.previous==='In Development') check(!records.some(t=>t.state==='In Development'),'Development busy');
        // A block interrupts review. Require a new submission even if the head appears unchanged.
        next.state=['Ready for Acceptance','Ready for Testing','In Testing','Ready for Release'].includes(old.previous)
          ? 'Returned for Fix' : old.previous;
        delete next.previous;
      }
      if(action==='refine'||action==='claim') {
        const eligible=records.filter(t=>choices(role,t.state).includes(action)).sort((a,b)=>a.priority-b.priority||a.id-b.id);
        check(eligible[0].id===old.id,'Take the highest priority ticket first');
      }
      if(action==='claim') {
        check(!records.some(t=>t.state==='In Development'),'Development busy');
        next.author=principal;
      }
      if(action==='preflight') check(![old.author,old.product,old.qa].includes(principal),'Independent operations review required');
      if(action==='revise') {
        for(const key of ['priority','metric','target','baseline','window']) delete next[key];
      }
      if(action==='submit') check(principal===old.author,'Claim required');
      if(['accept','pass','test'].includes(action)) check(principal!==old.author,'Self review denied');
      if(action==='accept') next.product=principal;
      if(action==='test') next.tester=principal;
      if(['test','pass','reject'].includes(action)) check(old.product!==principal && (action==='test'||old.tester===principal),'Independent QA required');
      if(action==='pass') next.qa=principal;
      if(['queue','stage','smoke','release','incident','restored','monitor','close'].includes(action))
        throw new WorkflowError('Release adapter unavailable. Protected CI and staging evidence required.');
      if(action==='changed'||(['Returned for Fix','Discovery'].includes(next.state) && action!=='research')) {
        for(const key of ['sha','author','product','tester','qa','pr']) delete next[key];
      }
      for(const key of ['title','priority','milestone','due','sha','pr','metric','target','baseline','window'])
        if(fields[key]) next[key]=fields[key];
      db.prepare('INSERT INTO events(ticket,version,request,principal,role,action,payload,snapshot) VALUES(?,?,?,?,?,?,?,?)')
        .run(next.id,next.version,request,String(principal),role,action,JSON.stringify(fields),JSON.stringify(next));
      db.exec('COMMIT');
      return next;
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {settings,list,history,apply,close:()=>db.close()};
}
