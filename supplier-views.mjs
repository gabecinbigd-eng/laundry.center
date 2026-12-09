import { workspaceWide } from './location-access.mjs';
import { canOperate, canConfigureFinance, canManageGroupPurchases } from './permissions.mjs';
import { escape } from './views.mjs';
import { random } from './auth.mjs';
import { categories, supplierCapabilities } from './dropship.mjs';

const e=escape;
const root='/catalog/suppliers';
const link=(url,label)=>`<a href="${e(url)}">${e(label)}</a>`;
const price=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=value=>value==null?'Unknown':price.format(value/100);
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const csrf=user=>hidden('csrf',user.csrf);
const select=(key,label,items,current,placeholder='Choose')=>`<label>${label}<select name="${key}">${placeholder?`<option value="">${placeholder}</option>`:''}
  ${items.map(([value,name])=>`<option value="${e(value)}" ${String(value)===String(current)?'selected':''}>${e(name)}</option>`).join('')}</select></label>`;
const input=(key,label,value='',type='text',required=false)=>`<label>${label}<input name="${key}" type="${type}" value="${e(value)}" ${required?'required':''}
  ${type==='number'?'step="any"':''}></label>`;
const flag=(key,label,value)=>`<label class="check"><input type="checkbox" name="${key}" value="1" ${value?'checked':''}> ${label}</label>`;
const area=(key,label,value='')=>`<label>${label}<textarea name="${key}">${e(value)}</textarea></label>`;
const details=(label,html)=>`<details class="part-system"><summary><strong>${e(label)}</strong></summary><div class="panel">${html}</div></details>`;
const table=(head,rows)=>rows.length?`<div class="part-grid" tabindex="0"><table><thead><tr>${head.map(label=>'<th scope="col">'+label+'</th>').join('')}</tr></thead>
  <tbody>${rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`:'<p>No records yet.</p>';
const form=(user,path,action,body,label)=>`<form class="stack" method="post" action="${path}">${csrf(user)}${hidden('action',action)}${body}<button>${label}</button></form>`;
const nav=()=>`<p>${link('/catalog','Catalog')} · ${link('/catalog/vendors','Vendor directory')} · ${link(root,'Supplier drop-ship')} · ${link('/catalog/group-purchases','Group purchasing')}</p>`;
const services=[['parcel','Parcel'],['pallet','Pallet freight'],['unknown','Unknown']];
const choice=(name)=>name==='pallet'?'Pallet freight':name==='parcel'?'Parcel':'Unknown';
const transport=[['manual','Manual quote'],['feed','Scheduled feed'],['edi','EDI feed'],['api','API pending']];
const iso=value=>value?value.replace(' ','T')+'Z':'';
export const errorPage=(message,back)=>`<section class="section"><h1>Check supplier information</h1><p role="alert">${e(message)}</p>${link(back,'Back')}</section>`;
const shipOptions=(current={},unknown=false)=>input('postal','Destination ZIP',current.postal,'text',true)+input('quantity','Quantity',current.quantity??1,'number',true)+
  select('service','Fulfillment service',unknown?services:services.slice(0,2),current.service,'')+
  flag('liftgate','Liftgate required',current.liftgate==='1')+flag('appointment','Delivery appointment',current.appointment==='1')+
  flag('dock','Receiving dock available',current.dock==='1');

