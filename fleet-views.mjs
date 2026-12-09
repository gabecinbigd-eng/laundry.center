import { escape } from './views.mjs';
import { canEditPurchases, canViewPurchases, canOperate } from './permissions.mjs';
import { addDays, addMonths } from './fleet.mjs';

const hidden=(name,value)=>`<input type="hidden" name="${escape(name)}" value="${escape(value)}">`;
const csrf=user=>hidden('csrf',user.csrf);
const assetLabel=asset=>[asset.brand,asset.series,asset.model_number].filter(Boolean).join(' · ');
const equipment=asset=>asset.slug?`<a href="/equipment/${encodeURIComponent(asset.slug)}">${escape(assetLabel(asset))}</a>`:escape(assetLabel(asset));
const amount=(value,currency)=>value==null?'—':escape(currency+' '+value);
const calendarPath='/workspace/maintenance';
export function purchaseFields(record={}) {
  return `<fieldset class="purchase-fields"><legend>Purchase details (optional)</legend>
    <label>Price paid<input name="price_paid" type="number" min="0" max="99999999999.99" step="0.01" value="${escape(record.price_paid)}"></label>
    <label>Tax paid<input name="tax_paid" type="number" min="0" max="99999999999.99" step="0.01" value="${escape(record.tax_paid)}"></label>
    <label>Currency code<input name="purchase_currency" maxlength="3" pattern="[A-Za-z]{3}" value="${escape(record.purchase_currency || 'USD')}" required></label>
    <label>Date purchased<input name="purchased_on" type="date" value="${escape(record.purchased_on)}"></label>
  </fieldset>`;
}

export function purchaseEditor(user,asset,error=''){
  return `<section class="section narrow"><p><a href="/workspace#fleet">Equipment fleet</a></p><h1>Purchase details</h1>
    <p>${escape(asset.name)} · ${equipment(asset)}</p><form class="panel stack" method="post" action="/workspace/assets/${asset.id}/purchase">
    ${csrf(user)}${error?`<p role="alert">${escape(error)}</p>`:''}${purchaseFields(asset)}<button>Save purchase details</button></form></section>`;
}

export function locationEquipmentReport(user,location,assets){
  const financial=canViewPurchases(user);
  const address=[location.address_line_1,location.address_line_2,location.city,location.region,location.postal_code,location.country].filter(Boolean).join(', ');
  return `<section class="section location-equipment-report"><p><a href="/workspace#locations">Locations</a> · <a href="${calendarPath}?location=${location.id}">Maintenance calendar</a></p>
    <h1>${escape(location.name)} equipment report</h1><p>${escape(address)}</p>
    <p>${assets.length} registered ${assets.length===1?'machine':'machines'}</p>
    ${assets.length?`<div class="panel part-grid"><table><thead><tr><th scope="col">Equipment</th><th scope="col">Model</th><th scope="col">Serial number</th><th scope="col">30-day uptime</th>
      ${financial?'<th scope="col">Price paid</th><th scope="col">Tax paid</th><th scope="col">Date purchased</th>':''}
    </tr></thead><tbody>${assets.map(asset=>`<tr><th scope="row">${escape(asset.name)}</th><td>${equipment(asset)}</td><td>${escape(asset.serial_number)}</td>
      <td>${asset.uptime==null?'—':escape(asset.uptime)+'%'}${asset.is_down?'<small>Out of service</small>':''}
      ${canOperate(user)?`<small><a href="/workspace/assets/${asset.id}/support">QR label and downtime</a></small>`:''}</td>
      ${financial?`<td>${amount(asset.price_paid,asset.purchase_currency)}</td><td>${amount(asset.tax_paid,asset.purchase_currency)}</td>
        <td>${escape(asset.purchased_on)||'—'}${canEditPurchases(user)?`<small><a href="/workspace/assets/${asset.id}/purchase">Edit purchase</a></small>`:''}</td>`:''}
    </tr>`).join('')}</tbody></table></div>`:'<p>No equipment is registered at this location yet.</p>'}</section>`;
}

const longDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'UTC'});
const monthLabel=new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
const dateLabel=value=>longDate.format(new Date(value+'T00:00:00Z'));
const monthPath=(month,location)=>calendarPath+'?month='+month.slice(0,7)+(location?'&amp;location='+location:'');
function taskCard(user,task,today,month,location){
  return `<details class="part-system"><summary><strong>${escape(task.task)}</strong> · ${escape(task.name)} <span>${escape(task.location)}</span></summary>
    <div class="panel"><p>${escape(task.cadence)} · ${escape(task.guidance)}</p>
    ${task.completed_on?`<p>Last completed ${dateLabel(task.completed_on)}</p>`:''}
    ${task.url?`<p><a href="${escape(task.url)}" rel="noopener noreferrer">Maintenance reference ↗</a></p>`:''}
    ${canOperate(user)?`<form class="stack" action="${calendarPath}" method="post">${csrf(user)}${hidden('asset',task.asset_id)}${hidden('task',task.task)}
      ${hidden('month',month.slice(0,7))}${hidden('location',location||'')}
      <label>Completion date<input type="date" name="completed_on" value="${today}" max="${today}"></label>
      <button name="action" value="complete">Record completion</button>
      <label>Set next due date<input type="date" name="next_due" value="${escape(task.next_due)}"></label>
      <button name="action" value="schedule">Save due date</button>
      ${task.next_due?'<button class="outline" name="action" value="clear">Clear custom due date</button>':''}
    </form>`:''}</div></details>`;
}

export function maintenanceCalendar(user,tasks,locations,location,today,month){
  const next=addMonths(month,1);
  const current=month===today.slice(0,7)+'-01';
  const pending=tasks.filter(task=>task.due && task.due<today);
  const planned=tasks.filter(task=>task.due && task.due>=month && task.due<next && (!current || task.due>=today));
  const byDay=Map.groupBy(planned,task=>task.due);
  const dates=[...byDay.keys()].sort();
  const unscheduled=tasks.filter(task=>!task.due);
  const cells=[];
  const start=new Date(month+'T00:00:00Z').getUTCDay();
  for (let i=0;i<start;i++) cells.push('<span aria-hidden="true"></span>');
  for (let day=month;day<next;day=addDays(day,1)) {
    const count=byDay.get(day)?.length || 0;
    const number=Number(day.slice(-2));
    cells.push(count?`<a href="#day-${day}" aria-label="${dateLabel(day)}, ${count} maintenance tasks">${number}<span>${count}</span></a>`
      :`<span ${day===today?'aria-current="date"':''}>${number}</span>`);
  }
  return `<section class="section"><p><a href="/workspace">Workspace</a></p><h1>Maintenance calendar</h1>
    <p>Scheduled dates follow the model’s recommendations and advance when you record completion. Usage-based and conditional tasks can be given their own due dates.</p>
    <form class="search" action="${calendarPath}">${hidden('month',month.slice(0,7))}
      <label>Location<select name="location"><option value="">All locations</option>${locations.map(row=>`<option value="${row.id}" ${row.id===location?'selected':''}>${escape(row.name)}</option>`).join('')}</select></label>
      <button>Show calendar</button></form>
    ${current && pending.length?`<section class="section" id="overdue"><h2>Overdue <span class="muted">(${pending.length})</span></h2>
      ${pending.sort((a,b)=>a.due.localeCompare(b.due)).map(task=>`<p>Due ${dateLabel(task.due)}</p>${taskCard(user,task,today,month,location)}`).join('')}</section>`:''}
    <section class="panel section" id="calendar"><div class="section-title"><h2>${monthLabel.format(new Date(month+'T00:00:00Z'))}</h2>
      <div><a href="${monthPath(addMonths(month,-1),location)}">Previous month</a> · <a href="${monthPath(next,location)}">Next month</a></div></div>
    <div class="maintenance-grid" aria-label="Monthly calendar">
      ${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=>`<strong>${day}</strong>`).join('')}
      ${cells.join('')}
    </div>
    ${dates.length?dates.map(day=>`<section id="day-${day}"><h3>${dateLabel(day)}</h3>
      ${byDay.get(day).map(task=>taskCard(user,task,today,month,location)).join('')}</section>`).join(''):'<p>No maintenance is scheduled this month.</p>'}</section>
    ${unscheduled.length?`<section class="section"><h2>Recommendations without a set date</h2>
      ${unscheduled.map(task=>taskCard(user,task,today,month,location)).join('')}</section>`:''}
    ${tasks.length?'':'<p>Recommendations appear for registered equipment with published maintenance guidance.</p>'}</section>`;
}
