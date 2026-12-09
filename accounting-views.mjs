import { escape as e } from './views.mjs';
import { accountingDate, categories, dollars, labels, modes, types } from './accounting-model.mjs';
import { csvOptions } from './accounting-csv.mjs';

export const accountingPath='/workspace/accounting';
const root=accountingPath;
const money=value=>value==null?'—':'$'+dollars(Number(value));
const hide=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
const input=(name,label,value='',attrs='')=>`<label>${e(label)}<input name="${name}" value="${e(value)}" ${attrs}></label>`;
const pick=(name,label,values,selected)=>`<label>${e(label)}<select name="${name}">${Object.entries(values).map(([k,v])=>
  `<option value="${e(k)}"${String(selected)===k?' selected':''}>${e(v)}</option>`).join('')}</select></label>`;
const check=(name,label)=>`<label class="check-row"><input type="checkbox" name="${name}" value="yes">${e(label)}</label>`;
const date='type="date"';
const currency='type="number" min="0" step=".01"';
const form=(user,action,body,button)=>`<form method="post" class="panel stack" action="${root}/${action}">${hide('csrf',user.csrf)}${body}<button>${e(button)}</button></form>`;
const details=(title,body)=>`<details class="panel"><summary>${e(title)}</summary>${body}</details>`;
const table=(heads,rows)=>rows.length?`<div class="panel part-grid"><table><thead><tr>${heads.map(head=>`<th scope="col">${e(head)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<p>No records.</p>';
const labelKind=key=>({invoice:'Invoice',sales_receipt:'Sales receipt',payment:'Payment',credit_memo:'Credit memo',
  refund:'Refund receipt',journal:'Journal entry',deposit:'Bank deposit'}[key]??key);
const stateLabel=value=>String(value??'').replaceAll('_',' ');

function salesFields(){
  const lines=Array.from({length:6},(_,i)=>`<fieldset><legend>Sales line ${i+1}</legend><div class="grid two">
    ${pick('code'+i,'Category',{'':'Unused',...categories})}${input('line'+i,'Line amount in USD','',currency)}
    ${input('description'+i,'Description','','maxlength="250"')}${check('taxable'+i,'Taxable line')}</div></fieldset>`).join('');
  return details('Sales lines, discounts, taxes and tips',lines+
    `<div class="grid two">${input('discount','Discount in USD','0',currency)}${input('tax','Recorded sales tax in USD','0',currency)}
    ${input('tip','Recorded tip in USD','0',currency)}${input('due','Due date for invoices','',date)}</div>`);
}
function exportsView(){
  return `<h2>CSV exports</h2><p>Report files can be mapped for other systems. QuickBooks US customer and bank profiles use fixed columns.
    Invoice, payment, sales, processor, reconciliation and journal files are reports for review or a separately validated import tool.</p>
    <form class="panel stack" action="${root}/export.csv">
      ${pick('kind','Record type',Object.fromEntries(Object.entries(csvOptions).map(([key,meta])=>[key,meta.label])))}
      <div class="grid two">${input('from','From','',date)}${input('to','Through',accountingDate(),date)}</div>
      ${pick('delimiter','Delimiter',{comma:'Comma',semicolon:'Semicolon',tab:'Tab'})}
      ${input('columns','Optional report field keys, comma-separated','','maxlength="500"')}
      ${input('headers','Optional column labels, separated by |','','maxlength="1000"')}
      ${check('confirm','For a QuickBooks import file, I checked the US edition and the import feature available for this company.')}
      <button>Download CSV</button>
    </form>
    ${details('Available report fields',table(['Report','Field keys'],Object.values(csvOptions).filter(meta=>!meta.native)
      .map(meta=>[e(meta.label),e(Object.keys(meta.fields).join(', '))]))) }`;
}
export function accountingDashboard(user,data,owner,notice='') {
  const {w,c,m,docs,jobs,reconciliations,customers,merchantInvoices,merchantRefunds,payouts,history,configured}=data;
  const ready=w.mode==='managed'&&w.approved_at&&w.approved_revision===w.mapping_revision&&c?.status==='connected';
  const mapBy=new Map(m.map(row=>[row.code,row]));
  const customersById=Object.fromEntries([['walk-in','Walk-in laundry customer'],...customers.map(row=>[row.id,row.display_name])]);
  const outstanding=docs.filter(d=>d.kind==='invoice').reduce((n,d)=>n+Math.max(0,Number(d.total_minor)-Number(d.applied)),0);
  const paid=docs.filter(d=>d.kind==='invoice'&&Number(d.applied)>=Number(d.total_minor));
  const unapplied=docs.filter(d=>d.kind==='payment'&&!d.invoice_id);
  const jobBy=new Map(jobs.map(j=>[j.document_id,j]));
  const title=notice?`<p role="status">${e(notice)}</p>`:'';
  return `<section class="section"><p><a href="/workspace">Workspace</a></p><h1>Accounting</h1>${title}
    <p>Posting owner · ${e(modes[w.mode])}. QuickBooks company · ${c?e(c.company)+' · '+e(stateLabel(c.status)):'Unconnected'}.</p>
    <p>Managed synchronization targets the Intuit sandbox. Provider-imported statements on this screen use sandbox payment records.</p>
    ${owner?details('Connection and posting ownership',
      (configured?form(user,'connect','','Start QuickBooks sandbox connection'):'<p>Dedicated Intuit sandbox credentials are required to connect.</p>')+
      (c?.status==='connected'?form(user,'disconnect','','Disconnect QuickBooks'):'')+
      form(user,'mode',pick('mode','Who owns accounting postings?',modes,w.mode)+input('managed_from','Managed cutover book date',w.managed_from,date)+
        check('cutover','I verified the cutover date, disabled overlapping native connector postings, and reviewed any earlier records.'),'Save posting ownership')):''}
    <h2>Accounting review</h2>
    <p>Outstanding invoice balance ${money(outstanding)} · Paid invoices ${paid.length} · Unapplied payments ${unapplied.length} ·
      Settlement exceptions ${reconciliations.filter(r=>r.status!=='matched').length} · Failed sync events ${jobs.filter(j=>j.status==='exception').length}</p>
    <p>Totals use the recent records shown below. Payments are local accounting records. Use QuickBooks and the bank statement for final close.</p>
    ${owner?details('Chart of accounts and approval',
      '<p>Use numeric IDs from the connected US sandbox company. Blank entries leave a category unmapped. Saving a mapping invalidates prior approval.</p>'+
      (c?.status==='connected'?`<p><a href="${root}/chart">View QuickBooks accounts, items and tax codes</a></p>`:'')+
      table(['Category','QuickBooks account / tax code','QuickBooks item'],Object.keys(labels).map(key=>[e(labels[key]),
        e(mapBy.get(key)?.account_id??'—'),e(mapBy.get(key)?.item_id??'—')]))+
      form(user,'mapping',pick('code','Category',labels)+input('account_id','QuickBooks account ID or sales tax code ID','','inputmode="numeric"')+
        input('item_id','Existing QuickBooks item ID (optional)','','inputmode="numeric"'),'Save mapping')+
      (c?.status==='connected'?form(user,'approve',hide('revision',w.mapping_revision)+
        check('confirm','I approve these mappings for the selected company and posting window.'),'Validate and approve mappings'):'')+
      `<p>${ready?'Managed mapping approved':'Managed posting is paused'} · revision ${e(w.mapping_revision)}.</p>`+
      (c?.status==='connected'?form(user,'customer',pick('customer','Local customer',customersById)+
        input('remote','Existing QuickBooks customer ID','','inputmode="numeric" required'),'Map existing customer'):'')
    ):''}
    <h2>Prepare accounting records</h2>
    <div class="grid two">
    ${details('Stage a service or machine invoice and its captured payments',form(user,'invoice',
      pick('invoice','Merchant invoice',{'':'Select an invoice',...Object.fromEntries(merchantInvoices.map(row=>[row.id,row.label+' · '+money(row.total_minor)+' · '+row.id.slice(0,8)]))})+
      pick('category','Revenue category',categories)+input('date','Invoice date',accountingDate(),date+' required')+
      input('due','Due date','',date)+check('taxable','Sale line is taxable')+check('delivery_taxable','Delivery line is taxable')+
      check('confirm','I reviewed the source amounts, accounting date and tax treatment.'),'Stage invoice and payments'))}
    ${details('Stage a processor refund',form(user,'refund',
      pick('refund','Succeeded refund',{'':'Select a refund',...Object.fromEntries(merchantRefunds.map(row=>[row.id,money(row.amount_minor)+' · '+row.id.slice(0,8)]))})+
      input('date','Refund date',accountingDate(),date+' required')+check('confirm','I verified the merchant refund and book date.')+
      '<p>Use an explicit sales breakdown for mixed or taxable invoices.</p>'+salesFields(),'Stage refund receipt'))}
    ${details('Stage a manual accounting record',form(user,'manual',
      pick('kind','Record type',{invoice:'Invoice',sales_receipt:'Sales receipt',payment:'Unapplied payment',credit_memo:'Credit memo',refund:'Refund receipt',journal:'Journal entry'})+
      input('source','Stable source reference','','required maxlength="110"')+input('date','Book date',accountingDate(),date+' required')+
      pick('customer','Customer',customersById)+input('amount','Payment or journal amount in USD','',currency)+
      details('Journal account categories',pick('debit','Debit category',labels,'clearing')+pick('credit','Credit category',labels,'tax_liability'))+
      salesFields(),'Stage accounting record'))}
    ${details('Compare a processor settlement with the bank',form(user,'settlement',
      pick('settlement','Paid processor settlement',{'':'Select a settlement',...Object.fromEntries(payouts.map(row=>[row.id,money(row.amount_minor)+' · '+(row.arrival_at?.slice(0,10)??row.id.slice(0,8))]))})+
      input('bank','Actual bank deposit in USD','',currency+' required')+input('bank_date','Bank posting date',accountingDate(),date+' required')+
      input('bank_reference','Unique bank transaction reference','','required maxlength="150"')+
      input('evidence','Bank statement evidence reference','','required maxlength="250"')+
      check('adjustments_confirmed','I verified entries outside charges and refunds as settlement adjustments.')+
      check('stage','Stage the matched deposit and any fees or adjustments.'),'Record reconciliation'))}</div>
    <h2>Invoices, payments and draft entries</h2>
    ${table(['Document','Book date','Amount','Status','Next action'],docs.map(d=>{
      const job=jobBy.get(d.id);
      const condition=d.kind==='invoice'?Number(d.applied)>=Number(d.total_minor)?'Paid in source':'Outstanding '+money(Math.max(0,Number(d.total_minor)-Number(d.applied))):
        d.kind==='payment'&&!d.invoice_id?'Unapplied':'';
      return [e(labelKind(d.kind))+'<small>'+e(d.source_id)+'</small>',e(d.book_date),money(d.total_minor),
        e(condition)+(job?'<small>'+e(stateLabel(job.status))+'</small>':'')+(d.remote_id?'<small>QuickBooks '+e(d.remote_id)+'</small>':''),
        owner&&ready&&!d.remote_id&&!job?form(user,'queue',hide('document',d.id),'Queue for sandbox'):
        owner&&ready&&job?.status==='exception'?details('Review exception',
          form(user,'recover',hide('document',d.id)+input('remote','Matching QuickBooks ID','','inputmode="numeric" required'),'Link verified remote record')+
          (!job.attempts?form(user,'queue',hide('document',d.id),'Requeue with current approval'):'')
        ):'—'];
    }))}
    <h2>Settlement reconciliation</h2>${table(['Settlement','Bank date','Gross','Fees','Refunds','Adjustments','Processor net','Bank deposit','Difference','Result'],
      reconciliations.map(r=>[e(r.settlement_id.slice(0,8)),e(r.bank_date),money(r.gross_minor),money(r.fee_minor),money(r.refund_minor),
        money(r.adjustment_minor),money(r.processor_net_minor),money(r.bank_net_minor),money(Number(r.bank_net_minor)-Number(r.processor_net_minor)),e(stateLabel(r.status))]))}
    <h2>Synchronization events</h2>${table(['Document','State','Attempts','Next retry (UTC)','Exception'],jobs.map(j=>[
      e(j.document_id.slice(0,8)),e(stateLabel(j.status)),e(j.attempts),j.status==='pending'?e(j.next_attempt_at):'—',e(j.last_error??'—')
    ]))}
    ${exportsView()}
    ${details('Accounting audit trail',table(['Date','Action','Record','Actor ID'],history.map(h=>[
      e(h.created_at),e(stateLabel(h.action)),e(h.subject),e(h.actor_id??'Worker')
    ])))}
    </section>`;
}

export function accountingChart(chart) {
  return `<section class="section"><p><a href="${root}">Accounting dashboard</a></p><h1>QuickBooks sandbox chart</h1><p>${e(chart.c.company)}</p>
    <h2>Accounts</h2>${table(['ID','Name','Type','State'],chart.accounts.map(row=>[e(row.Id),e(row.FullyQualifiedName??row.Name),e(row.AccountType),row.Active===false?'Inactive':'Active']))}
    <h2>Items</h2>${table(['ID','Name','Type','Income account'],chart.items.map(row=>[e(row.Id),e(row.Name),e(row.Type),e(row.IncomeAccountRef?.value??'—')]))}
    <h2>Sales tax codes</h2>${table(['ID','Name','State'],chart.taxes.map(row=>[e(row.Id),e(row.Name),row.Active===false?'Inactive':'Active']))}
    </section>`;
}
