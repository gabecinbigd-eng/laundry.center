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
  const active=rows.filter(t=>!['Closed','Canceled','Released','Monitoring','Ready for Acceptance','Ready for Testing','In Testing','Ready for Release','Release Queued','Deploying'].includes(t.state));
  const previous=active.find(t=>t.id===prior?.ticket);
  if(previous) return previous;
  if(prior?.date===window.date && prior.slot===window.slot) return null;
  return active.sort((a,b)=>(a.priority??Infinity)-(b.priority??Infinity)||a.id-b.id)[0]??null;
}