export function dashboard(user,{vendors,products,requests,orders,claims}){
  const onboarded=vendors.filter(row=>row.vendor_id).map(row=>[row.id,row.name]);
  return `<section class="section"><h1>Supplier drop-ship</h1>${nav()}
    <p>Catalog offers are separate from owned inventory. Live vendor orders are disabled.</p>
    <h2>Products and offer setup</h2>${table(['Catalog part','Type','Customer visibility',''],products.map(p=>[
      e(p.part_number+' · '+p.name),e(categories[p.category]),p.enabled&&p.published?'Enabled':'Unpublished preview',
      link(root+'/parts/'+p.id,'Manage offers')+' · '+link('/catalog/parts/'+p.id+'/offers','Compare offers'),
    ]))}
    <h2>Supplier onboarding</h2>${vendors.map(v=>details(v.name+(v.vendor_id?' · '+v.transport:''),
      form(user,root,'connection',hidden('vendor',v.id)+select('transport','Intake method',transport,v.transport||'manual','')+
        input('customer_name','Customer-facing name',v.customer_name)+input('docs_url','Technical documentation link',v.docs_url,'url')+
        input('secret_ref','Server secret reference name',v.secret_ref)+area('provisioning_status','Provisioning and policy blockers',v.provisioning_status)+
        (v.transport?`<p>Supported intake: ${e(supplierCapabilities[v.transport].join(', ')||'Waiting for vendor API contract')}</p>`:''),'Save supplier setup'))).join('')}
    ${details('Register a fulfillment warehouse',form(user,root,'warehouse',select('vendor','Supplier',onboarded)+
      input('warehouse_code','Supplier warehouse code','', 'text',true)+input('postal_code','Warehouse ZIP')+
      input('latitude','Actual warehouse latitude','','number')+input('longitude','Actual warehouse longitude','','number')+
      input('evidence_url','Warehouse evidence URL','','url',true),'Save warehouse'))}
    ${details('Import normalized feed or EDI',form(user,root,'ingest',select('vendor','Supplier',onboarded)+area('envelope','Normalized supplier JSON'),'Import batch'))}
    <h2>Customer quote requests</h2>${requests.length?requests.map(r=>details('#'+r.id+' · '+r.part_number+' · '+r.status,
      `<p>${e(r.organization+' · '+r.email+' · '+r.postal_code+' · Qty '+r.quantity+' · '+choice(r.service))}</p>
       <p>${e(r.accessorials[0]==='1'?'Liftgate requested. ':'')}${e(r.accessorials[1]==='1'?'Appointment requested. ':'')}${e(r.accessorials[2]==='1'?'Receiving dock available.':'')}</p>
       <p>${e(r.serial_number||'')} ${e(r.notes)}</p>
       ${r.financing_id?`<p>${link('/workspace/equipment-financing/'+r.financing_id,'Financing application')} · ${e(r.financing_stage)}${r.financing_order?' · PO '+e(r.financing_order):''}${r.financing_delivery?' · Delivery '+e(r.financing_delivery):''}</p>`:''}`+
      form(user,root,'reply',hidden('request',r.id)+select('status','Status',['requested','reviewing','quoted','closed'].map(s=>[s,s]),r.status,'')+
        area('response','Customer-facing response',r.response),'Save quote response'))).join(''):'<p>No quote requests.</p>'}
    <h2>Supplier fitment claims to review</h2>${table(['OEM number','Supplier','Model','Claim reference'],claims.map(c=>[e(c.part_number),e(c.vendor),e(c.model_number),e(c.reference)]))}
    <h2>Sandbox orders</h2>
    <p>The fixture uses simulated pricing, freight, acknowledgments, tracking, and returns. Resubmitting the same reference reuses its original order.</p>
    ${form(user,root,'sandbox',select('vendor','Supplier to simulate',onboarded)+input('request_key','Sandbox request key',random(),'text',true),'Submit simulated order')}
    ${table(['Vendor','Status','Acknowledgment','Tracking','Return',''],orders.map(o=>[
      e(o.vendor),e(o.status),e(o.vendor_reference||'—'),e(o.tracking||'—'),e(o.return_reference||'—'),
      o.vendor_reference?.startsWith('SIM-')?
        form(user,root,'tracking',hidden('order',o.id),'Simulate tracking')+form(user,root,'returns',hidden('order',o.id),'Simulate return'):
        o.status==='needs_reconcile'||o.status==='submitting'?form(user,root,'reconcile',hidden('order',o.id),'Reconcile'):'',
    ]))}
  </section>`;
}
export function partEditor(user,{part,vendors,warehouses,offers}){
  const path=root+'/parts/'+part.id;
  const vendorOptions=vendors.map(v=>[v.id,v.name]);
  const offerFields=(o={})=>select('vendor','Supplier',vendorOptions,o.vendor_id)+input('supplier_sku','Internal supplier SKU',o.supplier_sku,'text',true)+
    select('warehouse_id','Actual fulfillment warehouse',warehouses.map(w=>[w.id,w.vendor+' · '+w.warehouse_code+(w.postal_code?' · '+w.postal_code:'')]),o.warehouse_id,'Unknown')+
    input('reference_price','Public reference price (USD)',o.reference_price,'number')+input('reference_url','Reference source URL',o.reference_url,'url')+
    input('dealer_cost','Internal dealer cost (USD)',o.dealer_cost,'number')+input('customer_price','Customer sale price (USD)',o.customer_price,'number')+
    input('stock_qty','Verified warehouse stock',o.stock_qty,'number')+input('handling_days','Handling days',o.handling_days,'number')+
    input('checked_at','Stock checked at (UTC ISO timestamp)',iso(o.checked_at))+select('service','Service',services,o.service||'unknown','')+
    flag('enabled','Enable customer offer',o.enabled);
  return `<section class="section"><h1>Drop-ship offers for ${e(part.part_number)}</h1>${nav()}
    <p>${e(part.brand+' · '+part.name)}</p>
    ${form(user,path,'part',select('category','Product type',Object.entries(categories),part.category)+input('marketing_sku','Marketing SKU',part.marketing_sku)+
      flag('enabled','Enable this drop-ship product when catalog part is published',part.enabled),'Save product')}
    ${part.category?`<p>${link('/catalog/parts/'+part.id+'/offers','Preview comparison')}</p>
      ${details('Add supplier offer',form(user,path,'offer',offerFields(),'Save offer'))}
      ${offers.map(o=>details(o.supplier_sku+' · '+(vendors.find(v=>v.id===o.vendor_id)?.name||'Supplier'),form(user,path,'offer',offerFields(o),'Save offer'))).join('')}
      ${offers.length?details('Record a destination freight quote',form(user,path,'freight',
        select('offer','Supplier offer',offers.map(o=>[o.id,o.supplier_sku+' · '+(vendors.find(v=>v.id===o.vendor_id)?.name||'Supplier')]))+
        shipOptions({service:'pallet',postal:'75860'})+
        input('freight','Freight amount (USD)','','number')+input('arrival_from','Earliest estimated arrival','','date')+
        input('arrival_to','Latest estimated arrival','','date')+input('checked_at','Checked at (UTC ISO timestamp)')+
        input('expires_at','Expires at (UTC ISO timestamp)')+input('quotation_ref','Supplier quote reference','','text',true),'Record freight quote')):''}
      `:'<p>Save the product type before adding offers.</p>'}
  </section>`;
}
export function offerPage(user,part,fields,models,{offers,fitment}){
  const path='/catalog/parts/'+part.id+'/offers', preview=user.is_admin&&(!part.published||!part.enabled);
  const copy=Object.entries(fields).filter(([name])=>['postal','quantity','service','liftgate','appointment','dock','model','serial'].includes(name))
    .map(([name,value])=>hidden(name,value)).join('');
  const checked=o=>o.checked?e(o.checked)+' UTC'+(o.stale?' · stale':''):'Never confirmed';
  return `<section class="section"><h1>Compare supplier offers</h1>
    <p>${e(part.brand+' '+part.part_number+' · '+part.name)}${part.marketing_sku?' · '+e(part.marketing_sku):''}</p>
    ${preview?`<p><strong>Unpublished admin preview</strong> · ${link(root+'/parts/'+part.id,'Manage offers')}</p>`:''}
    ${workspaceWide(user)?`<p>${link('/workspace/supplier-cart','Supplier cart and quotes')}</p>`:''}
    <form class="stack panel" action="${path}">${shipOptions(fields)}
      ${select('model','Equipment model',models.map(row=>[row.id,row.brand+' '+row.model_number]),fields.model,'Fitment needs review')}
      ${input('serial','Machine serial number',fields.serial)}<button>Compare by ZIP</button></form>
    <p>${e(fitment.note)}</p>
    ${table(['Supplier','Unit price','Availability','Last checked','Ship-from distance','Handling','Estimated arrival','Freight','Delivered total',''],offers.map(o=>[
      e(o.label)+'<small>'+e(choice(o.service))+'</small>'+(user.is_admin?`<small>Supplier SKU ${e(o.sku)} · Dealer cost ${usd(o.dealer)}</small>
        <small>Reference price ${usd(o.reference)} ${o.referenceChecked?'· '+e(o.referenceChecked):''} ${o.referenceUrl?link(o.referenceUrl,'Source ↗'):''}</small>`:''),
      usd(o.price),e(o.stock),checked(o),o.distance==null?'Unknown':e(o.distance+' mi straight line'),
      o.handling==null?'Unknown':e(o.handling+' days'),o.arrival?e(o.arrival.join(' to ')):'Unknown',
      usd(o.shipping),usd(o.total),canOperate(user) && workspaceWide(user)?form(user,path,o.canCart?'cart':'quote',copy+hidden('offer',o.id),o.canCart?'Add to cart':'Request a Quote'):'',
    ]))}
    <p>Delivered totals are before tax. Availability and freight are checked for the selected ZIP, shipment options and quantity.</p>
    ${canOperate(user) && workspaceWide(user)?details('Request a part or freight quote',form(user,path,'quote',copy+area('notes','Equipment configuration or receiving details'),'Request a Quote')):''}
  </section>`;
}
export function cartPage(user,items,requests){
  const total=items.length&&items.every(row=>row.offer?.canCart)?items.reduce((sum,row)=>sum+row.offer.total,0):null;
  return `<section class="section"><h1>Supplier cart and quotes</h1><p>${link('/catalog/parts','Browse catalog parts')}${canManageGroupPurchases(user)?' · '+link('/workspace/group-purchases','Group purchasing'):''}</p>
    ${table(['Part','Quantity','Destination','Unit price','Freight','Delivered total',''],items.map(row=>[
      link('/catalog/parts/'+row.part_id+'/offers',row.part_number+' · '+row.name),e(row.quantity),e(row.postal_code),
      usd(row.offer?.price),usd(row.offer?.shipping),row.offer?.canCart?usd(row.offer.total):'Needs a fresh quote',
      canOperate(user) && workspaceWide(user)?form(user,'/workspace/supplier-cart','remove',hidden('line',row.id),'Remove'):'',
    ]))}
    ${total!=null?`<p>Delivered total before tax <strong>${usd(total)}</strong></p>`:''}
    <p>Supplier checkout is pending vendor approval.</p>
    <h2>Quote requests</h2>${table(['Part','ZIP','Quantity','Status','Supplier desk response'],requests.map(r=>[
      e(r.part_number+' · '+r.name),e(r.postal_code),e(r.quantity),e(r.status),e(r.response||'Pending review')+(r.financing_id&&canConfigureFinance(user)?' · '+link('/workspace/equipment-financing/'+r.financing_id,'Financing application'):''),
    ]))}
  </section>`;
}
