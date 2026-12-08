import { escape } from './views.mjs';
import { kitPath,vendorPath,salesPath,vendorTypes } from './repair-kits.mjs';

const e=escape;
const price=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const units=new Intl.NumberFormat('en-US');
const money=value=>price.format(Number(value));
const count=value=>units.format(Number(value));
const range=(low,high)=>low===high?count(low):count(low)+'–'+count(high);
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const token=user=>hidden('csrf',user.csrf);
const link=(path,label)=>`<a href="${e(path)}">${e(label)}</a>`;
const option=(key,label,current)=>`<option value="${e(key)}" ${key===current?'selected':''}>${e(label)}</option>`;
const text=(key,label,value='',max=150,required=false,type='text')=>`<label>${label}<input type="${type}" name="${key}" maxlength="${max}" value="${e(value)}" ${required?'required':''}></label>`;
const numeric=(key,label,value='',min=0,max=4294967295,step=1,required=false)=>`<label>${label}<input type="number" name="${key}" value="${e(value)}" min="${min}" max="${max}" step="${step}" ${required?'required':''}></label>`;
const area=(key,label,value='')=>`<label>${label}<textarea name="${key}" maxlength="5000">${e(value)}</textarea></label>`;
const flag=(key,label,value)=>`<label class="check"><input type="checkbox" name="${key}" value="1" ${value?'checked':''}> ${label}</label>`;
const pct=(key,label,value,required=false)=>numeric(key,label,value,0,100,0.01,required);
const table=(head,rows)=>rows.length?`<div class="part-grid" tabindex="0"><table><thead><tr>${head.map(label=>'<th scope="col">'+label+'</th>').join('')}</tr></thead>
  <tbody>${rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`:'<p>No records yet.</p>';
const nav=()=>`<p>${link('/catalog','Catalog')} · ${link(kitPath,'Repair Kit Builder')} · ${link(vendorPath,'Kit vendors')}</p>`;
const panel=(id,label,body)=>`<section class="section panel" id="${id}"><h2>${label}</h2>${body}</section>`;
export const errorPage=(message,back)=>`<section class="section"><h1>Check details</h1><p role="alert">${e(message)}</p>${link(back,'Back to editor')}</section>`;

export function kitList(user,kits,brands,model){
  return `<section class="section"><h1>Repair Kit Builder</h1>${nav()}
    ${panel('existing','Catalog kits',table(['Kit','Part number','Components','Status'],kits.map(row=>[
      link(kitPath+'/'+row.id+(model?'?model='+model:''),row.name),e(row.brand+' · '+row.part_number),count(row.component_count),row.published?'Published':'Draft',
    ])))}
    ${panel('new','Create a repair kit',`<form class="stack" action="${kitPath}" method="post">${token(user)}${hidden('model',model)}
      ${text('name','Kit name','',160,true)}${text('part_number','Kit part number','',120,true)}
      <label>Brand<select name="brand_id" required><option value="">Select brand</option>${brands.map(row=>option(row.id,row.name)).join('')}</select></label>
      ${area('description','Description')}${text('source','HTTPS reference URL','',700,true,'url')}<button>Create draft kit</button></form>`)}
  </section>`;
}
export function vendorDirectory(user,rows,current){
  const v=current||{};
  const capabilities=(v.capabilities||'').split(',');
  return `<section class="section"><h1>Kit vendors</h1>${nav()}
    ${panel('vendors','Vendor directory',table(['Vendor','Capabilities','Region','Contact','Status'],rows.map(row=>[
      link(vendorPath+'/'+row.id,row.name)+(row.website?`<small>${link(row.website,'Website ↗')}</small>`:''),
      e(row.capabilities.split(',').map(key=>vendorTypes[key]).join(' · ')),e(row.region||'—'),
      e([row.contact_name,row.email,row.phone].filter(Boolean).join(' · ')||'—'),row.active?'Active':'Inactive',
    ])))}
    ${panel('edit',current?'Edit vendor':'Add vendor',`<form class="stack" method="post" action="${vendorPath}">${token(user)}${hidden('id',v.id)}
      ${text('name','Vendor name',v.name,150,true)}${text('website','HTTPS website',v.website,700,false,'url')}
      <fieldset><legend>Supplier capabilities</legend>${Object.entries(vendorTypes).map(([key,label])=>
        `<label class="check"><input type="checkbox" name="capability" value="${key}" ${capabilities.includes(key)?'checked':''}> ${label}</label>`).join('')}</fieldset>
      ${text('contact_name','Contact name',v.contact_name)}${text('email','Contact email',v.email,254,false,'email')}
      ${text('phone','Phone',v.phone,50)}${text('region','Region',v.region,120)}
      ${area('notes','Capabilities, materials, or supplier notes',v.notes)}${flag('active','Active vendor',current?v.active:true)}
      <button>Save vendor</button></form>`)}
  </section>`;
}
export function salesEditor(user,model,volume={},kit){
  return `<section class="section narrow"><h1>Worldwide model sales</h1>${nav()}
    <p>${e(model.brand+' '+model.model_number)}</p>
    <p>Use the worldwide volume sold for this specific model over the stated period. Enter the supporting report or calculation. Leave the model without a figure when the total is unknown.</p>
    <form class="panel stack" method="post" action="${salesPath}/${model.id}">${token(user)}${hidden('kit',kit)}
      ${numeric('units_sold','Worldwide units sold',volume.units_sold,0,4294967295,1,true)}
      ${text('period_from','Reporting period start',volume.period_from,10,true,'date')}
      ${text('period_to','Reporting period end',volume.period_to,10,true,'date')}
      ${text('evidence','Evidence link or estimation method',volume.evidence,700,true)}
      ${flag('estimated','This is an estimate',volume.estimated)}<button>Save worldwide volume</button>
    </form>${kit?`<p>${link(kitPath+'/'+kit+'?model='+model.id+'#market','Back to kit market estimates')}</p>`:''}</section>`;
}
function marketRow(kit,item){
  const {target,fitment,volume,impact}=item;
  const fit=fitment.complete
    ? fitment.restricted.length?'Check serial or configuration notes':'Verified component match'
    : fitment.missing.length?'Missing verified fitment for '+fitment.missing.map(row=>row.part_number).join(', '):'Add components first';
  return [
    e(target.brand+' '+target.model_number), e(fit),
    volume?`${count(volume.units_sold)}${volume.estimated?' estimated':''}<small>${e(volume.period_from+' to '+volume.period_to)}</small><small>${e(volume.evidence)}</small>`:'Unknown',
    impact?`${range(impact.low,impact.high)}<small>${e(target.basis==='sales'?'Worldwide sales basis':target.market+' installed base')}${target.basis==='sales'?volume?.period_to?' · '+e(volume.period_to):'':target.as_of?' · '+e(target.as_of):''}</small>`:'Unknown',
    impact?.outOfWarranty?range(impact.outOfWarranty.low,impact.outOfWarranty.high):'Unknown',
    link(kitPath+'/'+kit.id+'?model='+target.model_id+'#market','Edit estimate')+' · '+link(salesPath+'/'+target.model_id+'?kit='+kit.id,'Units sold'),
  ];
}

