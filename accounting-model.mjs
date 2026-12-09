import { accountingError, qboId } from './accounting-qbo.mjs';
import { dateOnly } from './fleet.mjs';

export const categories={
  washers:'Self-service washers',dryers:'Self-service dryers',vending:'Vending sales',wash_fold:'Wash, dry and fold',
  commercial:'Commercial laundry',delivery:'Delivery services',repair:'Equipment repair',parts:'Replacement parts',
  maintenance:'Maintenance subscriptions',residuals:'Payment processing residuals',commission:'Marketplace commissions'
};
export const controls={
  clearing:['Processor clearing',['Bank','Other Current Asset']],bank:['Settlement bank',['Bank']],
  fees:['Processing fee expense',['Expense','Other Expense']],adjustments:['Settlement adjustments',['Expense','Other Expense','Other Income','Income']],
  tax_liability:['Sales tax liability',['Other Current Liability']],tips:['Tips liability',['Other Current Liability']],
  discount:['Discount account',['Income','Other Income','Expense']],tax_code:['QuickBooks US sales tax code',[]]
};
export const labels={...categories,...Object.fromEntries(Object.entries(controls).map(([key,[label]])=>[key,label]))};
export const types={invoice:'Invoice',sales_receipt:'SalesReceipt',payment:'Payment',credit_memo:'CreditMemo',
  refund:'RefundReceipt',journal:'JournalEntry',deposit:'Deposit'};
export const modes={csv:'CSV and reporting only',native:'Processor’s native connector',managed:'LaundroCat-managed QuickBooks sandbox'};
const salesKinds=new Set(['invoice','sales_receipt','credit_memo','refund']);
const isMoney=n=>Number.isSafeInteger(n)&&n>=0&&n<=999999999;
const ref=value=>({value:String(value)});
const amount=minor=>Number(minor)/100;
const account=(maps,code)=>{
  const id=qboId(maps[code]?.account_id);
  if (!id) throw accountingError('Missing approved account for '+(labels[code]??code)+'.');
  return ref(id);
};
const item=(maps,code)=>{
  const id=qboId(maps[code]?.item_id);
  if (!id) throw accountingError('Missing approved item for '+(labels[code]??code)+'.');
  return ref(id);
};
export function accountingDate(date=new Date()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(date);
}
export const parseCents=value=>{
  if (typeof value!=='string'||!/^\d{1,7}(\.\d{1,2})?$/.test(value)) return null;
  const [whole,part='']=value.split('.');
  return Number(whole)*100+Number(part.padEnd(2,'0'));
};
export const dollars=minor=>Number(minor/100).toFixed(2);
export function reconcile({gross,fees,refunds,adjustments,processor,bank,classified}) {
  if (![gross,fees,refunds,processor,bank].every(isMoney)||!Number.isSafeInteger(adjustments)||Math.abs(adjustments)>999999999) {
    throw accountingError('Invalid settlement amounts.');
  }
  const expected=gross-fees-refunds+adjustments;
  return {expected,processorDifference:processor-expected,bankDifference:bank-processor,
    status:!classified?'unclassified':expected===processor&&processor===bank?'matched':'difference'};
}

export function readLines(raw) {
  if (!Array.isArray(raw)||raw.length<1||raw.length>50) throw accountingError('Provide one to fifty sales lines.');
  return raw.map(line=>{
    const code=line?.code,minor=parseCents(line?.amount),description=typeof line?.description==='string'?line.description.trim():'';
    if (typeof code!=='string'||!Object.hasOwn(categories,code)||!minor||description.length>250) throw accountingError('Check the category and amount on each sales line.');
    return {code,minor,description,taxable:line.taxable===true};
  });
}
export function salesTotal(snapshot) {
  const {lines,discount=0,tip=0,tax=0}=snapshot;
  if (!Array.isArray(lines)||lines.length===0||!lines.every(l=>Object.hasOwn(categories,l.code)&&isMoney(l.minor)&&l.minor>0)||
    ![discount,tip,tax].every(isMoney)) throw accountingError('Sales components are incomplete.');
  const subtotal=lines.reduce((n,l)=>n+l.minor,0);
  const total=subtotal-discount+tip+tax;
  if (!isMoney(total)||total<=0||discount>subtotal||tax>0&&!lines.some(l=>l.taxable)) throw accountingError('Check sales, tax and discount totals.');
  return total;
}
export const isSalesDocument=kind=>salesKinds.has(kind);

