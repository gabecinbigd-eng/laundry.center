import { query } from './db.mjs';
import { dateOnly } from './fleet.mjs';
import { accountingError } from './accounting-qbo.mjs';
import { csvText, dollars } from './accounting-model.mjs';

const definitions={
  customers:['Customer records',{id:'Customer ID',display_name:'Name',email:'Email'}],
  invoices:['Invoice records',{id:'Document ID',source_id:'Source reference',book_date:'Invoice date',customer_key:'Customer ID',
    total:'Invoice total',applied:'Payments in LaundroCat',outstanding:'Outstanding'}],
  payments:['Payment records',{id:'Payment ID',source_id:'Source reference',book_date:'Payment date',customer_key:'Customer ID',
    invoice_id:'Applied invoice',total:'Amount'}],
  daily_sales:['Daily sales summaries',{book_date:'Book date',invoiced:'Invoiced sales',receipts:'Sales receipts',credits:'Credit memos',
    refunds:'Refund receipts',net_sales:'Net customer totals'}],
  processor:['Processor transactions · sandbox',{id:'Payment ID',merchant_id:'Merchant ID',order_id:'Order ID',processor_id:'Processor intent',
    day:'Reservation date',status:'Status',gross:'Captured',fee:'Provider fee',refunded:'Refunded'}],
  settlements:['Settlement reconciliation · sandbox',{settlement_id:'Settlement ID',bank_date:'Bank date',bank_reference:'Bank reference',
    gross:'Gross',fee:'Fees',refund:'Refunds',adjustment:'Adjustments',expected:'Expected net',
    processor_net:'Processor net',bank_net:'Bank net',difference:'Bank difference',status:'Status'}],
  journals:['Accounting journal report',{id:'Document ID',book_date:'Book date',source_kind:'Source type',source_id:'Source reference',
    code:'Account category',debit:'Debit',credit:'Credit'}],
  qbo_customers:['QuickBooks Online US customer list · import candidate',{display_name:'Name',email:'Email'}],
  qbo_bank:['QuickBooks Online US bank transaction upload · matched deposits',{date:'Date',description:'Description',bank_net:'Amount'}]
};
export const csvOptions=Object.fromEntries(Object.entries(definitions).map(([key,[label,fields]])=>
  [key,{label,fields,native:key==='qbo_customers'||key==='qbo_bank'}]));
const money=(value)=>value===null||value===undefined?'':dollars(Number(value));
const columns=fields=>Object.entries(fields).map(([key,label])=>({key,label}));
const cap=10001;
const matchDate=(a,b)=>Boolean(dateOnly(a)&&dateOnly(b)&&a<=b);
const dated={invoices:'book_date',payments:'book_date',daily_sales:'book_date',processor:'DATE(t.created_at)',settlements:'bank_date',journals:'book_date',qbo_bank:'bank_date'};
const accounts=(q,org,kind,from,to)=>q(`SELECT id,source_kind,source_id,book_date,customer_key,invoice_id,total_minor,snapshot
  FROM accounting_documents WHERE org_id=? AND kind=? AND book_date BETWEEN ? AND ? ORDER BY book_date,id LIMIT ${cap}`,[org,kind,from,to]);
