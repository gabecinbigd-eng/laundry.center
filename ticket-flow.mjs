// Keep existing event snapshots readable. A status can span multiple audited actions.
export const stages = [
  'Gathering Info','Business Justification','Prompt Security Review','Meets DOR','WIP','RFA','RFT',
  'Merged','MASTER Security Review','Release','Production Verification','Done'
];
const statuses={
  'Suggested Improvement':0,Discovery:0,'Prioritized Backlog':1,'Prompt Cleared':2,Refinement:2,
  'Ready for Development':3,'Returned for Fix':3,'In Development':4,
  'Ready for Acceptance':5,'Ready for Testing':6,'In Testing':6,'Ready for Release':6,
  'Release Queued':6,Deploying:7,Merged:7,'MASTER Cleared':8,Released:9,Monitoring:10,
  'Production Verification':10,Closed:11,Done:11
};
export const statusOf=t=>stages[statuses[t.state]] ?? t.state;
export const assignedTo=t=>({
  'Suggested Improvement':'Owner / Maria',Discovery:'John · Product Manager',
  'Prioritized Backlog':'Bruce · Prompt security review','Prompt Cleared':'Mike · Analyst',Refinement:'Mike · Analyst',
  'Ready for Development':'Tom · Developer','Returned for Fix':'Tom · Developer',
  'In Development':'Tom · Developer','Ready for Acceptance':'John · Product Manager',
  'Ready for Testing':'Vicki · QA','In Testing':'Vicki · QA',
  'Ready for Release':'Sarah · DevOps',Merged:'Bruce · MASTER security review','MASTER Cleared':'Sarah · DevOps',
  Released:'Vicki · QA','Production Verification':'Vicki · QA',
  Blocked:t.responsible || 'Sam · Project Manager'
})[t.state] || '—';
export const isBug=t=>t.kind==='bug';
export const workOrder=(a,b)=>Number(isBug(a))-Number(isBug(b)) ||
  (a.priority??Infinity)-(b.priority??Infinity) || a.id-b.id;
export const actionable=t=>['Gathering Info','Business Justification','Prompt Security Review','Meets DOR','WIP'].includes(statusOf(t));
export const relatedBugs=(rows,parent)=>rows.filter(t=>isBug(t) && t.id!==parent.id &&
  (t.parentId===parent.id || (!t.parentId && parent.releaseId && t.sourceRelease===parent.releaseId)));
export const coreBlockers=(rows,parent)=>relatedBugs(rows,parent).filter(t=>t.impact==='core' && statusOf(t)!=='Done');