export function kitEditor(user,data,today){
  const {kit,components,markets,quotes,competitors,vendors,models,current,candidates,costs,batchSize}=data;
  const path=kitPath+'/'+kit.id;
  const target=markets.find(row=>row.target.model_id===current)?.target||{};
  const currentModel=models.find(row=>row.id===current);
  const activeVendors=vendors.filter(row=>row.active);
  const field=(action,model=current)=>token(user)+hidden('action',action)+hidden('model',model);
  const action=(kind,body,label)=>`<form class="stack kit-form" method="post" action="${path}">${field(kind)}${body}<button>${label}</button></form>`;
  const stored=components.length?table(['Component','Quantity','Lowest eligible unit quote','Line cost',''],costs.lines.map(row=>[
    link('/catalog/parts/'+row.part_id,row.name)+'<small>'+e(row.brand+' · '+row.part_number)+'</small>',
    `<form method="post" action="${path}" class="kit-inline">${field('component')}${hidden('part',row.part_id)}
      ${numeric('quantity','Quantity',row.quantity,1,65535,1,true)}<button class="outline">Update</button></form>`,
    row.best?money(row.best.unit_cost)+'<small>'+e(row.best.vendor)+'</small>':'Unquoted',
    row.best?money(Number(row.best.unit_cost)*row.quantity):'—',
    `<form method="post" action="${path}">${field('remove')}${hidden('part',row.part_id)}<button class="outline">Remove</button></form>`,
  ])):'<p>No components selected.</p>';
  const suggestions=table(['Verified model part','System / notes',''],candidates.filter(row=>!components.some(part=>part.part_id===row.part_id)).map(row=>[
    link('/catalog/parts/'+row.part_id,row.name)+'<small>'+e(row.brand+' · '+row.part_number)+'</small>',
    e(row.part_system||'Other')+(row.suggested?'<small>Wear item to consider</small>':'')+
      (row.restricted?'<small>Check serial or configuration notes on part page</small>':'')+
      (row.quantity===null?'<small>Confirm quantity</small>':''),
    `<form class="kit-inline" method="post" action="${path}">${field('component')}${hidden('part',row.part_id)}
    ${numeric('quantity','Quantity',row.quantity??1,1,65535,1,true)}<button class="outline">Add</button></form>`,
  ]));
  return `<section class="section"><p class="eyebrow">Repair Kit Builder</p><h1>${e(kit.name)}</h1>${nav()}
    <p>${e(kit.brand+' · '+kit.part_number)} · ${kit.published?'Published':'Draft'} · ${link('/catalog/admin/parts/'+kit.id,'Edit catalog kit')}</p>
    <form class="search" action="${path}"><label>Model to review<select name="model" required><option value="">Choose a model</option>
      ${models.map(model=>option(model.id,model.brand+' · '+model.model_number,current)).join('')}</select></label><button>Review fitment</button></form>
    ${panel('components','Kit components',
      action('batch',numeric('batch_size','Planned kits to build',batchSize,1,100000,1,true),'Save batch size')+stored+`<p>Known component subtotal <strong>${money(costs.known)} per kit</strong> · ${money(costs.known*batchSize)} for ${count(batchSize)} kits${costs.missing?` · ${costs.missing} unquoted`:''}</p>
      <p>Uses the latest eligible quote per active supplier, then the lowest unit cost. A quote’s minimum order must fit the planned batch. Freight, labor, and packaging are outside this subtotal.</p>
      ${currentModel?`<details><summary>Verified parts for ${e(currentModel.model_number)} (${candidates.length})</summary>
      <p>Wear-item suggestions are based on part type. Confirm the repair scope and any serial or configuration limits before including a component.</p>${suggestions}</details>`:''}`)}
    ${panel('market','Market impact',table(['Model','Kit fitment','Worldwide units sold','Compatible units estimate','Out-of-warranty estimate',''],markets.map(item=>marketRow(kit,item)))+
      '<p>Compatible units estimate uses the chosen base × estimated compatibility. The out-of-warranty estimate applies a second percentage to those units. Sales volume can include retired or in-warranty machines. Model estimates are shown separately because populations can overlap.</p>'+
      (currentModel?`<p>${link(salesPath+'/'+current+'?kit='+kit.id,'Enter worldwide units sold for '+currentModel.model_number)}</p>`+
      action('market',`<label>Market basis<select name="basis">${option('installed','Estimated installed units',target.basis||'installed')}${option('sales','Worldwide units sold',target.basis)}</select></label>
      ${text('market','Installed-base geography',target.basis==='sales'?'':target.market,120)}
      ${text('as_of','Installed-base estimate date',target.basis==='sales'?'':target.as_of,10,false,'date')}
      ${numeric('units_low','Installed units low',target.units_low)}${numeric('units_high','Installed units high',target.units_high)}
      ${pct('coverage_low','Compatible share low (%)',target.coverage_low,true)}${pct('coverage_high','Compatible share high (%)',target.coverage_high,true)}
      ${pct('warranty_low','Out-of-warranty share low (%)',target.warranty_low)}${pct('warranty_high','Out-of-warranty share high (%)',target.warranty_high)}
      ${text('evidence','Evidence or assumptions for fitment and warranty',target.evidence,700,true)}`,'Save market estimate'):'<p>Choose a model to enter a market estimate.</p>'))}
    ${panel('quotes','Vendor quotes',table(['Vendor','Quote for','Unit cost (USD)','Minimum order','Lead time','Observed','Evidence'],quotes.map(row=>[
      link(vendorPath+'/'+row.vendor_id,row.vendor),e(row.part_name||'Assembled kit'),money(row.unit_cost),e(row.min_order??'—'),
      row.lead_days===null?'—':e(row.lead_days+' days'),e(row.observed_on),e(row.evidence||'—'),
    ]))+(activeVendors.length?action('quote',`<label>Vendor<select name="vendor" required><option value="">Choose vendor</option>${activeVendors.map(v=>option(v.id,v.name)).join('')}</select></label>
      <label>Quote for<select name="part"><option value="">Complete assembled kit</option>${components.map(row=>option(row.part_id,row.name+' · '+row.part_number)).join('')}</select></label>
      ${numeric('unit_cost','Unit cost (USD)','',0,99999999999.99,0.01,true)}${numeric('min_order','Minimum order','',1)}
      ${numeric('lead_days','Lead time (days)','',0,65535)}${text('observed_on','Quote date',today,10,true,'date')}
      ${text('evidence','Quote reference or terms','',700)}`,'Record quote'):`<p>${link(vendorPath,'Add an active vendor')} to record a quote.</p>`))}
    ${panel('competitors','Competing kit prices',(competitors.length?`<p>Recorded price range <strong>${money(Math.min(...competitors.map(row=>Number(row.amount))))}–${money(Math.max(...competitors.map(row=>Number(row.amount))))}</strong></p>`:'')+table(['Seller','Product','Price (USD)','Observed','Reference'],competitors.map(row=>[
      e(row.seller),e(row.product),money(row.amount),e(row.observed_on),link(row.url,'Listing ↗'),
    ]))+action('competitor',text('seller','Seller','',150,true)+text('product','Comparable kit name or SKU','',150,true)+
      numeric('amount','Price (USD)','',0,99999999999.99,0.01,true)+text('observed_on','Date observed',today,10,true,'date')+
      text('url','HTTPS listing URL','',700,true,'url'),'Record competing price'))}
  </section>`;
}