export function validateMaps(rows,accounts,items,taxCodes) {
  const get=(records,id)=>records.find(row=>String(row.Id)===id&&row.Active!==false);
  if (!rows.clearing?.account_id||!rows.bank?.account_id||!rows.fees?.account_id) throw accountingError('Map clearing, bank and fee accounts before approval.');
  if (rows.clearing.account_id===rows.bank.account_id) throw accountingError('Clearing and settlement bank must be different accounts.');
  for (const [code,row] of Object.entries(rows)) {
    if (!Object.hasOwn(labels,code)) throw accountingError('Unrecognized account mapping.');
    if (code==='tax_code') {
      if (row.account_id&&!get(taxCodes,row.account_id)) throw accountingError('Sales tax code is inactive or unavailable.');
      continue;
    }
    const expected=Object.hasOwn(categories,code)?['Income','Other Income']:controls[code][1];
    if (row.account_id&&!expected.includes(get(accounts,row.account_id)?.AccountType)) throw accountingError('Incorrect QuickBooks account type for '+labels[code]+'.');
    if (row.item_id) {
      const qbItem=get(items,row.item_id);
      if ((!Object.hasOwn(categories,code)&&code!=='tips')||!qbItem||!row.account_id||
        String(qbItem.IncomeAccountRef?.value)!==row.account_id) throw accountingError('Item is inactive or uses a different account for '+labels[code]+'.');
    }
  }
}
export function qboPayload(doc,snapshot,maps,{customer,invoice,number}) {
  const kind=doc.kind;
  if (!Object.hasOwn(types,kind)||!dateOnly(doc.book_date)||!isMoney(Number(doc.total_minor))) throw accountingError('Invalid accounting document.');
  const money=amount(Number(doc.total_minor));
  const base={TxnDate:doc.book_date,PrivateNote:'LaundroCat '+number};
  if (kind==='journal') {
    const lines=snapshot.lines;
    if (!Array.isArray(lines)||lines.length<2||!lines.every(l=>isMoney(l.minor)&&l.minor>0&&['Debit','Credit'].includes(l.side))) {
      throw accountingError('Journal requires valid debit and credit lines.');
    }
    const debit=lines.filter(l=>l.side==='Debit').reduce((n,l)=>n+l.minor,0);
    const credit=lines.filter(l=>l.side==='Credit').reduce((n,l)=>n+l.minor,0);
    if (debit!==credit||debit!==Number(doc.total_minor)) throw accountingError('Journal debits and credits must match.');
    return {...base,DocNumber:number,Line:lines.map(l=>({Amount:amount(l.minor),DetailType:'JournalEntryLineDetail',
      JournalEntryLineDetail:{PostingType:l.side,AccountRef:account(maps,l.code)}}))};
  }
  if (kind==='deposit') return {...base,DepositToAccountRef:account(maps,'bank'),
    Line:[{Amount:money,DetailType:'DepositLineDetail',DepositLineDetail:{AccountRef:account(maps,'clearing')}}]};
  if (!qboId(customer)) throw accountingError('Map or synchronize the customer first.');
  if (kind==='payment') {
    if (invoice&&!qboId(invoice)) throw accountingError('Invalid linked invoice.');
    return {...base,CustomerRef:ref(customer),PaymentRefNum:number,DepositToAccountRef:account(maps,'clearing'),TotalAmt:money,
      ...(invoice?{Line:[{Amount:money,LinkedTxn:[{TxnId:invoice,TxnType:'Invoice'}]}]}:{})};
  }
  if (salesTotal(snapshot)!==Number(doc.total_minor)) throw accountingError('Sales lines do not match the recorded total.');
  const details=snapshot.lines.map(l=>({Amount:amount(l.minor),DetailType:'SalesItemLineDetail',
    ...(l.description?{Description:l.description}:{}),
    SalesItemLineDetail:{ItemRef:item(maps,l.code),Qty:1,UnitPrice:amount(l.minor),TaxCodeRef:ref(l.taxable?'TAX':'NON')}}));
  if (snapshot.tip) details.push({Amount:amount(snapshot.tip),DetailType:'SalesItemLineDetail',
    SalesItemLineDetail:{ItemRef:item(maps,'tips'),Qty:1,UnitPrice:amount(snapshot.tip),TaxCodeRef:ref('NON')}});
  if (snapshot.discount) details.push({Amount:amount(snapshot.discount),DetailType:'DiscountLineDetail',
    DiscountLineDetail:{PercentBased:false,DiscountAccountRef:account(maps,'discount')}});
  const tax=snapshot.tax||0;
  if (snapshot.lines.some(l=>l.taxable)&&!qboId(maps.tax_code?.account_id)) throw accountingError('Map and approve the US sales tax code.');
  return {...base,DocNumber:number,CustomerRef:ref(customer),Line:details,
    ...(kind==='sales_receipt'||kind==='refund'?{DepositToAccountRef:account(maps,'clearing')}:{}),
    ...(kind==='invoice'&&snapshot.due?{DueDate:snapshot.due}:{}),
    ...(snapshot.lines.some(l=>l.taxable)?{TxnTaxDetail:{TxnTaxCodeRef:ref(maps.tax_code.account_id),TotalTax:amount(tax)}}:{})};
}

export function safeCsvCell(value) {
  let str=String(value??'');
  // Preserve numeric debits and credits while neutralizing text that spreadsheet apps evaluate as formulas.
  if (/^[\s\uFEFF]*[=+@-]/.test(str)&&!(typeof value==='number'||/^-?\d+(?:\.\d+)?$/.test(str))) str="'"+str;
  return '"'+str.replaceAll('"','""')+'"';
}
export function csvText(rows,columns,delimiter=',') {
  if (![',',';','\t'].includes(delimiter)||!columns.length) throw accountingError('Choose valid CSV columns and delimiter.');
  return [columns.map(col=>safeCsvCell(col.label)),...rows.map(row=>columns.map(col=>safeCsvCell(row[col.key])))]
    .map(row=>row.join(delimiter)).join('\r\n')+'\r\n';
}
