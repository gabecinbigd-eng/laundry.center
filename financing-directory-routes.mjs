import { query } from './db.mjs';
import { escape as e } from './views.mjs';
import { emptyFinancingPartner, financeLink, financingFields, financingOptions, readFinancingPartner,
  saveFinancingPartner } from './financing-directory.mjs';

const root = '/catalog/financing';
const id = value => typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=2147483647 ? Number(value) : null;
const labels = {partner_type:'Provider type',intake:'Application handoff',api_status:'Credit-request API availability',
  relationship:'LaundroCat relationship',compensation:'Compensation model',compensation_status:'Compensation status'};
const display = (field,value) => financingOptions[field][value] || '';
const options = (field,selected) => Object.entries(financingOptions[field]).map(([value,label])=>
  `<option value="${value}" ${value===selected?'selected':''}>${e(label)}</option>`).join('');
const link = (value,label) => {
  const url = financeLink(value);
  return url ? `<a href="${e(url)}" rel="noreferrer">${label}</a>` : '';
};

function lenderList(records,selected) {
  return `<section class="section"><p><a href="/catalog/admin">Catalog administration</a> · <a href="/catalog/vendors">Kit vendors</a></p>
    <div class="section-title"><h1>Financing partners</h1><a class="button" href="${root}/new">Add lender or partner</a></div>
    <form class="panel finance-period" action="${root}"><label>Provider type<select name="type">
      <option value="">All providers</option>${options('partner_type',selected)}</select></label><button>Filter</button></form>
    ${records.length?`<div class="panel part-grid"><table><thead><tr>
      <th scope="col">Provider</th><th scope="col">Application handoff</th><th scope="col">Credit-request API</th>
      <th scope="col">Compensation</th><th scope="col">Relationship</th></tr></thead>
      <tbody>${records.map(row=>`<tr><th scope="row"><a href="${root}/${row.id}">${e(row.name)}</a>
        <small>${e(display('partner_type',row.partner_type))}</small></th>
        <td>${e(display('intake',row.intake))}${row.application_url?`<small>${link(row.application_url,'Application')}</small>`:''}</td>
        <td>${e(display('api_status',row.api_status))}${row.api_docs_url?`<small>${link(row.api_docs_url,'Documentation')}</small>`:''}</td>
        <td>${e(display('compensation',row.compensation))}<small>${e(display('compensation_status',row.compensation_status))}</small></td>
        <td>${e(display('relationship',row.relationship))}${row.program_url?`<small>${link(row.program_url,'Official source')}${row.verified_on?' · '+e(row.verified_on):''}</small>`:''}</td></tr>`).join('')}
      </tbody></table></div>`:'<p>No financing partners match this view.</p>'}</section>`;
}

function editor(user,record,key,errors=[]) {
  const field = ({key:name,label,max,required,url}) => max>700 ?
    `<label>${label}<textarea name="${name}" maxlength="${max}" rows="4">${e(record[name])}</textarea></label>` :
    `<label>${label}<input name="${name}" type="${url?'url':'text'}" maxlength="${max}" value="${e(record[name])}" ${required?'required':''}></label>`;
  return `<section class="section narrow"><p><a href="${root}">Financing partners</a></p>
    <h1>${key?e(record.name || 'Edit financing partner'):'Add lender or partner'}</h1>
    ${key?`<p>${[link(record.program_url,'Program'),link(record.partner_url,'Partner onboarding'),link(record.application_url,'Application'),
      link(record.api_docs_url,'API documentation')].filter(Boolean).join(' · ')}</p>`:''}
    <form class="panel stack" method="post" action="${root}/${key||'new'}">
    <input type="hidden" name="csrf" value="${e(user.csrf)}">
    ${errors.length?`<ul role="alert">${errors.map(error=>`<li>${e(error)}</li>`).join('')}</ul>`:''}
    ${financingFields.slice(0,2).map(field).join('')}
    <div class="grid two">${Object.keys(financingOptions).map(name=>`<label>${labels[name]}<select name="${name}" required>
      ${options(name,record[name])}</select></label>`).join('')}</div>
    ${financingFields.slice(2,6).map(field).join('')}
    <label>Source checked on<input name="verified_on" type="date" value="${e(record.verified_on)}"></label>
    ${financingFields.slice(6).map(field).join('')}
    <button>Save financing partner</button></form></section>`;
}

export function registerFinancingDirectory(app,{origin,privatePage,protectedWrite,read=query,save=saveFinancingPartner}) {
  const admin = (req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
  app.get(root,privatePage,admin,async(req,res)=>{
    const type = typeof req.query.type==='string' && Object.hasOwn(financingOptions.partner_type,req.query.type)
      ? req.query.type : '';
    const rows = await read(`SELECT * FROM financing_partners WHERE (?='' OR partner_type=?)
      ORDER BY relationship='inactive',name`,[type,type]);
    res.page('Financing partners',lenderList(rows,type));
  });

  app.get(root+'/:record',privatePage,admin,async(req,res)=>{
    const key = id(req.params.record);
    if (req.params.record==='new') return res.page('Add lender or partner',editor(req.user,emptyFinancingPartner,null));
    if (!key) return res.sendStatus(404);
    const [record] = await read('SELECT * FROM financing_partners WHERE id=?',[key]);
    if (!record) return res.sendStatus(404);
    return res.page('Edit financing partner',editor(req.user,record,key));
  });

  app.post(root+'/:record',protectedWrite,admin,async(req,res)=>{
    if (req.headers.origin!==origin) return res.sendStatus(403);
    const key = id(req.params.record);
    if (!key && req.params.record!=='new') return res.sendStatus(404);
    const {record,errors} = readFinancingPartner(req.body);
    if (errors.length) return res.status(422).page('Check financing partner',editor(req.user,record,key,errors));
    try {
      const saved = await save(key,record);
      if (!saved) return res.sendStatus(404);
      return res.redirect(303,root+'/'+saved);
    } catch (error) {
      if (error.code!=='ER_DUP_ENTRY') throw error;
      return res.status(409).page('Financing partner already exists',editor(req.user,record,key,['A partner with this name already exists.']));
    }
  });
}
