// Keep existing event snapshots readable. A status can span multiple audited actions.
export const stages = [
  'Gathering Info','Business Justification','Meets DOR','WIP','RFA','RFT',
  'Merged','Release','Production Verification','Done'
];
const statuses={
  'Suggested Improvement':0,Discovery:0,'Prioritized Backlog':1,Refinement:1,
  'Ready for Development':2,'Returned for Fix':2,'In Development':3,
  'Ready for Acceptance':4,'Ready for Testing':5,'In Testing':5,'Ready for Release':5,
  'Release Queued':5,Deploying:6,Merged:6,Released:7,Monitoring:8,
  'Production Verification':8,Closed:9,Done:9
};
export const statusOf=t=>stages[statuses[t.state]] ?? t.state;
export const assignedTo=t=>({
  'Suggested Improvement':'Owner / Maria',Discovery:'John · Product Manager',
  'Prioritized Backlog':'Mike · Analyst',Refinement:'Mike · Analyst',
  'Ready for Development':'Tom · Developer','Returned for Fix':'Tom · Developer',
  'In Development':'Tom · Developer','Ready for Acceptance':'John · Product Manager',
  'Ready for Testing':'Vicki · QA','In Testing':'Vicki · QA',
  'Ready for Release':'Sarah · DevOps',Merged:'Sarah · DevOps',
  Released:'Vicki · QA','Production Verification':'Vicki · QA',
  Blocked:t.responsible || 'Sam · Project Manager'
})[t.state] || '—';
export const isBug=t=>t.kind==='bug';
export const workOrder=(a,b)=>Number(isBug(a))-Number(isBug(b)) ||
  (a.priority??Infinity)-(b.priority??Infinity) || a.id-b.id;
export const actionable=t=>['Gathering Info','Business Justification','Meets DOR','WIP'].includes(statusOf(t));
export const relatedBugs=(rows,parent)=>rows.filter(t=>isBug(t) && t.id!==parent.id &&
  (t.parentId===parent.id || (!t.parentId && parent.releaseId && t.sourceRelease===parent.releaseId)));
export const coreBlockers=(rows,parent)=>relatedBugs(rows,parent).filter(t=>t.impact==='core' && statusOf(t)!=='Done');
