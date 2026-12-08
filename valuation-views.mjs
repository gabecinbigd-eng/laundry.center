import { escape } from './views.mjs';
import { defaults, inputs, expenseFields } from './valuation.mjs';

const path='/workspace/valuation';
const display=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
export const cash=value=>display.format(value);
export const sbaTerms='https://www.sba.gov/partners/lenders/7a-loan-program/terms-conditions-eligibility';
export const sbaPolicy='https://www.sba.gov/document/sop-50-10-lender-development-company-loan-programs';
export const primeSource='https://fred.stlouisfed.org/series/DPRIME';
const hidden=(key,value)=>`<input type="hidden" name="${key}" value="${escape(value)}">`;
const line=(label,value)=>`<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`;
const opt=(key,label,value)=>`<option value="${key}" ${key===value?'selected':''}>${label}</option>`;
const fields=(values,keys)=>keys.map(key=>`<label>${inputs[key]}<input type="number" name="${key}" min="0" step="any" value="${escape(values[key])}"></label>`).join('');
const numeric=(name,value,placeholder)=>`<input type="number" name="${name}" min="0" step="any" placeholder="${placeholder}" value="${escape(value)}" aria-label="${placeholder}">`;
const equipmentRow=(row={})=>`<div class="valuator-row" data-valuation-row>
  <label>Machine or group<input type="text" name="equipmentName" maxlength="120" value="${escape(row.name)}"></label>
  <label>Quantity${numeric('quantity',row.quantity??1,'Quantity')}</label>
  <label>Resale value per unit${numeric('resale',row.resale,'Resale value')}</label>
  <label>Condition %${numeric('condition',row.condition??100,'Condition percent')}</label>
  <label>Immediate repairs per unit${numeric('repair',row.repair,'Repair cost')}</label>
  <button type="button" class="outline" data-remove-row>Remove</button>
  ${row.reference?`<small class="valuation-reference">${escape(row.reference)}</small>`:''}
</div>`;
const expansionRow=(row={})=>`<div class="valuator-row" data-valuation-row>
  <label>Service<input name="serviceName" maxlength="120" placeholder="e.g. pickup and delivery" value="${escape(row.name)}"></label>
  <label>Launch date<input name="startDate" type="date" value="${escape(row.start)}"></label>
  <label>Monthly revenue${numeric('serviceRevenue',row.revenue,'Monthly revenue')}</label>
  <label>Monthly operating cost${numeric('serviceCost',row.cost,'Monthly operating cost')}</label>
  <label>One-time startup cost${numeric('startupCost',row.startup,'Startup cost')}</label>
  <button type="button" class="outline" data-remove-row>Remove</button>
</div>`;
function section(title,content){
  return `<fieldset class="panel valuation-section"><legend>${title}</legend>${content}</fieldset>`;
}
function summary(r,location){
  if (!r) return '';
  const result=(name,value)=>`<div><dt>${name}</dt><dd>${value}</dd></div>`;
  const table=`<div class="part-grid" tabindex="0" aria-label="Twelve-month cash flow"><table><thead><tr>${['Month','Sales','New service sales','Expenses','Debt service','Expansion startup','Taxes & reserves','Net cash','Ending cash','Sales needed'].map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead>
    <tbody>${r.months.map(row=>`<tr><th scope="row">${row.start.slice(0,7)}</th>${[row.revenue,row.addRevenue,row.expenses,row.debt,row.startup,row.tax+row.reserve,row.net,row.cash,row.needed].map(value=>`<td>${cash(value)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  return `<section class="section" id="results"><h2>Valuation and cash flow</h2><p><a class="button" href="${path}/${location.id}/report.pdf">Download PDF report</a></p>
    <dl class="grid three valuation-results">
      ${result('Estimated offer range',cash(r.low)+' – '+cash(r.high))}
      ${result('Price modeled',cash(r.offer))}
      ${result('Annual operating profit',cash(r.annualProfit))}
      ${result('Property value',cash(r.propertyValue))}
      ${result('Condition-adjusted equipment value',cash(r.equipmentValue))}
      ${result('Immediate repair budget',cash(r.repairs))}
      ${result('Estimated cash at closing',cash(r.cashAtClose))}
      ${result('Monthly debt service',cash(r.debt))}
      ${result('Year-one net cash',cash(r.annual.net))}
    </dl><div class="grid two"><article class="panel"><h3>Cash and financing</h3><dl>
      ${line('SBA equity contribution',cash(r.sbaEquity))}
      ${line('Equipment down payment',cash(r.equipmentEquity))}
      ${line('SBA loan and payment',cash(r.sbaPrincipal)+' · '+cash(r.sbaPayment)+'/mo')}
      ${line('Equipment loan and payment',cash(r.equipmentPrincipal)+' · '+cash(r.equipmentPayment)+'/mo')}
      ${line('SBA APR used',r.apr.toFixed(2)+'%')}
      ${line('Variable SBA ceiling at entered base',r.sbaPrincipal?r.maximumApr.toFixed(2)+'%':'—')}
      </dl></article><article class="panel"><h3>Revenue and coverage</h3><dl>
      ${line('Turn-based core sales estimate',cash(r.monthlyTurns))}
      ${line('Month-one sales needed',cash(r.months[0].needed))}
      ${line('Property cash flow added monthly',cash(r.propertyIncome))}
      ${line('Projected debt service coverage',r.coverage===null?'—':r.coverage.toFixed(2)+'×')}
      </dl></article></div>
    ${r.warnings.length?`<ul>${r.warnings.map(w=>`<li>${escape(w)}</li>`).join('')}</ul>`:''}
    <h3>12-month cash-flow projection</h3><p>Sales needed includes the entered cash surplus target. When real estate is included, net property income contributes to cash flow separately from store sales.</p>${table}</section>`;
}

export function valuationPage(user,locations,location,values,result,errors=[]){
  const selector=`<form class="search" action="${path}"><label>Location <select name="location">${locations.map(row=>opt(row.id,escape(row.name),location?.id)).join('')}</select></label><button>Open location</button></form>`;
  if (!location) return '<section class="section"><h1>Business valuator</h1><p>Add a location before starting a valuation.</p><a href="/workspace/locations/new">Add location</a></section>';
  const v={...defaults,...values};
  return `<script src="/valuation.js" defer></script><section class="section">
  <p><a href="/workspace#locations">Workspace locations</a></p><h1>Business valuator</h1>${selector}
  ${errors.length?`<ul role="alert">${errors.map(error=>`<li>${escape(error)}</li>`).join('')}</ul>`:''}
  ${summary(result,location)}
  <form class="valuation-form" method="post" action="${path}/${location.id}">${hidden('csrf',user.csrf)}
  ${section('Net profit questionnaire',`<p>Enter normalized monthly operating amounts in USD. Use market rent if you are also valuing the property. Enter income taxes and capital reserves under cash flow.</p>
    <div class="valuation-fields"><label>Revenue basis<select name="method">${opt('records','Documented cash and card sales',v.method)}${opt('turns','Paid machine turns × vend price',v.method)}</select></label>
    ${fields(v,['recordedRevenue','otherRevenue','days','washers','washerTurns','washerPrice','dryers','dryerTurns','dryerPrice'])}</div>
    <p>Use collections and payment reports to substantiate recorded cash and card sales. Enter service sales separately and exclude them from recorded machine sales.</p>
    <div class="valuation-fields">${fields(v,[...Object.keys(expenseFields),'variableRate'])}</div>`)}
  ${section('Offer range and real estate',`<div class="valuation-fields">${fields(v,['lowMultiple','highMultiple','offer','propertyNoi','capRate','propertyOverride'])}
     <label class="valuation-check"><input type="checkbox" name="includeProperty" value="1" ${v.includeProperty?'checked':''}> Include real estate</label></div>
     <p>Property value uses annual property net operating income divided by the cap rate unless an override is entered. Leave the modeled purchase price blank to use the midpoint.</p>`)}
  ${section('Equipment value and condition',`<div class="valuation-fields"><label>Equipment in offer<select name="equipmentMode">
    ${opt('embedded','Already included in the earnings multiple',v.equipmentMode)}
    ${opt('separate','Add equipment value separately',v.equipmentMode)}
    ${opt('excluded','Exclude from the acquisition',v.equipmentMode)}</select></label>
    ${fields(v,['equipmentFactor'])}<label class="valuation-check"><input type="checkbox" name="deductRepairs" value="1" ${v.deductRepairs?'checked':''}> Reduce the offer range by immediate repairs</label></div>
    <p>Enter resale value in good condition and adjust it for wear. Enter repair costs per unit. Historical purchase prices are shown for reference when available.</p>
    <div id="equipment-inputs">${(v.equipment?.length?v.equipment:[{}]).map(equipmentRow).join('')}</div>
    <template id="equipment-template">${equipmentRow()}</template><button type="button" class="outline" data-add-row="equipment">Add equipment</button>`)}
  ${section('SBA 7(a) and equipment financing',`<p>Rate, equity and term fields are editable estimates. The prefilled rates and terms are examples. Enter your lender’s quote or the applicable base rate plus spread. Confirm allowable uses, equity, fees, and loan structure with the lender.</p>
    <div class="valuation-fields">${fields(v,['sbaDown','prime','spread','quotedRate','sbaYears','equipmentLoanBudget','equipmentDown','equipmentRate','equipmentYears','fees'])}</div>
    <p>Separate equipment financing is carved out of the modeled purchase price. <a href="${sbaTerms}">SBA 7(a) rate limits</a> · <a href="${sbaPolicy}">SBA lending policies</a> · <a href="${primeSource}">Bank prime rate</a></p>`)}
  ${section('Cash flow and service expansion',`<div class="valuation-fields"><label>First projection month<input type="month" name="startMonth" value="${escape(v.startMonth?.slice(0,7))}" required></label>
    ${fields(v,['workingCapital','monthlyReserve','monthlyTax','cashTarget'])}</div>
    <p>Launch revenue and operating costs are prorated for the first month. One-time startup costs are included in the launch month. For services operating before the projection, enter their recurring amounts here or in the existing business figures.</p>
    <div id="expansion-inputs">${(v.expansions?.length?v.expansions:[{}]).map(expansionRow).join('')}</div>
    <template id="expansion-template">${expansionRow()}</template><button type="button" class="outline" data-add-row="expansion">Add service expansion</button>
    <label class="valuation-notes">Revenue sources and assumptions<textarea name="notes" maxlength="1800">${escape(v.notes)}</textarea></label>`)}
  <button>Calculate and save</button></form></section>`;
}
