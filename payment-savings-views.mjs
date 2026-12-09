import { escape as e } from './views.mjs';
import { activities, assumptions, cards, tierFees } from './public/payment-savings-model.mjs';

export const savingsPath='/payment-savings';
export const requestsPath='/catalog/payments/requests';
const options = values => Object.entries(values).map(([key,text])=>`<option value="${e(key)}">${e(Array.isArray(text)?text[0]:text)}</option>`).join('');
const integer = new Set(['machines','locations','count','authorizations','settlements','refunds','disputes']);
function input(key,slider=false) {
  const [title,value,max]=assumptions[key];
  const min=['locations','count'].includes(key)?1:['sales','ticket'].includes(key)?0.01:0;
  const step=integer.has(key)?'1':slider?'0.01':'0.0001';
  const rangeMax={machines:500,locations:50,sales:250000,ticket:100,markupPercent:5}[key];
  return `<div class="savings-field"><label for="save-${key}">${title}</label>
    <input type="number" id="save-${key}" name="${key}" min="${min}" step="${step}" max="${max}" value="${value}">
    ${slider?`<input type="range" data-field="${key}" aria-label="${title} slider" min="${min}" max="${rangeMax}" step="${step}" value="${value}">`:''}</div>`;
}
const grid = (keys,sliders=[])=>`<div class="savings-fields">${keys.map(key=>input(key,sliders.includes(key))).join('')}</div>`;

export function calculator({embedded,origin}) {
  const iframe=`<iframe src="${origin}${savingsPath}/embed" title="LaundroCat payment savings calculator" width="100%" height="1500" loading="lazy"></iframe>`;
  return `<link rel="stylesheet" href="/payment-savings.css"><script type="module" src="/payment-savings.js"></script>
  <section class="section savings" data-savings>
    <h1>Payment processing savings calculator</h1>
    <p>Compare your current fees with a proposal or a published processor rate. The starting figures are example inputs in USD. Results depend on the rates, transaction mix and contract terms you enter.</p>
    <div class="savings-layout">
      <form class="stack" data-calculator>
        <section class="panel"><h2>Business and card sales</h2>
          <label>Business activity<select name="activity">${options(activities)}</select></label>
          ${grid(['machines','locations','sales'],['machines','locations','sales'])}
          <label>Calculate using<select name="basis"><option value="ticket">Average transaction value</option><option value="count">Monthly transaction count</option></select></label>
          ${grid(['ticket','count'],['ticket'])}
          <label class="check-row"><input type="checkbox" name="distributed"> Use my card and ticket-size mix</label>
          <div data-mix hidden>
            <p>Enter each group as a share of transactions. Shares must total 100%. The calculator weights the ticket sizes by share.</p>
            <div data-mix-rows></div>
            <button type="button" class="button outline" data-add-ticket>Add a card or ticket group</button>
            <template data-ticket-row><div class="savings-ticket">
              <label>Card type<select data-card>${options(cards)}</select></label>
              <label>Share %<input type="number" data-share min="0" max="100" step="0.0001"></label>
              <label>Ticket value in USD<input type="number" data-ticket min="0.01" max="100000" step="0.0001"></label>
              <button type="button" class="button outline" data-remove-ticket>Remove</button>
              <details class="savings-ticket-terms"><summary>Override transaction fees for this group</summary>
                <div class="savings-fields">${Object.entries(tierFees).map(([key,label])=>
                  `<label>${label}<input type="number" data-tier-fee="${key}" min="0" max="100" step="0.0001" placeholder="Use main rate"></label>`).join('')}</div>
              </details>
            </div></template>
          </div>
        </section>
        <section class="panel"><h2>Current processor</h2>${grid(['currentPercent','currentFixed','currentTerminal','currentConnectivity','currentLease','currentGateway','currentOther'])}</section>
        <section class="panel"><h2>Switching costs</h2>
          <p>Termination applies to all switch estimates. Hardware and installation inputs apply to your entered proposal. Published hardware estimates use fees from the provider record.</p>
          ${grid(['hardware','installation','termination'])}</section>
        <section class="panel"><h2>Enter a proposal</h2>
          <label class="check-row"><input type="checkbox" name="manual"> Model a proposed offer</label>
          <div data-manual hidden>
            <label>Proposal source<select name="quoteType"><option value="estimate">What-if estimate</option><option value="quote">Negotiated quotation I received</option></select></label>
            <p>Enter the quote’s base rates before any additional markup. Enter zero for a confirmed waived fee.</p>
            ${grid(['proposedPercent','proposedFixed','markupPercent','markupFixed','proposedTerminal','proposedConnectivity',
              'proposedLease','proposedGateway','proposedOther'],['markupPercent'])}
            <label class="check-row"><input type="checkbox" name="confirmProposal"> I entered the fees and switching costs for this scenario</label>
            <details><summary>LaundroCat revenue assumptions</summary>
              <p>Enter the share of markup that would be payable and estimated servicing costs. Use terms from your proposal.</p>
              <label class="check-row"><input type="checkbox" name="economics"> Include my revenue and servicing assumptions</label>
              ${grid(['retained','servicing'])}</details>
          </div></section>
        <details class="panel"><summary>Provider fee event counts</summary>
          ${grid(['authorizations','settlements','refunds','disputes'])}</details>
      </form>
      <section class="panel savings-results" aria-labelledby="savings-results"><h2 id="savings-results">Estimated costs</h2>
        <p>Benchmarks apply monthly account, gateway and PCI charges per location and assume one setup per location. Verify billing scope in your quote.</p>
        <p role="status" data-savings-status>Calculating…</p><div data-result></div>
        <button class="button outline" type="button" data-proposal disabled>Download proposal PDF</button>
        <p data-pdf-status role="status"></p>
      </section>
    </div>
    ${embedded?`<p><a href="${e(origin+savingsPath)}#better-rate" target="_blank" rel="noopener noreferrer">Request a better rate on LaundroCat</a></p>`:
      `<section class="panel" id="better-rate"><h2>Request a better rate</h2>
      <p>Share your business details to request a review. You can also upload a redacted merchant statement for authorized fee analysis.</p>
      <a class="button" data-lead-link href="${savingsPath}/request">Request a better rate</a></section>
      <details><summary>Embed this calculator</summary><label>Copy this HTML<textarea readonly rows="3">${e(iframe)}</textarea></label></details>`}
    <noscript><p>Enable JavaScript to calculate and download estimates.</p></noscript>
  </section>`;
}

