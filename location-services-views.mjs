import { validCode } from './account-security.mjs';
import { random } from './auth.mjs';
import { canConfigureServices } from './permissions.mjs';
import { escape as e } from './views.mjs';
import { asRecord, fulfillmentModes, hasLeg, kinds, labels, nextStatus, pricingFor } from './location-services.mjs';

const base=loc=>'/workspace/locations/'+loc.id+'/services';
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const csrf=user=>hidden('csrf',user.csrf);
const link=(path,text)=>`<a href="${e(path)}">${e(text)}</a>`;
const money=(amount,currency)=>amount==null?'Pending':new Intl.NumberFormat('en-US',{style:'currency',currency}).format(Number(amount)/100);
const option=(value,label,selected)=>`<option value="${e(value)}" ${String(value)===String(selected)?'selected':''}>${e(label)}</option>`;
const options=(items,selected)=>Object.entries(items).map(([key,label])=>option(key,label,selected)).join('');
const input=(name,label,value='',attrs='')=>`<label>${label}<input name="${name}" value="${e(value)}" ${attrs}></label>`;
const active=(row)=>`<label class="check-row"><input type="checkbox" name="active" value="1" ${row.active===undefined||row.active?'checked':''}> Active</label>`;
const area=(name,label,value,max)=>`<label>${label}<textarea name="${name}" maxlength="${max}" rows="3">${e(value)}</textarea></label>`;
const moneyField=(name,label,value)=>input(name,label,value,'type="number" min="0" max="1000000" step="0.01"');
const decimal=value=>value==null?'':(Number(value)/100).toFixed(2);
const form=(path,fields,button,user=null)=>`<form class="panel stack" method="post" action="${path}">
  ${user?csrf(user):''}${fields}<button>${button}</button></form>`;
