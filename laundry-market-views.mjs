import { customerMcpForm } from './workspace-mcp-access.mjs';
import { random } from './auth.mjs';
import { escape as e } from './views.mjs';
import { fulfillmentModes, kinds, pricingFor } from './location-services.mjs';
import { marketMoney as money, segments, today } from './laundry-market.mjs';

export const marketRoot='/laundry-services';
export const customerRoot='/laundry-request/';
export const trackingRoot='/laundry-tracking/';
export const marketPath=location=>'/workspace/locations/'+location+'/marketplace';
const field=(name,title,value='',attrs='')=>`<label>${e(title)}<input name="${name}" value="${e(value)}" ${attrs}></label>`;
const text=(name,title,value='',max=800)=>`<label>${e(title)}<textarea name="${name}" maxlength="${max}">${e(value)}</textarea></label>`;
const hidden=(name,v)=>`<input type="hidden" name="${name}" value="${e(v)}">`;
const check=(name,label,checked=false)=>`<label class="check-row"><input type="checkbox" name="${name}" value="yes" ${checked?'checked':''}>${e(label)}</label>`;
const select=(name,title,options,selected)=>`<label>${e(title)}<select name="${name}">${Object.entries(options)
  .map(([k,v])=>`<option value="${e(k)}"${String(selected)===k?' selected':''}>${e(v)}</option>`).join('')}</select></label>`;
