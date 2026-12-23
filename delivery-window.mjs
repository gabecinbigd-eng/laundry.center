import {actionable,isBug,workOrder} from './ticket-flow.mjs';
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone:'America/Chicago', weekday:'short', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
export function windowAt(now) {
  const {weekday,year,month,day,hour,minute}=Object.fromEntries(clock.formatToParts(now).map(p=>[p.type,p.value]));
  const date=[year,month,day].join('-');
  if (['Sat','Sun'].includes(weekday) || +hour<6 || +hour>=18) return null;
  return {date,slot:+hour<13?'morning':'afternoon',minutesLeft:1080-60*hour-minute};
}
export function choose(rows,prior,window) {
  if (!window) return null;
  const active=rows.filter(actionable).sort(workOrder);
  const previous=active.find(t=>t.id===prior?.ticket);
  // Never abandon a current development claim. A blocked ticket frees the queue.
  const wip=active.find(t=>t.state==='In Development');
  if(wip) return wip;
  const regular=active.find(t=>!isBug(t));
  if(previous && (!isBug(previous)||!regular)) return previous;
  if(!regular) return active[0]??null;
  const slotUsed=prior?.date===window.date && prior.slot.split(':')[0]===window.slot;
  return slotUsed ? null : regular;
}
