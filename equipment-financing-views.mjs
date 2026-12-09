import { workspaceWide } from './location-access.mjs';
import { escape as e } from './views.mjs';
import { financeLink } from './financing-directory.mjs';
import { financeScenario, fromJson, loanStages, nextLoanStage, stageFields, stageLabel } from './equipment-financing.mjs';

const root = '/workspace/equipment-financing';
const operatorPath = '/catalog/equipment-financing';
const money = (value,currency) => value==null?'Not available':new Intl.NumberFormat('en-US',{style:'currency',currency}).format(value/100);
const hidden = (name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const csrf = user=>hidden('csrf',user.csrf);
const option = (value,label,selected)=>`<option value="${e(value)}" ${value===selected?'selected':''}>${e(label)}</option>`;
const options = (rows,selected)=>rows.map(row=>option(row.id,row.name,selected)).join('');
const recordedReferences = {lender_reference:'Lender application reference',purchase_order:'Supplier PO or order reference',
  delivery_reference:'Delivery confirmation',funding_reference:'Funding confirmation'};

export function financingError(message) {
  return `<section class="section narrow"><h1>Check equipment financing</h1><p role="alert">${e(message)}</p>
    <a href="${root}">Equipment financing</a></section>`;
}

function scenarioInputs(scenario={}) {
  const amount = name=>scenario[name]==null?'':(scenario[name]/100).toFixed(2);
  const number = (name,label,value,min,max,step,required=false)=>`<label>${label}<input type="number" name="${name}" value="${e(value)}"
    min="${min}" max="${max}" step="${step}" ${required?'required':''}></label>`;
  return `<div class="grid two">
    ${number('equipment','Equipment cost',amount('equipment'),0.01,999999999.99,0.01,true)}
    ${number('down','Cash down payment',amount('down'),0,999999999.99,0.01)}
    ${number('months','Term in months',scenario.months,1,360,1,true)}
    ${number('rate','Quoted annual interest rate (%)',scenario.rate,0,100,0.0001)}
    ${number('revenue','Added monthly revenue',amount('revenue'),0,999999999.99,0.01)}
    ${number('operating','Added monthly operating costs',amount('operating'),0,999999999.99,0.01)}
    </div><p>Leave the rate blank until you have a quote. Enter 0 only for a quoted 0% rate.</p>`;
}

function results(scenario,currency) {
  const result = financeScenario(scenario);
  return `<section class="panel"><h2>What-if results</h2><dl class="finance-pnl">
    <div><dt>Financed principal</dt><dd>${money(result.principal,currency)}</dd></div>
    <div><dt>Monthly payment</dt><dd>${money(result.payment,currency)}</dd></div>
    <div><dt>Total modeled interest</dt><dd>${money(result.totalInterest,currency)}</dd></div>
    <div><dt>Added monthly operating contribution</dt><dd>${money(result.margin,currency)}</dd></div>
    <div><dt>Added monthly cash after debt</dt><dd>${money(result.afterDebt,currency)}</dd></div>
    <div><dt>Simple equipment payback</dt><dd>${result.payback===null?'No positive operating contribution':result.payback.toFixed(1)+' months'}</dd></div>
    </dl><p>Payback divides equipment cost by added monthly revenue less added operating costs. Payments assume fixed-rate monthly amortization and exclude fees.</p></section>`;
}

export function loanCalculator(user,locations,selected,scenario=null) {
  return `<section class="section narrow"><p><a href="${root}">Equipment financing</a></p><h1>Equipment financing calculator</h1>
    <form class="panel stack" method="post" action="${root}/calculator">${csrf(user)}
      <label>Location and currency<select name="location" required>${options(locations.map(loc=>({...loc,name:loc.name+' · '+loc.finance_currency})),selected?.id)}</select></label>
      ${scenarioInputs(scenario||{})}<button>Calculate</button></form>
    ${scenario && selected?results(scenario,selected.finance_currency):''}</section>`;
}

export function loanList(user,{rows,locations=[],lenders=[],selected,stage='',operator=false}) {
  return `<section class="section"><p><a href="/workspace#locations">Locations</a>${user.is_admin?
    ` · <a href="${operator?root:operatorPath}">${operator?'My workspace':'Operator pipeline'}</a> · <a href="/catalog/financing">Financing partners</a>`:''}</p>
    <h1>${operator?'Equipment financing operator':'Equipment financing'}</h1>
    ${operator?`<form class="panel finance-period"><label>Stage<select name="stage"><option value="">All stages</option>
      ${loanStages.map(value=>option(value,stageLabel(value),stage)).join('')}</select></label><button>Filter</button></form>`:
    `<p><a class="button outline" href="${root}/calculator${selected?'?location='+selected:''}">What-if calculator</a></p>
      <details ${selected?'open':''}><summary>New application draft</summary>
        ${locations.length && lenders.length?`<form class="panel stack" method="post" action="${root}">${csrf(user)}
        <label>Location<select name="location" required>${options(locations.map(loc=>({...loc,name:loc.name+' · '+loc.finance_currency})),selected)}</select></label>
        <label>Lender<select name="lender" required><option value="">Select a lender</option>${options(lenders)}</select></label>
        <label>Equipment purchase name<input name="title" maxlength="160" required></label>
        ${scenarioInputs()}<button>Create draft</button></form>`:'<p>A registered location and a financing partner are needed to create a draft.</p>'}</details>`}
    <h2>Applications</h2>
    ${rows.length?`<div class="part-grid"><table><thead><tr><th scope="col">Application</th><th scope="col">Location</th>
      <th scope="col">Lender</th><th scope="col">Stage</th><th scope="col">Modeled principal</th></tr></thead><tbody>
      ${rows.map(loan=>`<tr><th scope="row"><a href="${root}/${loan.id}">${e(loan.title)}</a></th>
      <td>${operator?e(loan.organization)+' · ':''}${e(loan.location)}</td><td>${e(loan.lender)}</td>
      <td>${stageLabel(loan.stage)}</td><td>${money(financeScenario(fromJson(loan.scenario)).principal,loan.currency)}</td></tr>`).join('')}
      </tbody></table></div>`:'<p>No applications in this view.</p>'}</section>`;
}

const feeOptions = {kind:{referral:'Referral',origination:'Origination'},payer:{lender:'Lender',borrower:'Borrower',supplier:'Supplier',other:'Other'},
  status:{proposed:'Proposed',agreed:'Agreed',paid:'Paid',void:'Void'}};
const feeSelect = (name,selected,statuses)=>`<select name="${name}" required>${Object.entries(feeOptions[name])
  .filter(([value])=>!statuses || statuses.includes(value)).map(([value,label])=>option(value,label,selected)).join('')}</select>`;

function feeTable(user,loan,fees,path) {
  return `<section class="section"><h2>Recorded fees</h2>
    ${fees.length?`<div class="part-grid"><table><thead><tr><th scope="col">Fee</th><th scope="col">Payer</th><th scope="col">Amount</th>
      <th scope="col">Status</th><th scope="col">Reference</th></tr></thead><tbody>
      ${fees.map(fee=>`<tr><th scope="row">${feeOptions.kind[fee.kind]}</th><td>${feeOptions.payer[fee.payer]}</td><td>${money(fee.amount_minor,loan.currency)}</td>
      <td>${feeOptions.status[fee.status]}</td><td>${e(fee.reference)}
      ${user.is_admin && ['proposed','agreed'].includes(fee.status)?`<details><summary>Reconcile</summary>
        <form class="stack" method="post" action="${path}/fees">${csrf(user)}${hidden('fee',fee.id)}${hidden('kind',fee.kind)}${hidden('payer',fee.payer)}
        ${hidden('amount',(Number(fee.amount_minor)/100).toFixed(2))}<label>Status ${feeSelect('status',fee.status,['agreed','paid','void'])}</label>
        <label>Reference<input name="reference" maxlength="150" value="${e(fee.reference)}"></label><button>Save status</button></form></details>`:''}</td></tr>`).join('')}
      </tbody></table></div>`:'<p>No fees recorded for this view.</p>'}
    ${user.is_admin?`<details><summary>Record a fee</summary><form class="panel stack" method="post" action="${path}/fees">${csrf(user)}
      <label>Fee type ${feeSelect('kind')}</label><label>Payer ${feeSelect('payer')}</label>
      <label>Amount (${e(loan.currency)})<input type="number" name="amount" min="0.01" step="0.01" max="999999999.99" required></label>
      <label>Status ${feeSelect('status','proposed',['proposed','agreed','paid'])}</label>
      <label>Agreement or payment reference<input name="reference" maxlength="150"></label>
      <button>Record fee</button></form></details>`:''}</section>`;
}

export function loanDetail(user,loan,{location,lender,events,fees,quotes,partners}) {
  const path = root+'/'+loan.id;
  const scenario = fromJson(loan.scenario);
  const next = nextLoanStage(loan.stage);
  const providerUrl = financeLink(lender.application_url);
  const currentQuote = quotes.find(quote=>quote.id===loan.supplier_quote_id);
  return `<section class="section"><p><a href="${root}">Equipment financing</a>${user.is_admin?` · <a href="${operatorPath}">Operator pipeline</a>`:''}</p>
    <h1>${e(loan.title)}</h1><p>${e(location.name)} · ${e(lender.name)} · ${e(loan.currency)} · ${stageLabel(loan.stage)}</p>
    <p><a class="button" href="${path}/packet.pdf">Download financing packet</a>
      ${providerUrl?`<a class="button outline" href="${e(providerUrl)}" rel="noreferrer">Open lender application</a>`:''}</p>
    ${results(scenario,loan.currency)}
    ${loan.stage==='draft'?`<details><summary>Edit draft assumptions</summary><form class="panel stack" action="${path}/scenario" method="post">
      ${csrf(user)}<label>Lender<select name="lender" required>${options(partners,loan.lender_id)}</select></label>
      ${scenarioInputs(scenario)}<button>Save draft</button></form></details>`:''}
    <section class="section"><h2>Supplier fulfillment</h2>
      <p>${currentQuote?`Quote request #${currentQuote.id} · ${e(currentQuote.name)} · ${e(currentQuote.status)}`:'No supplier quote linked.'}
      ${workspaceWide(user)?` · <a href="${user.is_admin?'/catalog/suppliers':'/workspace/supplier-cart'}">Supplier workflow</a>`:''}</p>
      <p>The operator records the external purchase order and delivery confirmation here. The supplier sandbox is separate from actual fulfillment.</p>
      ${workspaceWide(user) && ['draft','submitted','approved'].includes(loan.stage)?`<form class="panel stack" method="post" action="${path}/quote">${csrf(user)}
        <label>Workspace supplier quote<select name="quote"><option value="">No dropship quote</option>
        ${quotes.map(q=>option(q.id,'#'+q.id+' · '+q.name+' · '+q.status,loan.supplier_quote_id)).join('')}</select></label>
        <button>Save quote link</button></form>`:''}
    </section>
    <section class="section"><h2>Application stages</h2>
      ${next && (user.is_admin || next==='submitted')?`<form class="panel stack" method="post" action="${path}/stage">${csrf(user)}${hidden('stage',next)}
        ${next==='submitted'?'<p>Record submission after applying with the lender. This action updates LaundroCat.</p>':''}
        ${stageFields[next]?`<label>${recordedReferences[stageFields[next]]}<input name="reference" maxlength="150" required></label>`:''}
        <label>Stage note<textarea name="note" maxlength="1000"></textarea></label><button>Mark ${next}</button></form>`:''}
      <ol>${events.map(event=>`<li>${stageLabel(event.stage)} · ${e(event.occurred_at)} UTC
        ${event.reference?' · '+e(event.reference):''}${event.note?`<small>${e(event.note)}</small>`:''}</li>`).join('')}</ol>
    </section>
    ${feeTable(user,loan,fees,path)}</section>`;
}