const form=(path,fields,label,user)=>`<form method="post" action="${path}" class="panel stack">${user?hidden('csrf',user.csrf):''}${fields}<button>${e(label)}</button></form>`;
const block=(title,body)=>`<details class="panel"><summary>${e(title)}</summary>${body}</details>`;
const alert=message=>message?`<p role="alert">${e(message)}</p>`:'';
const human=value=>String(value??'').replaceAll('_',' ');
const dollars=n=>n==null?'':(Number(n)/100).toFixed(2);
const number='type="number" min="0" required';
const amount='type="number" min="0" step=".01" required';
const date='type="date"';
const short='required maxlength="150"';
const track=record=>`<a href="${trackingRoot+record.public_code}">Track ${e(record.occurrence)}</a>`;
const fact=(title,detail)=>detail?`<p><strong>${e(title)}</strong> · ${e(detail)}</p>`:'';
const table=(cols,rows)=>rows.length?`<div class="part-grid"><table><thead><tr>${cols.map(c=>`<th scope="col">${e(c)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(value=>`<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<p>No records yet.</p>';

export function marketDirectory(rows,term='') {
  return `<section class="section"><h1>Find laundry services</h1><p>Request pickup, commercial processing, or overflow capacity from a participating laundry.</p>
  <form class="search" method="get" action="${marketRoot}">${field('q','City, ZIP code, provider, or service',term,'maxlength="100"')}<button>Search</button></form>
  <div class="grid two">${rows.map(p=>`<article class="panel"><h2><a href="${marketRoot}/${e(p.slug)}">${e(p.name)}</a></h2>
    <p>${e(p.city)}, ${e(p.region)} ${e(p.postal_code)}</p><p>${e(p.service_types)}</p><p>${e(p.description.slice(0,250))}</p>
    ${p.rating_count?`<p>${e(p.rating)} / 5 · ${e(p.rating_count)} customer ratings</p>`:''}</article>`).join('')}</div>
  ${!rows.length?'<p>No published providers match this search.</p>':''}</section>`;
}
export function listing(p,origin,{embed=false,user=null,error='',values={}}={}) {
  const page=marketRoot+'/'+p.slug;
  const outsource=Boolean(user);
  const requestFields=hidden('submission',random())+
    select('template','Service',Object.fromEntries(p.templates.map(t=>[t.id,t.name])),values.template)+
    select('segment','Customer type',outsource?{laundry:segments.laundry}:segments,values.segment)+
    field('customer','Contact name',values.customer??'',short)+field('email','Email',values.email??'','type="email" required maxlength="254"')+
    field('business','Business name',values.business??'','maxlength="150"')+field('phone','Phone for pickup or delivery',values.phone??'','type="tel" maxlength="40"')+
    field('units','Estimated pounds or items',values.units??'',amount)+select('fulfillment','Pickup and delivery',fulfillmentModes,values.fulfillment)+
    field('pickup_date','Requested pickup date',values.pickup_date,date)+field('delivery_date','Requested delivery date',values.delivery_date,date)+
    field('address','Pickup or delivery address',values.address??'','maxlength="300"')+
    text('notes','Order requirements',values.notes,1000)+
    '<p>Leave out payment details, medical information and patient identifiers. The provider receives your request. Delivery details are available to authorized drivers when needed.</p>'+
    check('ordinary_laundry','This load contains ordinary laundry with no biohazardous, contaminated or regulated materials.')+
    check('delivery_consent','I authorize sharing necessary stop and contact details for pickup or delivery.');
  return `<section class="section" itemscope itemtype="https://schema.org/LocalBusiness">
  ${!embed?`<p><a href="${marketRoot}">Find laundry services</a></p>`:''}
  <h1 itemprop="name">${e(p.name)}</h1><p itemprop="description">${e(p.description)}</p>
  <p itemprop="address" itemscope itemtype="https://schema.org/PostalAddress"><span itemprop="addressLocality">${e(p.city)}</span>,
  <span itemprop="addressRegion">${e(p.region)}</span> <span itemprop="postalCode">${e(p.postal_code)}</span></p>
  ${fact('Coverage',p.coverage)}${fact('Services',p.service_types)}${fact('Equipment',p.equipment)}
  ${fact('Capacity',p.available_lb+' of '+p.capacity_lb+' lb/day currently available')}
  ${fact('Typical turnaround',p.turnaround_hours+' hours')}${fact('Certifications reported by provider',p.certifications)}
  ${fact('Quality standard',p.quality_standard)}<p>Insurance reviewed. ${p.contracts?'Commercial contracts available.':''}</p>
  ${p.rating_count?`<p>${e(p.rating)} / 5 from ${e(p.rating_count)} completed-order ratings</p>`:''}
  ${table(['Service','Unit price','Minimum','Pickup','Delivery'],p.templates.map(t=>[
    e(t.name),money(t.unit_minor)+(t.kind==='dry_cleaning'?' / item':' / lb'),money(t.minimum_minor),money(t.pickup_minor),money(t.delivery_minor)
  ]))}
  <p>Published prices are starting prices. The provider confirms scope, availability, taxes and delivery charges in a quote.</p>
  ${embed?`<a class="button" href="${e(origin+page)}#quote" target="_blank" rel="noopener noreferrer">Request a quote</a>`:
    `<section id="quote"><h2>${outsource?'Request outsourcing capacity':'Request a quote'}</h2>${alert(error)}
    ${p.templates.length?form(outsource?'/workspace/marketplace/outsource/'+p.slug:page+'/request',requestFields,'Send quote request',user):'<p>No services are accepting quote requests.</p>'}</section>
    ${!outsource?`<p><a href="/workspace/marketplace/outsource/${e(p.slug)}">Request capacity as a laundry operator</a></p>
      ${block('Embed this listing',text('embed','Copy this HTML',`<iframe src="${origin+page}/embed" title="Laundry service listing" width="100%" height="680" loading="lazy"></iframe>`))}`:''}`}
  </section>`;
}
export function publicRequest(r,issue='') {
  const price=r.pricing;
  const actions=r.status==='quoted'&&r.expires_on>=today();
  return `<section class="section narrow"><h1>Your laundry quote request</h1><p>Status · ${e(human(r.status))}</p>${alert(issue)}
  <p>Keep this private link to review your quote and track orders.</p>
  ${price?`<dl><dt>Service</dt><dd>${money(price.service)}</dd><dt>Delivery</dt><dd>${money(price.delivery)}</dd>
    <dt>Tax</dt><dd>${money(price.tax)}</dd><dt>Customer total</dt><dd>${money(price.total)}</dd></dl>
    ${fact('Turnaround',r.turnaround_hours+' hours')}${fact('Quote expires',r.expires_on)}${fact('Terms',r.terms)}
    ${r.contract_id?`<h2>Commercial contract</h2>${fact('Frequency','Every '+r.frequency_days+' days')}${fact('Next occurrence',r.next_run)}
      ${fact('Through',r.end_on)}${fact('Terms',r.contract_terms)}`:''}`:''}
  ${actions?form(customerRoot+r.access_code,r.contract_id?check('contract','I accept the displayed recurring contract terms.'):'','Accept quote'):''}
  ${customerMcpForm('quote',r.access_code,{authorizeBooking:actions&&!r.contract_id})}
  ${r.orders.map(o=>`<p>${track(o)} · ${e(human(o.stage))}</p>`).join('')}
  <p>Payments, when offered, go directly to the service merchant through its authorized payment arrangement.</p></section>`;
}
export function publicTracking(o,code,error='') {
  return `<section class="section narrow"><h1>Track your laundry order</h1>${alert(error)}<p>${e(o.name)} · ${e(o.occurrence)}</p>
  ${fact('Order status',human(o.stage))}${o.verified_units?fact('Verified quantity',o.verified_units/100+(o.kind==='dry_cleaning'?' items':' lb')):''}
  ${table(['Leg','Status','Window start (UTC)','Window end (UTC)'],o.shipments.map(s=>[e(s.leg),e(human(s.state)),e(s.collection_window),e(s.delivery_window)]))}
  ${customerMcpForm('order',code)}
  ${form(trackingRoot+code,hidden('action','complaint')+text('details','Describe the issue'),'Report an issue')}
  ${['delivered','closed'].includes(o.stage)?form(trackingRoot+code,hidden('action','rating')+select('score','Rate the service',{1:'1',2:'2',3:'3',4:'4',5:'5'},5),'Save rating'):''}
  </section>`;
}
function profileForm(user,path,p) {
  return form(path,field('name','Public business name',p?.name,short)+field('slug','Listing URL key',p?.slug,'required maxlength="120"')+
    text('description','Description',p?.description,2000)+text('coverage','Coverage, ZIP codes and restrictions',p?.coverage,500)+
    text('equipment','Available equipment and capabilities',p?.equipment,500)+text('service_types','Services and customer segments',p?.service_types,500)+
    field('capacity_lb','Total daily capacity in pounds',p?.capacity_lb,number)+field('available_lb','Available daily capacity in pounds',p?.available_lb,number)+
    field('turnaround_hours','Typical turnaround in hours',p?.turnaround_hours,number)+text('certifications','Certifications',p?.certifications,500)+
    text('quality_standard','Quality standards and inspection criteria',p?.quality_standard)+
    field('insurance_reference','Private insurance evidence reference',p?.insurance_reference,'required maxlength="180"')+
    field('insurance_until','Insurance expires on',p?.insurance_until,date+' required')+
    check('contracts','Accept commercial contract inquiries',p?.contracts)+check('published','Publish verified listing',p?.published),'Save marketplace profile',user);
}
export function marketDeskView(user,site,{profile:p,requests,orders,templates},error='') {
  const root=marketPath(site.id);
  return `<section class="section"><p><a href="/workspace/locations/${site.id}/services">Location Services</a> · <a href="/workspace/marketplace/outsource">Outsourcing requests</a> · <a href="/workspace/laundry-driver">Driver stops</a></p>
    <h1>Marketplace · ${e(site.name)}</h1>${alert(error)}
    ${p?`<p>Insurance ${p.insurance_verified?'reviewed':'awaiting review'} · expires ${e(p.insurance_until)}. ${p.published?`<a href="${marketRoot}/${e(p.slug)}">Public listing</a>`:'Draft listing.'}</p>`:''}
    ${block(p?'Edit provider profile':'Create provider profile',profileForm(user,root+'/profile',p))}
    <h2>Quote requests</h2>${table(['Buyer','Requested service','Status','Action'],requests.map(r=>{
      const template=templates.find(t=>t.id===r.template_id);
      const suggested=template?pricingFor(template,r.units,r.fulfillment):null;
      const quoteFields=['service','delivery','tax','processing','expense','commission'];
      const labels={service:'Service charged to customer',delivery:'Delivery charged to customer',tax:'Tax charged to customer',
        processing:'Estimated processing and subcontractor cost',expense:'Estimated delivery expense',commission:'Marketplace commission percentage'};
      const defaults={service:suggested?dollars(suggested.total-suggested.transport):'',delivery:dollars(suggested?.transport??0),tax:'0',
        processing:'',expense:'',commission:'0'};
      return [e(r.business||r.customer),e(template?.name??'Archived service')+' · '+e(r.units/100),e(human(r.status)),
        `<a href="${customerRoot+r.access_code}">Open customer quote</a>`+
        block('Request details',fact('Contact',r.customer+' · '+r.email+(r.phone?' · '+r.phone:''))+fact('Segment',segments[r.segment])+
          fact('Location details',r.address)+fact('Pickup / delivery',[r.pickup_date,r.delivery_date].filter(Boolean).join(' / '))+fact('Notes',r.notes))+
        (r.status==='requested'?block('Prepare quote',form(root+'/requests/'+r.id,
          hidden('action','quote')+quoteFields.map(k=>field(k,labels[k],defaults[k],amount)).join('')+
          field('turnaround_hours','Turnaround hours',p.turnaround_hours,number)+field('expires_on','Quote expires on',today(),date+' required')+
          text('terms','Scope, price and weight variance terms')+
          (p.contracts&&r.segment!=='consumer'?block('Offer a recurring commercial contract',
            field('frequency_days','Days between occurrences','','type="number" min="7" max="365"')+
            field('next_run','First recurring date',null,date)+field('end_on','Last contract date',null,date)+text('contract_terms','Contract terms')):''),
          'Save quote',user)):'')+
        (['requested','quoted'].includes(r.status)?form(root+'/requests/'+r.id,hidden('action','decline'),'Decline request',user):'')+
        (r.contract_status==='active'?block('Manage recurring contract',fact('Next date',r.next_run)+
          form(root+'/contracts/'+r.contract_id,hidden('action','generate')+hidden('expected',r.next_run),'Generate next order',user)+
          form(root+'/contracts/'+r.contract_id,hidden('action','end'),'End future bookings',user)):'')];
    }))}
    <h2>Fulfillment orders</h2>${table(['Order','Scheduled','Stage','Service order'],orders.map(o=>[
      `<a href="${root}/orders/${o.id}">Order ${o.id}</a>`,e(o.occurrence),e(human(o.stage)),e(o.service_order_id)
    ]))}</section>`;
}

export function marketOrderView(user,site,record,error='') {
  const {order:o,bags,shipments,events,complaints,price,expense,contribution}=record;
  const root=marketPath(site.id),path=root+'/orders/'+o.id;
  const act=(action,label,fields='')=>form(path,hidden('action',action)+fields,label,user);
  const modes={dropoff:'Store handoff',pickup:'Pickup',delivery:'Delivery',both:'Pickup and delivery'};
  const next={booked:['processing','Begin processing'],rework:['processing','Begin rework'],processing:['inspection','Begin inspection'],
    inspection:['packaged','Confirm packaging'],packaged:['delivered','Finish order']}[o.stage];
  return `<section class="section"><p><a href="${root}">Marketplace desk</a> · <a href="${trackingRoot+o.public_code}">Customer tracking</a></p>
    <h1>Order ${e(o.id)} · ${e(human(o.stage))}</h1>${alert(error)}
    ${fact('Customer',o.customer+' · '+o.email+(o.phone?' · '+o.phone:''))}
    ${fact('Fulfillment',modes[o.fulfillment])}${fact('Address',o.address)}${fact('Processing date',o.occurrence)}
    ${fact('Requested dates',[o.requested_pickup,o.requested_delivery].filter(Boolean).join(' / '))}
    ${fact('Quoted quantity',o.units/100)}${fact('Verified quantity',o.verified_units?o.verified_units/100:'Pending')}
    ${fact('Quality criteria',o.quality_standard)}${fact('Inspection',o.quality_result)}
    <h2>Pricing and contribution</h2><p>Customer total ${money(price.total)} · quoted tax ${money(price.tax)} · modeled commission ${money(price.commission)}
    · modeled merchant revenue before expenses ${money(price.merchant)} · processing cost ${money(price.processing)} · delivery expense ${money(expense)}
    · contribution ${money(contribution)}${price.subtotal?' ('+(contribution/price.subtotal*100).toFixed(1)+'%)':''}</p>
    <p>Quote amounts are fixed. Verify variations against the agreed terms. Commission is a planning figure. Refund requests are handled through the merchant’s payment account.</p>
    <h2>Bag custody</h2>${table(['Bag','Custody','Label'],bags.map(b=>[e(b.code),e(human(b.state)),`<a href="${path}/bags/${e(b.code)}.svg">Download barcode</a>`]))}
    <div class="grid two">${o.stage==='booked'?act('tag','Create bag tag'):''}
    ${bags.length?act('scan','Record bag scan',field('bag','Scanned barcode value','','required maxlength="24"')+
      select('state','New custody step',{collected:'Collected',received:'Received at facility',processing:'In processing',packed:'Packed',outbound:'Outbound',delivered:'Handed to customer'})):''}
    ${o.stage==='booked'?act('verify','Verify weight or item count',field('units','Measured pounds or items',o.verified_units?o.verified_units/100:'',amount)):''}
    ${o.stage==='inspection'?act('quality','Save quality inspection',select('result','Result',{pass:'Pass',fail:'Fail and rework'})+text('note','Inspection details')):''}
    ${next?act(...next):''}</div>
    <h2>Pickup and delivery</h2>
    ${table(['Leg','Provider','Window (UTC)','Status / proof','Actions'],shipments.map(s=>[e(s.leg),e(human(s.provider)),
      e(s.collection_window+' – '+s.delivery_window),e(human(s.state))+(s.proof_reference?'<small>'+e(s.proof_reference)+'</small>':''),
      s.state==='scheduled'?act('collect','Confirm collection',hidden('shipment',s.id))+act('cancel','Cancel leg',hidden('shipment',s.id)):
        s.state==='collected'?act('complete','Record handoff',hidden('shipment',s.id)+field('proof','Proof reference or recipient initials','','required maxlength="500"')):'—'
    ]))}
    ${o.fulfillment!=='dropoff'?block('Schedule or update a delivery leg',act('schedule','Save shipment',
      select('leg','Leg',{pickup:'Pickup',delivery:'Delivery'},o.fulfillment==='delivery'?'delivery':'pickup')+
      select('provider','Provider',{internal:'Internal driver',independent:'Independent courier',external_manual:'Third-party manual booking'})+
      field('driver','Internal driver user ID','','type="number" min="1"')+field('courier','Independent or third-party courier name')+
      field('insurance','Courier insurance evidence reference')+field('insurance_until','Courier insurance expires','',date)+
      field('reference','Third-party booking reference')+field('start','Start (UTC)','','type="datetime-local" required')+
      field('end','End (UTC)','','type="datetime-local" required')+field('expense','Provider expense in USD','0',amount))):''}
    <h2>Complaints and recovery</h2>
    ${complaints.map(c=>block('Complaint '+c.id+' · '+human(c.status),'<p>'+e(c.details)+'</p>'+fact('Resolution',c.resolution)+
      act('complaint','Save resolution',hidden('complaint',c.id)+select('status','Resolution state',
        {investigating:'Investigating',rework:'Approve rework',refund_requested:'Request a merchant refund',resolved:'Resolved'},c.status)+
      text('note','Resolution and payment reference',c.resolution)+field('refund','Refund requested in USD',dollars(c.refund_minor),'type="number" min="0" step=".01"')))).join('')||'<p>No complaints.</p>'}
    ${complaints.some(c=>c.status==='rework')&&o.stage==='delivered'?act('rework_cycle','Start a rework cycle',check('received','All bags have been returned to the facility.')):''}
    <h2>Chain of custody</h2>${table(['Recorded','Event','Actor ID','Bag','Note'],events.map(row=>[
      e(row.created_at),e(human(row.action)),e(row.actor_id??'Customer'),e(row.code||'—'),e(row.note)]))}
    </section>`;
}
export function driverView(user,rows,error='') {
  return `<section class="section"><h1>Assigned driver stops</h1>${alert(error)}
    ${rows.map(s=>`<article class="panel"><h2>${e(s.provider)} · ${e(s.leg)}</h2><p>${e(s.collection_window)} – ${e(s.delivery_window)} UTC</p>
      ${fact('Customer address',s.address)}${fact('Contact',s.customer+' · '+s.phone)}
      ${s.state==='scheduled'?form('/workspace/laundry-driver/'+s.id,hidden('action','collect'),'Confirm all bags collected',user):
        form('/workspace/laundry-driver/'+s.id,hidden('action','complete')+field('proof','Recipient initials or authorized proof reference','','required maxlength="500"'),'Record completed handoff',user)}</article>`).join('')||'<p>No active assigned stops.</p>'}</section>`;
}
export function buyerView(rows) {
  return `<section class="section"><p><a href="${marketRoot}">Find another provider</a></p><h1>My outsourcing requests</h1>
  ${table(['Provider','Status','Request'],rows.map(r=>[e(r.provider),e(human(r.status)),`<a href="${customerRoot+r.access_code}">View request</a>`]))}</section>`;
}
export function insuranceView(user,rows,error='') {
  return `<section class="section"><p><a href="/catalog/admin">Catalog administration</a></p><h1>Marketplace insurance review</h1>${alert(error)}
   ${table(['Business','Private evidence reference','Expires','Status','Review'],rows.map(p=>[
     e(p.name),e(p.insurance_reference),e(p.insurance_until),p.insurance_verified?'Reviewed':'Awaiting review',
     form('/catalog/marketplace-insurance/'+p.id,hidden('reference',p.insurance_reference)+hidden('until',p.insurance_until)+
       select('approval','Review result',{approve:'Verify after reviewing evidence',revoke:'Revoke approval'}),'Save insurance review',user)
   ]))}</section>`;
}

export function mcpAccessView(user,key='') {
  return `<section class="section narrow"><h1>Marketplace MCP access</h1>
   <p>The key can find public providers and submit quote requests as your workspace. It cannot book orders, see other customer records or make payments. Creating a key replaces your existing key.</p>
   ${key?`<p>This key is shown once and expires in 30 days.</p><label>Marketplace MCP key<input value="${e(key)}" readonly></label>`:''}
   ${form('/workspace/marketplace/mcp',hidden('action','create'),'Create marketplace MCP key',user)}
   ${form('/workspace/marketplace/mcp',hidden('action','revoke'),'Revoke marketplace MCP key',user)}</section>`;
}
