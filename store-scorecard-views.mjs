import { canCompleteStoreChecklist, canManageScorecard } from './permissions.mjs';
import { asJson, scoreCategories, shifts } from './store-scorecard.mjs';
import { escape as e } from './views.mjs';

const usd = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const titleCase = shift => shift==='opening'?'Opening':'Closing';
const base = location => '/workspace/locations/'+location.id+'/scorecard';
const pathFor = (location,assignment)=>base(location)+'/assignments/'+assignment.id;
const hidden = (key,value)=>`<input type="hidden" name="${key}" value="${e(value)}">`;
const csrf = user=>hidden('csrf',user.csrf);
const num = (key,label,value,min,max) => `<label>${label}<input type="number" name="${key}" min="${min}" max="${max}"
  value="${e(value)}" required></label>`;
const form = (user,path,body,button) => `<form class="panel stack" method="post" action="${path}">${csrf(user)}${body}<button>${button}</button></form>`;
const timeframe = date=>date ? `<time datetime="${e(date.replace(' ','T'))}Z">${e(date)} UTC</time>` : '—';
const state = assignment=>assignment.completed_at?'Completed':assignment.canceled_at?'Canceled':'Assigned';

function scoreTrend(assessments) {
  if (!assessments.length) return '<p>No scores recorded yet.</p>';
  return `<ol class="score-trend">${assessments.map(row=>`<li>
    <div><time datetime="${e(row.recorded_at.replace(' ','T'))}Z">${e(row.recorded_at)} UTC</time>
    <meter min="0" max="100" value="${e(row.score)}" aria-label="Store score out of 100"></meter>
    <strong>${e(Number(row.score))}/100</strong></div>
    ${row.notes?`<small>${e(row.notes)}</small>`:''}
    </li>`).join('')}</ol>`;
}

function pager(path,key,next,previous,otherKey,otherBefore,section) {
  const url = value=>{
    const params = new URLSearchParams();
    if (value) params.set(key,value);
    if (otherBefore) params.set(otherKey,otherBefore);
    return path+(params.size?'?'+params.toString():'')+'#'+section;
  };
  return next || previous ? `<p>${previous?`<a href="${e(url(null))}">Most recent</a>`:''}
    ${next?`<a href="${e(url(next))}">Older entries</a>`:''}</p>` : '';
}

function checklistTable(rows,location,history) {
  if (!rows.length) return `<p>${history?'No completed or canceled checklists yet.':'No pending assignments.'}</p>`;
  return `<div class="part-grid"><table><thead><tr><th scope="col">Checklist</th><th scope="col">Staff member</th>
    <th scope="col">Due date</th>${history?'<th scope="col">Status</th><th scope="col">Recorded</th>':''}</tr></thead><tbody>
    ${rows.map(row=>`<tr><th scope="row"><a href="${pathFor(location,row)}">${titleCase(row.shift)} checklist</a></th>
    <td>${e(row.assignee)}</td><td>${e(row.due_on)}</td>
    ${history?`<td>${state(row)}</td><td>${timeframe(row.completed_at || row.canceled_at)}</td>`:''}</tr>`).join('')}
    </tbody></table></div>`;
}

function assessmentForm(user,path,latest) {
  return form(user,path+'/assessments',`
    <p>Rate each category from 0 (unacceptable) to 100 (meeting your store standard). Uptime is the share of installed machines available at the assessment.</p>
    <div class="grid two">${scoreCategories.filter(([key])=>key!=='uptime').map(([key,label])=>
      num(key,label,latest?.ratings[key],0,100)).join('')}
    ${num('machines_online','Machines available',latest?.machines_online,0,65535)}
    ${num('machines_total','Machines installed',latest?.machines_total,0,65535)}</div>
    <p>If no machines are installed, enter zero for both counts. Uptime is then omitted from the score.</p>
    <label>Assessment notes <textarea name="notes" maxlength="1200" rows="3"></textarea></label>`,'Record assessment');
}

function improvementForm(user,path) {
  return form(user,path+'/improvements',`
    <label>Improvement<input name="title" maxlength="180" required></label>
    <label>Category<select name="category" required><option value="">Select a category</option>
      ${scoreCategories.map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select></label>
    <div class="grid two">${num('rating_gain','Estimated category rating gain (points)','',1,100)}
    <label>Estimated cost (USD)<input name="estimated_cost" type="number" min="0" max="999999999.99" step="0.01" required></label></div>`,
  'Add improvement');
}

function improvementsTable(user,path,rows,manage) {
  if (!rows.length) return '<p>No open improvements. Add an action, its estimated cost, and the category rating gain to rank it here.</p>';
  return `<div class="part-grid"><table><thead><tr><th scope="col">Improvement</th><th scope="col">Category</th>
    <th scope="col">Estimated score gain</th><th scope="col">Estimated cost</th>${manage?'<th scope="col">Action</th>':''}</tr></thead><tbody>
    ${rows.map(row=>`<tr><th scope="row">${e(row.title)}</th><td>${e(scoreCategories.find(([key])=>key===row.category)?.[1])}</td>
      <td>${row.impact===null?'Needs assessment':'+'+row.impact}</td><td>${usd.format(row.estimated_cost)}</td>
      ${manage?`<td><form method="post" action="${path}/improvements/${row.id}/complete">${csrf(user)}<button>Mark complete</button></form></td>`:''}
      </tr>`).join('')}</tbody></table></div>`;
}