const details=(title,body)=>`<details><summary>${e(title)}</summary>${body}</details>`;
const table=(columns,rows,empty)=>rows.length?`<div class="part-grid"><table><thead><tr>${columns.map(column=>`<th scope="col">${column}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>'<tr>'+row.map((cell,index)=>index===0?`<th scope="row">${cell}</th>`:`<td>${cell}</td>`).join('')+'</tr>').join('')}</tbody></table></div>`:`<p>${empty}</p>`;
const windowOf=row=>`${e(row.route_on)} · ${e(row.window_start.slice(0,5))} to ${e(row.window_end.slice(0,5))} local time`;
const legLabel=leg=>leg==='pickup'?'Pickup':'Delivery';

export function serviceErrorPage(message,back) {
  return `<section class="section narrow"><h1>Check service details</h1><p role="alert">${e(message)}</p>${link(back,'Back to services')}</section>`;
}

export function serviceIntakePage(loc,templates,user=null,data={},error='') {
  const path=user?base(loc)+'/intake':'/services/location/'+loc.services_code;
  const contact=input('customer','Your name',data.customer,'maxlength="150" required autocomplete="name"')+
    input('email','Email for order updates',data.email,'type="email" maxlength="254" required autocomplete="email"')+
    input('phone','Phone (optional)',data.phone,'type="tel" maxlength="40" autocomplete="tel"');
  return `<section class="section narrow">
    ${user?`<p>${link(base(loc),'Services desk')}</p>`:''}
    <h1>Order laundry services</h1><p>${e(loc.name)}</p><p>${e([loc.address_line_1,loc.address_line_2,loc.city,loc.region].filter(Boolean).join(', '))}</p>
    ${templates.length?form(path,`${error?`<p role="alert">${e(error)}</p>`:''}
      ${hidden('submission',validCode(data.submission)?data.submission:random())}
      <label>Service<select name="template" required><option value="">Select a service</option>
        ${templates.map(t=>option(t.id,t.name+' · '+money(t.unit_minor,t.currency)+(t.kind==='wash_fold'?'/lb':'/item')+
          (t.minimum_minor?' · '+money(t.minimum_minor,t.currency)+' minimum':'')+
          (t.pickup_minor?' · Pickup '+money(t.pickup_minor,t.currency):'')+(t.delivery_minor?' · Delivery '+money(t.delivery_minor,t.currency):''),data.template)).join('')}</select></label>
      ${input('items','Estimated item count (dry cleaning)',data.items,'type="number" min="1" max="10000" step="1"')}
      ${contact}
      <label>Pickup and delivery<select name="fulfillment">${options(fulfillmentModes,data.fulfillment||'dropoff')}</select></label>
      ${input('address','Pickup or delivery address',data.address,'maxlength="300" autocomplete="street-address"')}
      <div class="grid two">${input('pickup_date','Requested pickup date',data.pickup_date,'type="date"')}
      ${input('delivery_date','Requested delivery date',data.delivery_date,'type="date"')}</div>
      ${area('notes','Laundry instructions (optional)',data.notes,1000)}
      <p>Pickup and delivery dates are requests. The store confirms the schedule and final price after weighing or counting your order.</p>`,
    'Request service',user):'<p>This location has no services available for online requests.</p>'}
  </section>`;
}

export function serviceTrackingPage(order,stops) {
  const pricing=asRecord(order.pricing);
  return `<section class="section narrow"><h1>Order #${order.id}</h1><p>${e(order.location)} · ${e(pricing.name)}</p>
    <div class="panel"><h2>${e(labels[order.status])}</h2><p>Order total · ${money(order.total_minor,pricing.currency)}</p>
    ${stops.length?`<ul>${stops.map(stop=>`<li>${legLabel(stop.kind)} · ${windowOf(stop)} ${stop.completed_at?' · Completed':''}</li>`).join('')}</ul>`:''}
    <p>Save this link to check your order. Order updates are also sent by email.</p></div></section>`;
}

function cleanerEditor(user,path,row={}) {
  return form(path+'/cleaners',(row.id?hidden('cleaner',row.id):'')+
    input('name','Cleaner name',row.name,'maxlength="150" required')+input('contact','Partner contact',row.contact,'maxlength="254"')+active(row),
  'Save cleaner',user);
}

function templateEditor(user,path,cleaners,row={}) {
  return form(path+'/templates',(row.id?hidden('template',row.id):'')+
    input('name','Template name',row.name,'maxlength="140" required')+
    `<label>Service type<select name="kind">${options(kinds,row.kind||'wash_fold')}</select></label>
      <label>Partner cleaner (dry cleaning)<select name="cleaner"><option value="">Choose cleaner</option>
      ${cleaners.map(c=>option(c.id,c.name+(c.active?'':' (inactive)'),row.cleaner_id)).join('')}</select></label>`+
    moneyField('unit','Price per pound or item',decimal(row.unit_minor))+
    moneyField('minimum','Minimum charge',decimal(row.minimum_minor))+
    moneyField('pickup_fee','Pickup fee',decimal(row.pickup_minor))+moneyField('delivery_fee','Delivery fee',decimal(row.delivery_minor))+
    input('commission','Store commission (%) for dry cleaning',decimal(row.commission_bps)||'0','type="number" min="0" max="100" step="0.01"')+
    active(row),'Save pricing template',user);
}

function profitability(user,path,templates,projection) {
  return `<section class="section" id="profit"><h2>Profitability calculator</h2>
    ${templates.length?form(path+'/profit#profit',`<label>Pricing template<select name="template" required>${templates.map(t=>option(t.id,t.name,projection?.template.id)).join('')}</select></label>
      ${input('units','Order weight (lb) or item count',decimal(projection?.units),'type="number" min="0.01" max="10000" step="0.01" required')}
      <label>Fulfillment<select name="fulfillment">${options(fulfillmentModes,projection?.mode||'dropoff')}</select></label>
      ${moneyField('cost','Store costs per order (labor, supplies and transportation)',decimal(projection?.cost))}
      <p>Dry-cleaning commission is what the store keeps. The balance is payable to the cleaner.</p>`,'Calculate',user):'<p>Add a pricing template to calculate profit per order.</p>'}
    ${projection?`<dl class="finance-pnl panel">
      <div><dt>Order revenue</dt><dd>${money(projection.total,projection.template.currency)}</dd></div>
      <div><dt>Store commission</dt><dd>${money(projection.commission,projection.template.currency)}</dd></div>
      <div><dt>Cleaner payout</dt><dd>${money(projection.cleanerPayout,projection.template.currency)}</dd></div>
      <div><dt>Contribution after store costs</dt><dd>${money(projection.profit,projection.template.currency)}</dd></div>
      <div><dt>Contribution as share of order revenue</dt><dd>${projection.margin===null?'—':e(projection.margin.toFixed(1))+'%'}</dd></div>
    </dl>`:''}</section>`;
}

export function serviceDesk(user,loc,{orders,templates,cleaners,routes,stops,staff,day,projection}) {
  const path=base(loc), manage=canConfigureServices(user);
  return `<section class="section"><p>${link('/workspace#locations','Locations')} · ${link('#dispatch','Dispatch')} · ${link('/workspace/locations/'+loc.id+'/marketplace','Marketplace desk')}</p>
    <div class="section-title"><h1>Services</h1><a class="button" href="${path}/intake">New order</a></div>
    <p>${e(loc.name)}${loc.services_code?' · '+link('/services/location/'+loc.services_code,'Customer order page'):''}</p>
    ${manage?form(path+'/public',hidden('action',loc.services_code?'disable':'enable'),
      loc.services_code?'Disable customer order page':'Enable customer order page',user):''}
    <section class="section"><h2>Order queue</h2>${table(['Order','Customer','Service','Status','Tags','Total'],orders.map(order=>{
      const pricing=asRecord(order.pricing);
      return [link(path+'/orders/'+order.id,'#'+order.id),e(order.customer),e(pricing.name),e(labels[order.status]),e(order.tags),
        money(order.total_minor,pricing.currency)];
    }),'No orders yet.')}</section>
    <section class="section" id="dispatch"><h2>Pickup and delivery routes</h2>
      <form class="panel finance-period" action="${path}#dispatch">${input('day','Dispatch date',day,'type="date" required')}<button>Show routes</button></form>
      ${details('Create route',form(path+'/routes',input('label','Route name','','maxlength="150" required')+
        `<div class="grid two">${input('date','Route date',day,'type="date" required')}${input('start','Window start','','type="time" required')}
        ${input('end','Window end','','type="time" required')}<label>Driver<select name="driver"><option value="">Unassigned</option>
        ${staff.map(person=>option(person.id,person.email)).join('')}</select></label></div>`,'Create route',user))}
      ${routes.length?routes.map(row=>`<article class="panel"><h3>${e(row.label)}</h3><p>${windowOf(row)} · ${e(row.driver||'Unassigned')}</p>
      ${table(['Stop','Order','Customer','Address','Status'],stops.filter(stop=>stop.route_id===row.id).map(stop=>[
        stop.position+' · '+legLabel(stop.kind),link(path+'/orders/'+stop.order_id,'#'+stop.order_id),e(stop.customer),e(stop.address),
        stop.completed_at?'Completed':e(labels[stop.status]),
      ]),'Add stops from an order.')}</article>`).join(''):'<p>No routes for this date.</p>'}
    </section>
    ${manage?`<section class="section" id="cleaners"><h2>Partner cleaners</h2>${details('Add cleaner',cleanerEditor(user,path))}
      ${cleaners.map(row=>details(row.name+(row.active?'':' (inactive)'),cleanerEditor(user,path,row))).join('')}</section>
      <section class="section" id="prices"><h2>Pricing templates</h2>${details('Add pricing template',templateEditor(user,path,cleaners))}
      ${templates.map(row=>details(row.name+(row.active?'':' (inactive)'),templateEditor(user,path,cleaners,row))).join('')}</section>
      ${profitability(user,path,templates,projection)}`:''}</section>`;
}

export function serviceOrderPage(user,loc,order,{events,stops,routes}) {
  if (order.marketplace_managed) return `<section class="section"><h1>Marketplace service order</h1><p>Use the location’s marketplace desk for fulfillment and delivery.</p><p>${link('/workspace/locations/'+loc.id+'/marketplace','Marketplace desk')}</p></section>`;
  const path=base(loc)+'/orders/'+order.id, pricing=asRecord(order.pricing);
  const next=nextStatus[order.status], open=Boolean(next);
  const action=(value,fields,button)=>form(path+'/change',hidden('action',value)+fields,button,user);
  return `<section class="section"><p>${link(base(loc),'Services desk')} · ${link('/service-order/'+order.tracking_code,'Customer tracking page')}</p>
    <h1>Order #${order.id}</h1><p>${e(pricing.name)} · ${e(labels[order.status])} · ${e(order.customer)}</p>
    <p>${e(order.customer_email)} ${e(order.phone)} · ${e(fulfillmentModes[order.fulfillment])}</p>
    ${order.address?`<p>${e(order.address)}</p>`:''}${order.notes?`<p>${e(order.notes)}</p>`:''}
    <p>Total · ${money(order.total_minor,pricing.currency)} ${order.units_hundredths?` · ${e(Number(order.units_hundredths)/100)} ${pricing.kind==='dry_cleaning'?'items':'lb'}`:''}</p>
    <div class="grid two">
      ${action('tags',input('tags','Tags (comma separated)',order.tags,'maxlength="400"'),'Save tags')}
      ${open?action(next,next==='accepted'?input('units',pricing.kind==='dry_cleaning'?'Confirmed item count':'Measured weight (lb)',
        order.requested_items||'',`type="number" min="${pricing.kind==='dry_cleaning'?1:0.01}" max="10000" step="${pricing.kind==='dry_cleaning'?1:0.01}" required`):'',
      'Mark '+labels[next].toLowerCase()):''}
    </div>
    ${open?details('Cancel order',action('canceled','','Cancel order')):''}
    ${order.cleaner_id?`<section class="section"><h2>Dry-cleaner handoff</h2><p>${e(order.cleaner)} · ${e(order.contact)}</p>
      <p>Sent ${e(order.cleaner_sent_at||'pending')} · Returned ${e(order.cleaner_returned_at||'pending')}${order.cleaner_reference?' · '+e(order.cleaner_reference):''}</p>
      ${order.total_minor==null?'':`<p>Store commission ${money(order.commission_minor,pricing.currency)} · Cleaner payout
        ${money(pricingFor(pricing,order.units_hundredths,order.fulfillment).cleanerPayout,pricing.currency)}</p>`}
      ${order.status==='in_progress' && !order.cleaner_returned_at?action(order.cleaner_sent_at?'cleaner_returned':'cleaner_sent',
        input('reference','Handoff reference','',order.cleaner_sent_at?'maxlength="150"':'maxlength="150" required'),
        order.cleaner_sent_at?'Record cleaner return':'Record cleaner handoff'):''}</section>`:''}
    ${order.fulfillment!=='dropoff'?`<section class="section"><h2>Pickup and delivery</h2><div class="grid two">
      ${['pickup','delivery'].filter(leg=>hasLeg(order.fulfillment,leg)).map(leg=>{
        const stop=stops.find(row=>row.kind===leg);
        const requested=leg==='pickup'?order.requested_pickup:order.requested_delivery;
        const fields=hidden('leg',leg);
        const stopForm=(type,extra,label)=>form(path+'/stop',fields+hidden('action',type)+extra,label,user);
        return `<article class="panel"><h3>${legLabel(leg)}</h3><p>Requested ${e(requested)}</p>
        <p>${stop?e(stop.label)+' · '+windowOf(stop)+' · Stop '+e(stop.position)+(stop.completed_at?' · Completed':''):'Awaiting scheduling'}</p>
        ${open && !stop?.completed_at ? (routes.length?stopForm('schedule',`<label>Route<select name="route" required>
           <option value="">Choose route</option>${routes.map(row=>option(row.id,row.label+' · '+row.route_on+' '+row.window_start.slice(0,5),stop?.route_id)).join('')}</select></label>`+
           input('position','Stop position',stop?.position||'', 'type="number" min="1" max="65535" step="1" required'),
           stop?'Reschedule':'Schedule stop'):`<p>${link(base(loc)+'#dispatch','Create a route first')}</p>`) +
           (stop && (leg==='delivery'?order.status==='ready':['received','accepted'].includes(order.status))?stopForm('complete','','Complete stop'):''):''}</article>`;
      }).join('')}</div></section>`:''}
    <section class="section"><h2>Order history</h2><ul>${events.map(row=>`<li>${e(labels[row.event_type])} · ${e(row.occurred_at)} UTC
      ${row.note?' · '+e(row.note):''}</li>`).join('')}</ul></section></section>`;
}