export function leadForm(token,configured,input={},error='') {
  const field=(name,label,type='text',max=180,required=true)=>`<label>${label}<input type="${type}" name="${name}" maxlength="${max}" value="${e(input[name])}" ${required?'required':''}></label>`;
  return `<section class="section narrow"><p><a href="${savingsPath}">Payment savings calculator</a></p><h1>Request a better rate</h1>
   ${error?`<p role="alert">${e(error)}</p>`:''}
   <form class="panel stack" action="${savingsPath}/request" method="post" enctype="multipart/form-data">
    <input type="hidden" name="submission" value="${e(token)}">
    ${field('name','Contact name','text',150)}${field('business','Business name')}${field('email','Business email','email',254)}
    ${field('phone','Phone','tel',40,false)}
    <label>Business activity<select name="activity">${Object.entries(activities).map(([key,[title]])=>
      `<option value="${key}"${key===input.activity?' selected':''}>${title}</option>`).join('')}</select></label>
    ${field('machines','Machines or paid terminals','number')}${field('locations','Locations','number')}
    <label>Estimated monthly card sales in USD<input type="number" name="sales" min="0" step="0.01" max="100000000" required value="${e(input.sales)}"></label>
    ${field('processor','Current processor','text',150)}
    ${configured?`<label>Merchant statement PDF (optional)<input type="file" name="statement" accept="application/pdf"></label>
      <p>Upload one PDF up to 5 MB. Redact account and routing numbers, card numbers, credentials and customer details. The statement is available for authorized review for up to 30 days.</p>`:
      '<p>Statement uploads are currently unavailable. You can still request a review.</p>'}
    <label class="check-row"><input type="checkbox" name="consent" value="yes" required>
      I authorize LaundroCat to contact me about this request and review any statement I provide for processing fees.</label>
    <button>Submit rate request</button>
   </form></section>`;
}

export function adminLeads(user,rows,item) {
  const top=`<p><a href="/catalog/payments">Payment partnerships</a> · <a href="${requestsPath}">Rate requests</a></p>`;
  if (!item) return `<section class="section">${top}<h1>Payment rate requests</h1>${rows.length?`<div class="panel part-grid"><table>
    <thead><tr><th>Business</th><th>Current processor</th><th>Monthly sales</th><th>Status</th><th>Statement</th></tr></thead><tbody>
    ${rows.map(row=>`<tr><th><a href="${requestsPath}/${row.id}">${e(row.business)}</a></th><td>${e(row.current_processor)}</td>
      <td>${e(row.monthly_sales)}</td><td>${e(row.status)}</td><td>${row.statement?'Available':'—'}</td></tr>`).join('')}</tbody></table></div>`:'<p>No requests yet.</p>'}</section>`;
  const path=requestsPath+'/'+item.id;
  const csrf=`<input type="hidden" name="csrf" value="${e(user.csrf)}">`;
  return `<section class="section narrow">${top}<h1>${e(item.business)}</h1>
    <div class="panel"><p>${e(item.name)} · ${e(item.email)} ${item.phone?' · '+e(item.phone):''}</p>
    <p>${e(activities[item.activity]?.[0])} · ${e(item.locations)} locations · ${e(item.machines)} machines or paid terminals</p>
    <p>${e(item.current_processor)} · $${e(item.monthly_sales)} monthly card sales</p><p>Authorized at ${e(item.authorized_at)}</p></div>
    <form class="panel stack" method="post" action="${path}">${csrf}
      <label>Review status<select name="status">${['new','reviewing','contacted','closed'].map(key=>
        `<option${item.status===key?' selected':''}>${key}</option>`).join('')}</select></label><button>Save status</button>
    </form>
    ${item.statement?`<p><a class="button outline" href="${path}/statement">Download authorized statement</a></p>
      <form method="post" action="${path}/statement/remove">${csrf}<button class="outline">Delete statement</button></form>`:'<p>No statement available.</p>'}
  </section>`;
}