function checklistForms(user,path,definitions,staff) {
  return `<div class="grid two">${shifts.map(shift=>{
    const record = definitions.find(definition=>definition.shift===shift);
    return `<details class="panel"><summary>Edit ${shift} checklist</summary>${form(user,path+'/checklists/'+shift,`
      <label>Checklist items, one per line<textarea name="items" rows="5" maxlength="5000" required>${e(record?asJson(record.items).join('\n'):'')}</textarea></label>
      <label class="check-row"><input type="checkbox" name="photo_required" value="1" ${record?.photo_required?'checked':''}> Require a photo</label>`,'Save '+shift+' checklist')}</details>`;
  }).join('')}</div>
  ${!definitions.length?'<p>Save an opening or closing checklist before assigning it.</p>':!staff.length?'<p>Add an active staff member in <a href="/workspace/users">Users and permissions</a> to assign a checklist.</p>':
    form(user,path+'/assignments',`<h3>Assign a checklist</h3>
      <label>Checklist<select name="shift" required>${definitions.map(definition=>`<option value="${e(definition.shift)}">${titleCase(definition.shift)}</option>`).join('')}</select></label>
      <label>Staff member<select name="assignee" required><option value="">Select staff</option>
      ${staff.map(person=>`<option value="${person.id}">${e(person.email)}</option>`).join('')}</select></label>
      <label>Due date at this location<input name="due_on" type="date" required></label>`,'Assign checklist')}`;
}

export function scorecardView(user,location,data) {
  const {latest,manage,pending,assessments,history,definitions,staff,improvements,assessmentsBefore,historyBefore} = data;
  const path = base(location);
  return `<section class="section store-scorecard">
    <p><a href="/workspace#locations">Locations</a> · <a href="#checklists">Checklists</a> · <a href="#improvements">Improvements</a></p>
    <h1>Store Scorecard</h1><p class="intro">${e(location.name)}</p>
    <section class="panel">
      <h2>Latest assessment</h2>
      ${latest?`<p><strong class="store-score">${e(Number(latest.score))}/100</strong> · ${timeframe(latest.recorded_at)}</p>
      <dl class="score-breakdown">${scoreCategories.map(([key,label])=>`<div><dt>${label}</dt>
        <dd>${key==='uptime'?(latest.machines_total?`${latest.ratings.uptime}% · ${latest.machines_online}/${latest.machines_total} available`:'No installed machines'):
          e(latest.ratings[key])+'/100'}</dd></div>`).join('')}</dl>`:'<p>Record an assessment to establish this location’s baseline.</p>'}
      <p>Cleanliness, safety, and machine uptime each account for 20% of the score. Lighting, signage, attendant coverage, and amenities each account for 10%.</p>
      ${manage?`<details><summary>Record assessment</summary>${assessmentForm(user,path,latest)}</details>`:''}
    </section>
    <section class="section" id="score-trend"><h2>Score trend</h2>${scoreTrend(assessments.rows)}
      ${pager(path,'assessments_before',assessments.next,assessmentsBefore,'history_before',historyBefore,'score-trend')}</section>
    <section class="section" id="improvements"><h2>Highest-impact improvements</h2>
      <p>Ranked by estimated gain in overall score against the latest assessment, with lower estimated cost breaking ties.</p>
      ${improvementsTable(user,path,improvements,manage)}
      ${manage?`<details><summary>Add an improvement estimate</summary>${improvementForm(user,path)}</details>`:''}
    </section>
    <section class="section" id="checklists"><h2>Opening and closing checklists</h2>
      ${manage?checklistForms(user,path,definitions,staff):''}
      <h3>${manage?'Pending assignments':'My pending assignments'}</h3>${checklistTable(pending,location,false)}
      <h3>${manage?'Checklist history':'My checklist history'}</h3>${checklistTable(history.rows,location,true)}
      ${pager(path,'history_before',history.next,historyBefore,'assessments_before',assessmentsBefore,'checklists')}
    </section></section>`;
}

export function assignmentView(user,location,assignment,photos) {
  const path = pathFor(location,assignment);
  const open = !assignment.completed_at && !assignment.canceled_at;
  const items = assignment.items.map((item,index)=>`<li>${canCompleteStoreChecklist(user,assignment)?
    `<label class="check-row"><input type="checkbox" name="done" value="${index}" required>${e(item)}</label>`:e(item)}</li>`).join('');
  return `<section class="section narrow"><p><a href="${base(location)}#checklists">Store Scorecard</a></p>
    <h1>${titleCase(assignment.shift)} checklist</h1><p>${e(location.name)} · ${state(assignment)}</p>
    <p>Assigned to ${e(assignment.assignee)} · Due ${e(assignment.due_on)}</p>
    <p>Assigned ${timeframe(assignment.assigned_at)}${open?'':' · '+state(assignment)+' '+timeframe(assignment.completed_at||assignment.canceled_at)}</p>
    ${canCompleteStoreChecklist(user,assignment)?`<form class="panel stack" method="post" action="${path}/complete" enctype="multipart/form-data">
      ${csrf(user)}<ol class="check-items">${items}</ol>
      <label>Completion notes<textarea name="notes" rows="3" maxlength="1200"></textarea></label>
      <label>Photos ${assignment.photo_required?'(at least one required)':'(optional)'}<input type="file" name="photos"
        accept="image/jpeg,image/png,image/webp" multiple ${assignment.photo_required?'required':''}></label>
      <p>Up to three photos. JPEG, PNG, or WebP, 2 MB each.</p><button>Complete checklist</button></form>`:
      `<ol>${items}</ol>${assignment.completion_notes?`<p>${e(assignment.completion_notes)}</p>`:''}`}
    ${photos.length?`<h2>Completion photos</h2><div class="score-photos">${photos.map((photo,index)=>
      `<a href="${path}/photos/${photo.id}"><img src="${path}/photos/${photo.id}" alt="Checklist photo ${index+1}" loading="lazy"></a>`).join('')}</div>`:''}
    ${open && canManageScorecard(user)?form(user,path+'/cancel','','Cancel assignment'):''}
    </section>`;
}