const parse=value=>typeof value==='string'?JSON.parse(value):value;
const moneyFields=(row,fields)=>({...row,...Object.fromEntries(Object.entries(fields).map(([label,key])=>[label,money(row[key])]))});
export async function accountingCsv(org,options,read=query) {
  const kind=options.kind;
  if (typeof kind!=='string'||!Object.hasOwn(csvOptions,kind)) throw accountingError('Choose a CSV export.');
  const info=csvOptions[kind],fields=info.fields;
  const {from,to}=options;
  if (dated[kind]&&!matchDate(from,to)) throw accountingError('Choose a valid reporting period.');
  const delimiter=options.delimiter==='semicolon'?';':options.delimiter==='tab'?'\t':',';
  let chosen=columns(fields);
  if (info.native) {
    const [w]=await read('SELECT mode FROM accounting_workspaces WHERE org_id=?',[org]);
    if (w&&w.mode!=='csv') throw accountingError('Use report exports while a processor or managed connector owns posting.');
    if (options.confirm!=='yes'||delimiter!==',') throw accountingError('Confirm the QuickBooks US import profile and use comma delimiters.');
  } else if (options.columns) {
    if (typeof options.columns!=='string') throw accountingError('Use a comma-separated list of export field keys.');
    const keys=options.columns.split(',').map(s=>s.trim());
    if (!keys.every(key=>Object.hasOwn(fields,key))||new Set(keys).size!==keys.length) throw accountingError('Unknown or repeated CSV field key.');
    const renames=(typeof options.headers==='string'?options.headers.split('|'):[]).map(s=>s.trim());
    if (renames.length&&(renames.length!==keys.length||renames.some(value=>!value||value.length>100))) {
      throw accountingError('Provide one custom heading per field, separated by |.');
    }
    chosen=keys.map((key,i)=>({key,label:renames[i]??fields[key]}));
  }
  let rows=[];
  if (kind==='customers'||kind==='qbo_customers') {
    rows=await read(`SELECT id,display_name,email FROM merchant_payment_customers WHERE org_id=? AND environment='sandbox'
      ORDER BY display_name,id LIMIT ${cap}`,[org]);
    if (kind==='qbo_customers') {
      const used=new Set();
      for (const row of rows) {
        const normalized=row.display_name.trim().toLowerCase();
        if (!normalized||/[:"]/u.test(row.display_name)||used.has(normalized)) throw accountingError('QuickBooks customer names must be unique and contain no colon or quotation mark.');
        used.add(normalized);
      }
      if (rows.length>1000) throw accountingError('This QuickBooks customer export exceeds 1,000 records.');
    }
  } else if (kind==='invoices') {
    rows=(await read(`SELECT d.id,d.source_id,d.book_date,d.customer_key,d.total_minor,
      COALESCE((SELECT SUM(p.total_minor) FROM accounting_documents p WHERE p.org_id=d.org_id AND p.invoice_id=d.id
        AND p.kind='payment' AND p.book_date<=?),0) applied_minor FROM accounting_documents d
      WHERE d.org_id=? AND d.kind='invoice' AND d.book_date BETWEEN ? AND ? ORDER BY d.book_date,d.id LIMIT ${cap}`,[to,org,from,to]))
      .map(row=>({...moneyFields(row,{total:'total_minor',applied:'applied_minor'}),outstanding:money(Math.max(0,Number(row.total_minor)-Number(row.applied_minor)))}));
  } else if (kind==='payments') {
    rows=(await accounts(read,org,'payment',from,to)).map(row=>moneyFields(row,{total:'total_minor'}));
  } else if (kind==='daily_sales') {
    rows=(await read(`SELECT book_date,
      SUM(IF(kind='invoice',total_minor,0)) invoiced,SUM(IF(kind='sales_receipt',total_minor,0)) receipts,
      SUM(IF(kind='credit_memo',total_minor,0)) credits,SUM(IF(kind='refund',total_minor,0)) refunds
      FROM accounting_documents WHERE org_id=? AND book_date BETWEEN ? AND ? AND kind IN ('invoice','sales_receipt','credit_memo','refund')
      GROUP BY book_date ORDER BY book_date LIMIT ${cap}`,[org,from,to])).map(row=>({
      ...moneyFields(row,{invoiced:'invoiced',receipts:'receipts',credits:'credits',refunds:'refunds'}),
      net_sales:money(Number(row.invoiced)+Number(row.receipts)-Number(row.credits)-Number(row.refunds))
    }));
  } else if (kind==='processor') {
    rows=(await read(`SELECT t.id,t.merchant_id,t.order_id,DATE(t.created_at) day,t.status,t.captured_minor,t.fee_minor,t.refunded_minor,x.external_id processor_id
      FROM merchant_payment_transactions t LEFT JOIN merchant_payment_external_refs x ON x.org_id=t.org_id AND x.merchant_id=t.merchant_id
        AND x.environment=t.environment AND x.entity_kind='payment' AND x.entity_id=t.id AND x.external_kind='intent'
      WHERE t.org_id=? AND t.environment='sandbox' AND DATE(t.created_at) BETWEEN ? AND ?
      ORDER BY t.created_at,t.id LIMIT ${cap}`,[org,from,to])).map(row=>moneyFields(row,{gross:'captured_minor',fee:'fee_minor',refunded:'refunded_minor'}));
  } else if (kind==='settlements'||kind==='qbo_bank') {
    rows=(await read(`SELECT * FROM accounting_reconciliations WHERE org_id=? AND bank_date BETWEEN ? AND ?
      ${kind==='qbo_bank'?"AND status='matched' AND bank_net_minor>0":''} ORDER BY bank_date,id LIMIT ${cap}`,[org,from,to])).map(row=>{
      if (kind==='qbo_bank') return {date:row.bank_date.slice(5,7)+'/'+row.bank_date.slice(8,10)+'/'+row.bank_date.slice(0,4),
        description:'Processor settlement '+row.bank_reference,bank_net:money(row.bank_net_minor)};
      return {...moneyFields(row,{gross:'gross_minor',fee:'fee_minor',refund:'refund_minor',adjustment:'adjustment_minor',
        processor_net:'processor_net_minor',bank_net:'bank_net_minor'}),
      expected:money(Number(row.gross_minor)-Number(row.fee_minor)-Number(row.refund_minor)+Number(row.adjustment_minor)),
      difference:money(Number(row.bank_net_minor)-Number(row.processor_net_minor))};
    });
    if (kind==='qbo_bank'&&rows.length>1000) throw accountingError('Narrow the period to 1,000 bank rows or fewer.');
  } else if (kind==='journals') {
    rows=(await accounts(read,org,'journal',from,to)).flatMap(row=>parse(row.snapshot).lines.map(line=>({
      ...row,code:line.code,debit:line.side==='Debit'?money(line.minor):'',credit:line.side==='Credit'?money(line.minor):''
    })));
  }
  if (rows.length>=cap) throw accountingError('Narrow the reporting period to 10,000 rows or fewer.');
  return {name:'laundrocat-'+kind.replaceAll('_','-')+'.csv',content:csvText(rows,chosen,delimiter)};
}
