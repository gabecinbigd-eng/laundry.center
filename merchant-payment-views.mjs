import { customerMcpForm } from './workspace-mcp-access.mjs';
import { random } from './auth.mjs';
import { workspaceWide } from './location-access.mjs';
import { canManageMerchantPayments } from './permissions.mjs';
import { escape as e } from './views.mjs';
import { externalUrl } from './merchant-payment-adapters.mjs';

export const merchantPaymentPath='/workspace/merchant-payments';
export const machinePath='/pay/machine/';
export const invoicePath='/pay/invoice/';
export const money=(minor,code='USD')=>minor==null?'Unknown':e(new Intl.NumberFormat('en-US',{style:'currency',currency:code}).format(Number(minor)/100));
const appearance=value=>e(String(value??'').replaceAll('_',' '));
const field=(name,title,opts='')=>`<label>${title}<input name="${name}" ${opts}></label>`;
export const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const form=(user,path,fields,title)=>`<form class="panel stack" method="post" action="${merchantPaymentPath}/${path}">
  ${hidden('csrf',user.csrf)}${fields}<button>${title}</button></form>`;
const table=(headers,rows)=>rows.length?`<div class="panel part-grid"><table><thead><tr>${headers.map(head=>`<th scope="col">${head}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(value=>`<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<p>No records.</p>';
export const sandboxNotice='<p><strong>Sandbox</strong> · Test payments only. No funds move and this checkout does not start equipment.</p>';

export function publicPaymentPage(result,requested,issue='') {
  const {order,payments,remaining}=result;
  const route=invoicePath+order.public_code;
  const confirmed=payments.reduce((sum,p)=>sum+Number(p.captured_minor),0);
  const refunded=payments.reduce((sum,p)=>sum+Number(p.refunded_minor),0);
  const focus=payments.find(p=>p.id===requested);
  return `<section class="section narrow"><h1>${e(order.label)}</h1>${sandboxNotice}
    ${issue?`<p role="alert">${e(issue)}</p>`:''}
    <p>Order total ${money(order.total_minor)} · Confirmed payments ${money(confirmed)} · Refunds ${money(refunded)}</p>
    ${focus&&focus.status==='checkout'&&externalUrl(focus.checkout_url,'checkout.stripe.com')?
      `<p><a class="button" rel="noreferrer" href="${e(focus.checkout_url)}">Open Stripe test checkout</a></p>`:''}
    ${table(['Payment','Amount','Status','Next step'],payments.map(p=>{
      const url=p.status==='checkout'&&externalUrl(p.checkout_url,'checkout.stripe.com');
      return [e(p.id.slice(0,8)),money(p.amount_minor),appearance(p.status),url?
        `<a href="${e(url)}" rel="noreferrer">Open checkout</a>`:
        p.status==='reserved'||p.status==='processing'?'Awaiting provider confirmation':
        p.status==='exception'?'Contact the store before retrying':'—'];
    }))}
    ${payments.some(p=>['reserved','processing','checkout'].includes(p.status))?`<p><a href="${route}${focus?'?payment='+e(focus.id):''}">Refresh payment status</a></p>`:''}
    ${!order.machine_point_id?customerMcpForm('invoice',order.public_code):''}
    ${!order.machine_point_id&&remaining>=50?`<form class="panel stack" method="post" action="${route}">
      ${hidden('submission',random())}<p>Available to pay ${money(remaining)}. Use a separate checkout for each tender.</p>
      ${field('amount','Amount in cents',`type="number" min="50" max="${remaining}" value="${remaining}" required`)}<button>Reserve test checkout</button>
    </form>`:''}
    </section>`;
}

export function merchantPaymentDashboard(user,{m,api,assets,orders,payments,refunds,settlements,disputes,jobs},issue='') {
  const owner=canManageMerchantPayments(user);
  const unit=value=>value&&value.length>8?e(value.slice(0,8))+'…':e(value);
  const confirmed=payments.reduce((total,p)=>total+Number(p.captured_minor),0);
  return `<section class="section"><p><a href="/workspace">Workspace</a></p><h1>Merchant payments</h1>${sandboxNotice}
    ${issue?`<p role="alert">${e(issue)}</p>`:''}
    <p>${m?'Stripe Connect · Direct merchant settlement · '+appearance(m.status):'No sandbox merchant connected.'}</p>
    ${owner&&api?.capabilities.merchantOnboarding&&!m?form(user,'onboard','','Create sandbox merchant'):''}
    ${owner&&api?.capabilities.merchantOnboarding&&m?.status==='pending'?'<p>Account provisioning is queued. Refresh this page after the payment worker runs.</p>':''}
    ${owner&&api?.capabilities.merchantOnboarding&&m&&['onboarding','restricted'].includes(m.status)?
      form(user,'onboarding-link','','Continue hosted merchant onboarding'):''}
    ${owner&&api?.capabilities.settlements&&m&&m.status!=='pending'?form(user,'reconcile','','Refresh merchant status and reconcile records'):''}
    ${!api?'<p>Sandbox provider access is unavailable.</p>':''}
    ${owner&&m?.status==='ready'&&api?.capabilities.hostedCheckout?`<div class="grid two">
      <details class="panel"><summary>Create machine checkout link</summary>
      ${form(user,'machine',`<label>Machine<select name="asset" required>${assets.map(a=>`<option value="${a.id}">${e(a.name)} · ${e(a.location)}</option>`).join('')}</select></label>`+
        field('amount','Test price in cents','type="number" min="50" max="99999999" required')+
        '<label class="check-row"><input type="checkbox" name="enabled" value="yes" checked> Allow new sandbox checkouts</label>','Save machine checkout')}
      </details><details class="panel"><summary>Create invoice for an existing service order</summary>
      ${form(user,'invoice',field('location','Location ID','type="number" min="1" required')+
        field('service','Service order ID','type="number" min="1" required'),'Create sandbox invoice')}</details></div>`:''}
    <h2>Machine checkout links</h2>
    ${table(['Location','Machine','Test price','Public link'],assets.filter(a=>a.access_code).map(a=>[
      e(a.location),e(a.name),money(a.amount_minor),a.enabled&&owner?`<a href="${machinePath+a.access_code}">Test machine checkout</a> · <a href="${machinePath+a.access_code}/qr.png">Download QR</a>`:a.enabled?'Enabled':'Disabled'
    ]))}
    <h2>Invoices and outstanding balances</h2>
    ${table(['Invoice','Order','Location','Total','Captured','Outstanding','Public link'],orders.map(o=>[
      unit(o.invoice_id),unit(o.id),e(o.location),money(o.total_minor),money(o.confirmed),
      money(Math.max(0,Number(o.total_minor)-Number(o.confirmed))),owner?`<a href="${invoicePath+o.public_code}">Open invoice</a>`:'—'
    ]))}
    <p>Outstanding balance uses confirmed gross payments. Refunds and chargebacks are shown separately.</p>
    <h2>Transactions</h2><p>Captured in this list ${money(confirmed)}. Processing cost remains unknown until reported by the provider.</p>
    ${table(['Payment','Order','Location','Status','Captured','Processing cost','Refunded','Action'],payments.map(p=>[
      unit(p.id),unit(p.order_id),e(p.location),appearance(p.status),money(p.captured_minor),money(p.fee_minor),money(p.refunded_minor),
      owner&&api?.capabilities.refund&&p.status==='captured'&&Number(p.captured_minor)>Number(p.refunded_minor)?
        `<details><summary>Request refund</summary>${form(user,'refund',hidden('payment',p.id)+hidden('location',p.location_id)+hidden('submission',random())+
          field('amount','Refund in cents','type="number" min="1" required'),'Queue test refund')}</details>`:'—'
    ]))}
    <h2>Refunds</h2>${table(['Refund','Payment','Amount','Status'],refunds.map(r=>[unit(r.id),unit(r.payment_id),money(r.amount_minor),appearance(r.status)]))}
    <h2>Chargebacks</h2>${table(['Dispute','Payment','Amount','Status'],disputes.map(r=>[unit(r.id),unit(r.payment_id),money(r.amount_minor),appearance(r.status)]))}
    ${workspaceWide(user)?`<h2>Merchant settlements</h2>
      ${table(['Settlement','Amount','Status','Expected arrival (UTC)','Reconciliation','Charge entries linked'],settlements.map(r=>[
        unit(r.id),money(r.amount_minor,r.currency),appearance(r.status),e(r.arrival_at),
        appearance(r.reconciliation)+(r.reconciled_net_minor==null?'':' · '+money(r.reconciled_net_minor,r.currency)),e(r.matched_payments)
      ]))}
      <h2>Payment exceptions and retry queue</h2>${table(['Operation','Target','Status','Attempts','Next retry (UTC)','Details'],jobs.map(j=>[
        appearance(j.kind),unit(j.target_id),appearance(j.status),e(j.attempts),j.status==='pending'?e(j.next_attempt_at):'—',e(j.last_error??'—')
      ]))}`:'<p>Merchant-wide settlements and retry jobs are available to workspace-wide finance users.</p>'}
    <p>Lists show up to 100 recent records per section. Provider payout refresh covers the last 30 days.</p></section>`;
}
