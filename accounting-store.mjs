import { randomUUID } from 'node:crypto';
import { digest, random } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { dateOnly } from './fleet.mjs';
import { accountingError, authorizeQbo, openQbo, qboId, sealQbo } from './accounting-qbo.mjs';
import { accountingDate, categories, controls, isSalesDocument, labels, modes, parseCents, qboPayload,
  readLines, reconcile, salesTotal, types } from './accounting-model.mjs';

const dbq=(db,sql,params=[])=>query(sql,params,db);
const first=async(db,sql,params)=>(await dbq(db,sql,params))[0];
const stable=value=>typeof value==='string'&&/^[a-zA-Z0-9_.:-]{1,110}$/.test(value);
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/.test(value);
const snapshot=value=>typeof value==='string'?JSON.parse(value):value;
const boundText=(value,max)=>typeof value==='string'&&value.trim().length<=max?value.trim():'';
const requestKey=(realm,type,id)=>'lc'+digest(realm+':'+type+':'+id).slice(0,46);
const docNumber=(realm,type,id)=>'LC'+digest(realm+':'+type+':'+id).slice(0,18);
const sqlDate=value=>new Date(value).toISOString().slice(0,19).replace('T',' ');
const centsFromDb=value=>Number(value);
const connection=(db,org,lock=false)=>first(db,'SELECT * FROM accounting_qbo_connections WHERE org_id=?'+(lock?' FOR UPDATE':''),[org]);
async function settings(db,org,lock=false) {
  if (lock) await dbq(db,'INSERT INTO accounting_workspaces(org_id) VALUES(?) ON DUPLICATE KEY UPDATE org_id=org_id',[org]);
  return await first(db,'SELECT * FROM accounting_workspaces WHERE org_id=?'+(lock?' FOR UPDATE':''),[org])??{mode:'csv'};
}
const audit=(db,org,actor,action,subject,detail={})=>dbq(db,
  'INSERT INTO accounting_audit(org_id,actor_id,action,subject,detail) VALUES(?,?,?,?,?)',[org,actor,action,subject,JSON.stringify(detail)]);
const maps=async(db,org)=>Object.fromEntries((await dbq(db,'SELECT * FROM accounting_account_mappings WHERE org_id=?',[org])).map(row=>[row.code,row]));
const remote=async(db,org,realm,kind,local)=>(await first(db,`SELECT remote_id FROM accounting_external_refs
  WHERE org_id=? AND realm_id=? AND kind=? AND local_id=?`,[org,realm,kind,local]))?.remote_id;
const link=(db,org,realm,kind,local,type,id)=>dbq(db,`INSERT INTO accounting_external_refs(org_id,realm_id,kind,local_id,remote_type,remote_id)
  VALUES(?,?,?,?,?,?)`,[org,realm,kind,local,type,id]);
const approved=p=>p.mode==='managed'&&p.managed_from&&p.approved_revision!==null&&p.approved_revision===p.mapping_revision;

export function createAccountingStore({config,api,mutate=transaction,read=query,clock=Date.now}={}) {
  const stamp=()=>accountingDate(new Date(clock()));
  async function oauthStart(user) {
    if (!config||!hex(user.tokenHash)) throw accountingError('QuickBooks sandbox credentials are unavailable.');
    const state=random();
    await mutate(async db=>{
      await dbq(db,'DELETE FROM accounting_oauth_states WHERE org_id=? AND actor_id=?',[user.org_id,user.id]);
      await dbq(db,`INSERT INTO accounting_oauth_states(state_hash,org_id,actor_id,session_hash,expires_at)
        VALUES(?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE))`,[digest(state),user.org_id,user.id,user.tokenHash]);
    });
    return authorizeQbo(config,state);
  }
  async function consumeOAuth(user,state) {
    if (!hex(state)||!hex(user.tokenHash)) return false;
    return mutate(async db=>{
      const result=await dbq(db,`DELETE FROM accounting_oauth_states WHERE state_hash=? AND org_id=? AND actor_id=?
        AND session_hash=? AND expires_at>UTC_TIMESTAMP()`,[digest(state),user.org_id,user.id,user.tokenHash]);
      return result.affectedRows===1;
    });
  }
  const storeTokens=async(db,org,realm,tokens)=>{
    const sealed=sealQbo(tokens,org,realm,config.key);
    await dbq(db,`UPDATE accounting_qbo_connections SET token_cipher=?,token_iv=?,token_tag=?,expires_at=?,status='connected'
      WHERE org_id=? AND realm_id=?`,[sealed.encrypted,sealed.iv,sealed.tag,sqlDate(clock()+tokens.expires*1000),org,realm]);
  };
  async function oauthFinish(user,{state,realmId,code,error}) {
    if (!api||!config||!await consumeOAuth(user,state)) throw accountingError('The authorization expired or belongs to a different workspace session.');
    if (error||!qboId(realmId)||!boundText(code,1800)) throw accountingError('QuickBooks authorization was not completed.');
    const tokens=await api.exchange(code);
    const company=await api.get(realmId,tokens.access,'CompanyInfo',realmId);
    if (!['US','USA','United States'].includes(company.Country??company.CompanyAddr?.Country)) {
      throw accountingError('This integration is configured for US QuickBooks Online companies.');
    }
    const title=boundText(company.CompanyName,180)||'QuickBooks sandbox company';
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const prior=await connection(db,user.org_id,true);
      if (prior&&prior.realm_id!==realmId) throw accountingError('This workspace is already assigned to another QuickBooks company. A migration requires review.');
      try {
        await dbq(db,`INSERT INTO accounting_qbo_connections(org_id,realm_id,company) VALUES(?,?,?)
          ON DUPLICATE KEY UPDATE company=IF(org_id=VALUES(org_id),VALUES(company),company)`,[user.org_id,realmId,title]);
        const saved=await connection(db,user.org_id,true);
        if (saved?.realm_id!==realmId) throw accountingError('This QuickBooks company is already assigned to a different workspace.');
      } catch(error) {if (error.code==='ER_DUP_ENTRY') throw accountingError('This realm is assigned to another workspace.');throw error;}
      await storeTokens(db,user.org_id,realmId,tokens);
      await dbq(db,'UPDATE accounting_workspaces SET approved_revision=NULL,approved_by=NULL,approved_at=NULL,mapping_revision=mapping_revision+1 WHERE org_id=?',[user.org_id]);
      await audit(db,user.org_id,user.id,'qbo_connected',realmId);
    });
  }
  async function disconnect(user) {
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const c=await connection(db,user.org_id,true);
      if (!c) return;
      if (api&&c.token_cipher) {
        const token=openQbo(c,config.key);
        await api.revoke(token.refresh);
      }
      await dbq(db,`UPDATE accounting_qbo_connections SET status='disconnected',token_cipher=NULL,token_iv=NULL,token_tag=NULL,expires_at=NULL
        WHERE org_id=?`,[user.org_id]);
      await dbq(db,'UPDATE accounting_workspaces SET approved_revision=NULL,approved_by=NULL,approved_at=NULL,mapping_revision=mapping_revision+1 WHERE org_id=?',[user.org_id]);
      await audit(db,user.org_id,user.id,'qbo_disconnected',c.realm_id);
    });
  }
  async function access(org,realm) {
    if (!api||!config) throw accountingError('QuickBooks sandbox is unconfigured.');
    const auth=await mutate(async db=>{
      const c=await connection(db,org,true);
      if (!c||c.realm_id!==realm||c.status!=='connected'||!c.token_cipher) throw accountingError('Reconnect the QuickBooks sandbox company.');
      const old=openQbo(c,config.key);
      const expires=Date.parse(String(c.expires_at).replace(' ','T')+'Z');
      if (expires>clock()+90000) return old.access;
      try {
        const next=await api.refresh(old.refresh);
        await storeTokens(db,org,realm,next);
        return next.access;
      } catch(error) {
        if (!error.reauthorize) throw error;
        await dbq(db,"UPDATE accounting_qbo_connections SET status='reauthorize' WHERE org_id=?",[org]);
        return null;
      }
    });
    if (!auth) throw accountingError('QuickBooks consent expired. Reconnect the company.');
    return auth;
  }
  const findConnection=async org=>(await read('SELECT org_id,realm_id,company,status FROM accounting_qbo_connections WHERE org_id=?',[org]))[0];
  async function catalog(org) {
    const c=await findConnection(org);
    if (!c||c.status!=='connected') throw accountingError('Connect the QuickBooks sandbox company first.');
    const token=await access(org,c.realm_id);
    const all=async name=>{
      const rows=[];
      for (let start=1;start<=2901;start+=100) {
        const part=await api.find(c.realm_id,token,name,null,start);
        rows.push(...part);
        if (part.length<100) return rows;
      }
      throw accountingError('QuickBooks list is too large. Review the company before approval.');
    };
    const [accounts,items,taxes]=await Promise.all(['Account','Item','TaxCode'].map(all));
    return {c,accounts,items,taxes};
  }
  async function configure(user,body) {
    const mode=body.mode,from=dateOnly(body.managed_from);
    if (typeof mode!=='string'||!Object.hasOwn(modes,mode)||mode==='managed'&&(!from||from>stamp()||body.cutover!=='yes')) {
      throw accountingError('Choose an ownership mode and confirm the managed start date and connector cutover.');
    }
    return mutate(async db=>{
      const p=await settings(db,user.org_id,true);
      if (p.mode!=='managed'&&mode==='managed') {
        const [history]=await dbq(db,`SELECT COUNT(*) count FROM accounting_jobs WHERE org_id=? AND attempts>0`,[user.org_id]);
        if (Number(history.count)>0&&p.managed_from&&from<p.managed_from) throw accountingError('Do not reopen an earlier managed posting window.');
      }
      await dbq(db,`UPDATE accounting_workspaces SET mode=?,managed_from=COALESCE(?,managed_from),
        approved_revision=NULL,approved_by=NULL,approved_at=NULL,mapping_revision=mapping_revision+1 WHERE org_id=?`,
      [mode,mode==='managed'?from:null,user.org_id]);
      await audit(db,user.org_id,user.id,'mode_changed','workspace',{mode,from:mode==='managed'?from:null});
    });
  }
  async function setMap(user,body) {
    const code=body.code,accountId=qboId(body.account_id),itemId=qboId(body.item_id);
    if (typeof code!=='string'||!Object.hasOwn(labels,code)||body.account_id&&!accountId||body.item_id&&!itemId||
      itemId&&(!accountId||!Object.hasOwn(categories,code)&&code!=='tips')) throw accountingError('Check the account or item IDs.');
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      await dbq(db,`INSERT INTO accounting_account_mappings(org_id,code,account_id,item_id) VALUES(?,?,?,?)
        ON DUPLICATE KEY UPDATE account_id=VALUES(account_id),item_id=VALUES(item_id)`,[user.org_id,code,accountId,itemId]);
      await dbq(db,`UPDATE accounting_workspaces SET mapping_revision=mapping_revision+1,approved_revision=NULL,approved_by=NULL,approved_at=NULL WHERE org_id=?`,
        [user.org_id]);
      await audit(db,user.org_id,user.id,'mapping_changed',code,{accountId,itemId});
    });
  }
  async function approve(user,revision,validate) {
    const [p]=await read('SELECT * FROM accounting_workspaces WHERE org_id=?',[user.org_id]);
    if (!p||String(p.mapping_revision)!==revision||p.mode!=='managed') throw accountingError('Enable managed mode and review the current mapping revision.');
    const [records,chart]=await Promise.all([maps(undefined,user.org_id),catalog(user.org_id)]);
    validate(records,chart.accounts,chart.items,chart.taxes);
    return mutate(async db=>{
      const locked=await settings(db,user.org_id,true);
      const c=await connection(db,user.org_id,true);
      if (String(locked.mapping_revision)!==revision||locked.mode!=='managed'||c?.realm_id!==chart.c.realm_id||c.status!=='connected') {
        throw accountingError('Configuration changed. Review the mapping again.');
      }
      await dbq(db,`UPDATE accounting_workspaces SET approved_revision=mapping_revision,approved_by=?,approved_at=UTC_TIMESTAMP() WHERE org_id=?`,
        [user.id,user.org_id]);
      await audit(db,user.org_id,user.id,'mapping_approved',revision,{realm:c.realm_id});
    });
  }

  async function stage(db,user,data) {
    const existing=await first(db,'SELECT id FROM accounting_documents WHERE org_id=? AND source_kind=? AND source_id=?',
      [user.org_id,data.sourceKind,data.sourceId]);
    if (existing) return existing.id;
    const id=randomUUID();
    await dbq(db,`INSERT INTO accounting_documents(id,org_id,kind,source_kind,source_id,invoice_id,customer_key,book_date,total_minor,snapshot,created_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[id,user.org_id,data.kind,data.sourceKind,data.sourceId,data.invoice??null,data.customer??null,
      data.date,data.total,JSON.stringify(data.snapshot??{}),user.id]);
    if (data.processor) {
      const p=data.processor;
      await dbq(db,`INSERT INTO accounting_processor_links(org_id,reference_type,processor,merchant_id,external_id,document_id)
        VALUES(?,?,?,?,?,?)`,[user.org_id,p.type,p.provider,p.merchant,p.external,id]);
    }
    await audit(db,user.org_id,user.id,'document_staged',id,{kind:data.kind,source:data.sourceKind});
    return id;
  }
  const customerExists=async(db,org,id)=>id==='walk-in'||(uuid(id)&&await first(db,`SELECT id FROM merchant_payment_customers
    WHERE org_id=? AND id=? AND environment='sandbox'`,[org,id]));
  async function manualDocument(user,body) {
    const kind=body.kind,date=dateOnly(body.date),source=body.source;
    if (!['invoice','sales_receipt','payment','credit_memo','refund','journal'].includes(kind)||!date||date>stamp()||!stable(source)) {
      throw accountingError('Choose a transaction type, book date, and stable source reference.');
    }
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const manual={kind,date,sourceKind:'manual',sourceId:source,customer:body.customer};
      if (kind==='journal') {
        const debit=body.debit,credit=body.credit,total=parseCents(body.amount);
        if (!total||debit===credit||![debit,credit].every(code=>['clearing','fees','adjustments','tips','tax_liability','commission','residuals'].includes(code))) {
          throw accountingError('Choose different eligible accounts and a positive amount.');
        }
        manual.total=total;
        manual.customer=null;
        manual.snapshot={lines:[{code:debit,side:'Debit',minor:total},{code:credit,side:'Credit',minor:total}]};
      } else {
        if (!await customerExists(db,user.org_id,body.customer)) throw accountingError('Choose a customer in this workspace or the walk-in customer.');
        if (kind==='payment') {
          manual.total=parseCents(body.amount);
          if (!manual.total||body.invoice) throw accountingError('Enter an unapplied payment. Use existing merchant payments to apply funds to an invoice.');
        } else {
          let lines;
          try {lines=JSON.parse(body.lines??'');} catch {throw accountingError('Use the sales-line form format.');}
          manual.snapshot={lines:readLines(lines),discount:parseCents(body.discount||'0'),tip:parseCents(body.tip||'0'),
            tax:parseCents(body.tax||'0'),due:dateOnly(body.due)};
          manual.total=salesTotal(manual.snapshot);
        }
      }
      return stage(db,user,manual);
    });
  }
  async function merchantInvoice(user,body) {
    const invoice=body.invoice,category=body.category,date=dateOnly(body.date);
    if (!uuid(invoice)||!Object.hasOwn(categories,category)||!date||date>stamp()||body.confirm!=='yes') {
      throw accountingError('Choose the invoice and confirm its accounting classification.');
    }
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const source=await first(db,`SELECT i.id,o.id order_id,o.total_minor,o.customer_id,o.currency,s.fulfillment,s.pricing,
        q.pricing AS market_price FROM merchant_payment_invoices i JOIN merchant_payment_orders o
        ON o.id=i.order_id AND o.org_id=i.org_id AND o.environment=i.environment
        LEFT JOIN service_orders s ON s.id=o.service_order_id AND s.location_id=o.location_id
        LEFT JOIN laundry_market_orders m ON m.service_order_id=s.id
        LEFT JOIN laundry_market_quotes q ON q.request_id=m.request_id
        WHERE i.org_id=? AND i.environment='sandbox' AND i.id=?`,[user.org_id,invoice]);
      if (!source||source.currency!=='USD') throw accountingError('USD sandbox invoice unavailable.');
      const total=centsFromDb(source.total_minor);
      const market=snapshot(source.market_price);
      const price=snapshot(source.pricing);
      const delivery=market?market.delivery:
        (['pickup','both'].includes(source.fulfillment)?Number(price?.pickup_minor||0):0)+
        (['delivery','both'].includes(source.fulfillment)?Number(price?.delivery_minor||0):0);
      const tax=market?.tax??0;
      if (!Number.isInteger(delivery)||delivery<0||!Number.isInteger(tax)||tax<0||total<=delivery+tax||tax>0&&body.taxable!=='yes') {
        throw accountingError('Review the recorded delivery and tax amounts before staging this invoice.');
      }
      const lines=[{code:category,minor:total-delivery-tax,taxable:body.taxable==='yes'}];
      if (delivery) lines.push({code:'delivery',minor:delivery,taxable:body.delivery_taxable==='yes'});
      const customer=source.customer_id??'walk-in';
      const invoiceDoc=await stage(db,user,{kind:'invoice',sourceKind:'merchant_invoice',sourceId:invoice,
        date,total,customer,snapshot:{lines,tax,tip:0,discount:0,due:dateOnly(body.due)}});
      const staged=await first(db,'SELECT book_date FROM accounting_documents WHERE org_id=? AND id=?',[user.org_id,invoiceDoc]);
      const payments=await dbq(db,`SELECT p.id,p.captured_minor,p.merchant_id,m.provider,
        (SELECT r.external_id FROM merchant_payment_external_refs r WHERE r.org_id=p.org_id AND r.merchant_id=p.merchant_id
          AND r.environment=p.environment AND r.entity_kind='payment' AND r.entity_id=p.id AND r.external_kind='intent') processor_id
        FROM merchant_payment_transactions p JOIN merchant_payment_accounts m
          ON m.id=p.merchant_id AND m.org_id=p.org_id AND m.environment=p.environment
        WHERE p.org_id=? AND p.order_id=? AND p.environment='sandbox' AND p.status='captured' AND p.captured_minor>0`,
      [user.org_id,source.order_id]);
      let skipped=0;
      for (const payment of payments) {
        // Use the capture audit timestamp. The transaction row's creation date is checkout reservation time.
        const captured=await first(db,`SELECT DATE(occurred_at) book_date FROM merchant_payment_audit
          WHERE org_id=? AND merchant_id=? AND environment='sandbox' AND entity_kind='payment' AND entity_id=?
            AND action='payment_reconciled' AND JSON_EXTRACT(detail,'$.captured')>0 ORDER BY id LIMIT 1`,
        [user.org_id,payment.merchant_id,payment.id]);
        if (!payment.processor_id||!captured||captured.book_date<staged.book_date) {skipped++;continue;}
        await stage(db,user,{kind:'payment',sourceKind:'merchant_payment',sourceId:payment.id,invoice:invoiceDoc,
          date:captured.book_date,total:centsFromDb(payment.captured_minor),customer,
          processor:{type:'transaction',provider:payment.provider,merchant:payment.merchant_id,external:payment.processor_id}});
      }
      return {id:invoiceDoc,skipped};
    });
  }

  async function merchantRefund(user,body) {
    const refund=body.refund,date=dateOnly(body.date);
    if (!uuid(refund)||!date||date>stamp()||body.confirm!=='yes') throw accountingError('Choose a confirmed refund and book date.');
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const source=await first(db,`SELECT r.amount_minor,p.merchant_id,m.provider,a.invoice_id,a.customer_key,
        (SELECT e.external_id FROM merchant_payment_external_refs e WHERE e.org_id=r.org_id AND e.environment=r.environment
          AND e.merchant_id=p.merchant_id AND e.entity_kind='refund' AND e.entity_id=r.id AND e.external_kind='refund') processor_id
        FROM merchant_payment_refunds r JOIN merchant_payment_transactions p
          ON p.id=r.payment_id AND p.org_id=r.org_id AND p.environment=r.environment
        JOIN merchant_payment_accounts m ON m.id=p.merchant_id AND m.org_id=p.org_id AND m.environment=p.environment
        JOIN accounting_documents a ON a.org_id=r.org_id AND a.source_kind='merchant_payment' AND a.source_id=p.id
        WHERE r.org_id=? AND r.id=? AND r.environment='sandbox' AND r.status='succeeded'`,[user.org_id,refund]);
      if (!source?.processor_id) throw accountingError('Stage the original invoice and captured payment before the provider refund.');
      const invoice=await first(db,'SELECT snapshot,book_date FROM accounting_documents WHERE org_id=? AND id=?',[user.org_id,source.invoice_id]);
      if (!invoice||date<invoice.book_date) throw accountingError('Refund book date precedes the invoice.');
      const prior=snapshot(invoice.snapshot),total=Number(source.amount_minor);
      let sale;
      if (prior.lines.length===1&&!prior.tax&&!prior.tip&&!prior.discount&&!prior.lines[0].taxable) {
        sale={lines:[{...prior.lines[0],minor:total}],tax:0,tip:0,discount:0};
      } else {
        let lines;
        try {lines=JSON.parse(body.lines||'');} catch {throw accountingError('Provide explicit refund sales lines for a mixed or taxable invoice.');}
        sale={lines:readLines(lines),tax:parseCents(body.tax||'0'),tip:parseCents(body.tip||'0'),discount:parseCents(body.discount||'0')};
      }
      if (salesTotal(sale)!==total) throw accountingError('Refund allocation must match the processor refund.');
      return stage(db,user,{kind:'refund',date,total,sourceKind:'merchant_refund',sourceId:refund,
        customer:source.customer_key,invoice:source.invoice_id,snapshot:sale,
        processor:{type:'transaction',merchant:source.merchant_id,provider:source.provider,external:source.processor_id}});
    });
  }

  async function settlement(user,body) {
    const id=body.settlement,date=dateOnly(body.bank_date),bank=parseCents(body.bank),
      reference=boundText(body.bank_reference,150),evidence=boundText(body.evidence,250);
    if (!uuid(id)||!date||date>stamp()||bank===null||!reference||!evidence) throw accountingError('Enter the actual bank deposit amount, date and evidence reference.');
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const payout=await first(db,`SELECT s.*,m.provider,
        (SELECT r.external_id FROM merchant_payment_external_refs r WHERE r.org_id=s.org_id AND r.merchant_id=s.merchant_id
          AND r.environment=s.environment AND r.entity_kind='settlement' AND r.external_kind='payout' AND r.entity_id=s.id) processor_id
        FROM merchant_payment_settlements s JOIN merchant_payment_accounts m
          ON m.id=s.merchant_id AND m.org_id=s.org_id AND m.environment=s.environment
        WHERE s.id=? AND s.org_id=? AND s.environment='sandbox'`,[id,user.org_id]);
      if (!payout||payout.currency!=='USD'||!payout.processor_id||payout.status!=='paid') throw accountingError('Select a paid USD settlement with a provider reference.');
      const existing=await first(db,'SELECT id FROM accounting_documents WHERE org_id=? AND source_kind=? AND source_id=?',
        [user.org_id,'settlement_deposit',id]);
      if (existing) throw accountingError('This settlement already has a staged deposit. Review the existing accounting record.');
      const entries=await dbq(db,`SELECT s.*,r.entity_kind,r.entity_id FROM merchant_payment_settlement_entries s
        LEFT JOIN merchant_payment_external_refs r ON r.org_id=s.org_id AND r.environment=s.environment
          AND r.merchant_id=? AND r.external_id=s.source_reference AND r.external_kind IN ('charge','refund')
        WHERE s.org_id=? AND s.environment='sandbox' AND s.settlement_id=?`,[payout.merchant_id,user.org_id,id]);
      let gross=0,fees=0,refunds=0,adjustments=0,unclassified=false;
      const linked=[];
      for (const e of entries) {
        const g=Number(e.gross_minor),f=Number(e.fee_minor);
        if (![g,f,Number(e.net_minor)].every(Number.isSafeInteger)||g-f!==Number(e.net_minor)||e.currency!=='USD') {
          throw accountingError('Settlement entry amounts or currency are inconsistent.');
        }
        if (f>=0) fees+=f;
        else {adjustments-=f;unclassified=true;}
        if (e.source_reference?.startsWith('ch_')&&g>=0) gross+=g;
        else if (e.source_reference?.startsWith('re_')&&g<=0) refunds-=g;
        else {adjustments+=g;unclassified=true;}
        if (e.source_reference?.startsWith('ch_')||e.source_reference?.startsWith('re_')) {
          const sourceKind=e.entity_kind==='payment'?'merchant_payment':e.entity_kind==='refund'?'merchant_refund':null;
          const doc=sourceKind?await first(db,'SELECT id FROM accounting_documents WHERE org_id=? AND source_kind=? AND source_id=?',
            [user.org_id,sourceKind,e.entity_id]):null;
          linked.push(doc?.id??null);
        }
      }
      const classified=entries.length>0&&payout.reconciliation==='matched'&&fees>=0&&(!unclassified||body.adjustments_confirmed==='yes');
      const result=reconcile({gross,fees:Math.max(fees,0),refunds,adjustments,processor:Number(payout.amount_minor),bank,classified});
      const prior=await first(db,'SELECT id FROM accounting_reconciliations WHERE org_id=? AND settlement_id=? FOR UPDATE',[user.org_id,id]);
      const reconciliationValues=[gross,fees,refunds,adjustments,payout.amount_minor,bank,date,reference,evidence,result.status,user.id];
      try {
        if (prior) await dbq(db,`UPDATE accounting_reconciliations SET gross_minor=?,fee_minor=?,refund_minor=?,adjustment_minor=?,
          processor_net_minor=?,bank_net_minor=?,bank_date=?,bank_reference=?,evidence=?,status=?,created_by=?
          WHERE org_id=? AND id=?`,[...reconciliationValues,user.org_id,prior.id]);
        else await dbq(db,`INSERT INTO accounting_reconciliations(id,org_id,settlement_id,gross_minor,fee_minor,refund_minor,adjustment_minor,
          processor_net_minor,bank_net_minor,bank_date,bank_reference,evidence,status,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [randomUUID(),user.org_id,id,...reconciliationValues]);
      } catch(error) {if (error.code==='ER_DUP_ENTRY') throw accountingError('That bank reference is assigned to another settlement.');throw error;}
      await audit(db,user.org_id,user.id,'settlement_checked',id,{status:result.status,processorDifference:result.processorDifference,bankDifference:result.bankDifference});
      if (body.stage!=='yes'||result.status!=='matched'||!bank||linked.includes(null)) return {...result,staged:false,missing:linked.includes(null)};
      const processor={type:'settlement',provider:payout.provider,merchant:payout.merchant_id,external:payout.processor_id};
      const journal=[];
      if (fees) journal.push({code:'fees',side:'Debit',minor:fees},{code:'clearing',side:'Credit',minor:fees});
      if (adjustments) {
        const positive=adjustments>0,minor=Math.abs(adjustments);
        journal.push({code:'clearing',side:positive?'Debit':'Credit',minor},{code:'adjustments',side:positive?'Credit':'Debit',minor});
      }
      const prerequisites=[...new Set(linked)];
      if (journal.length) prerequisites.push(await stage(db,user,{kind:'journal',date,sourceKind:'settlement_costs',
        sourceId:id,total:fees+Math.abs(adjustments),snapshot:{lines:journal},processor}));
      await stage(db,user,{kind:'deposit',date,sourceKind:'settlement_deposit',sourceId:id,total:bank,
        snapshot:{depends:prerequisites},processor});
      return {...result,staged:true};
    });
  }

  async function bindCustomer(user,local,qbid) {
    if ((!uuid(local)&&local!=='walk-in')||!qboId(qbid)) throw accountingError('Choose a local customer and a valid QuickBooks customer ID.');
    const c=await findConnection(user.org_id);
    if (!c) throw accountingError('Connect QuickBooks first.');
    const token=await access(user.org_id,c.realm_id);
    const customer=await api.get(c.realm_id,token,'Customer',qbid);
    if (customer.Active===false) throw accountingError('That QuickBooks customer is inactive.');
    return mutate(async db=>{
      await settings(db,user.org_id,true);
      const current=await connection(db,user.org_id,true);
      if (!current||current.realm_id!==c.realm_id||current.status!=='connected'||!await customerExists(db,user.org_id,local)) {
        throw accountingError('The customer or QuickBooks company is unavailable.');
      }
      try {await link(db,user.org_id,c.realm_id,'customer',local,'Customer',qbid);}
      catch(error) {if (error.code==='ER_DUP_ENTRY') throw accountingError('That customer is already mapped.');throw error;}
      await audit(db,user.org_id,user.id,'customer_mapped',local,{remote:qbid});
    });
  }

  async function queue(user,key){
    if (!uuid(key)) throw accountingError('Select an accounting document.');
    return mutate(async db=>{
      const p=await settings(db,user.org_id,true);
      const c=await connection(db,user.org_id,true);
      const doc=await first(db,'SELECT * FROM accounting_documents WHERE org_id=? AND id=?',[user.org_id,key]);
      if (!approved(p)||c?.status!=='connected'||!doc||doc.book_date<p.managed_from) throw accountingError('Approve current managed mappings and check the document’s posting date.');
      const job=await first(db,'SELECT status,attempts FROM accounting_jobs WHERE org_id=? AND realm_id=? AND document_id=? FOR UPDATE',[user.org_id,c.realm_id,key]);
      if (job) {
        if (job.status==='exception'&&Number(job.attempts)===0) {
          await dbq(db,`UPDATE accounting_jobs SET mapping_revision=?,status='pending',last_error=NULL,next_attempt_at=UTC_TIMESTAMP()
            WHERE org_id=? AND realm_id=? AND document_id=?`,[p.mapping_revision,user.org_id,c.realm_id,key]);
          return;
        }
        if (job.status==='exception') throw accountingError('This posting needs an accounting review before reuse. Do not create a duplicate source document.');
        return;
      }
      await dbq(db,`INSERT INTO accounting_jobs(org_id,realm_id,document_id,mapping_revision,created_at,next_attempt_at)
        VALUES(?,?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())`,[user.org_id,c.realm_id,key,p.mapping_revision]);
      await audit(db,user.org_id,user.id,'sync_queued',key,{realm:c.realm_id});
    });
  }

  async function ensureCustomer(db,org,realm,token,local) {
    const known=await remote(db,org,realm,'customer',local);
    if (known) return known;
    const customer=local==='walk-in'?{display_name:'Walk-in laundry customer'}:
      await first(db,"SELECT display_name,email FROM merchant_payment_customers WHERE org_id=? AND id=? AND environment='sandbox'",[org,local]);
    if (!customer) throw accountingError('Customer reference is missing.');
    const display=customer.display_name.trim().slice(0,70)+' ['+docNumber(realm,'Customer',local)+']';
    const result=await api.create(realm,token,'Customer',{DisplayName:display,
      ...(customer.email?{PrimaryEmailAddr:{Address:customer.email}}:{})},requestKey(realm,'Customer',local));
    await link(db,org,realm,'customer',local,'Customer',String(result.Id));
    return String(result.Id);
  }
  async function ensureItems(db,org,realm,token,codes,rows) {
    for (const code of new Set(codes)) {
      if (!Object.hasOwn(categories,code)||!rows[code]?.account_id||rows[code]?.item_id) continue;
      let id=await remote(db,org,realm,'item',code);
      if (id) {
        const existing=await api.get(realm,token,'Item',id);
        if (existing.Active===false||String(existing.IncomeAccountRef?.value)!==rows[code].account_id) {
          throw accountingError('Previously synced item does not match the approved income account.');
        }
      } else {
        const result=await api.create(realm,token,'Item',{Name:'LC '+categories[code],Type:'Service',
          IncomeAccountRef:{value:rows[code].account_id}},requestKey(realm,'Item',code));
        id=String(result.Id);
        await link(db,org,realm,'item',code,'Item',id);
      }
      rows[code]={...rows[code],item_id:id};
    }
  }
  async function post(db,job,doc,token,rows) {
    const {org_id:org,realm_id:realm}=job,id=doc.id,kind=doc.kind;
    if (await remote(db,org,realm,kind,id)) return;
    const saved=snapshot(doc.snapshot);
    const dependencies=saved.depends??[];
    for (const need of dependencies) {
      const previous=await first(db,'SELECT kind FROM accounting_documents WHERE org_id=? AND id=?',[org,need]);
      if (!previous||!await remote(db,org,realm,previous.kind,need)) {
        throw Object.assign(accountingError('Waiting for the deposit’s dependent postings.',false),{waiting:true});
      }
    }
    const invoice=doc.invoice_id?await remote(db,org,realm,'invoice',doc.invoice_id):null;
    if (doc.invoice_id&&!invoice) throw Object.assign(accountingError('Waiting for the linked invoice to synchronize.',false),{waiting:true});
    if (kind==='payment'&&invoice) {
      const remoteInvoice=await api.get(realm,token,'Invoice',invoice);
      if (Math.round(Number(remoteInvoice.Balance)*100)<Number(doc.total_minor)) throw accountingError('QuickBooks balance is too low. Check for duplicate or external payments.');
    }
    const customer=doc.customer_key?await ensureCustomer(db,org,realm,token,doc.customer_key):null;
    if (isSalesDocument(kind)) await ensureItems(db,org,realm,token,saved.lines.map(l=>l.code),rows);
    const type=types[kind],number=docNumber(realm,type,id);
    if (['Invoice','SalesReceipt','CreditMemo','RefundReceipt','JournalEntry'].includes(type)) {
      const matches=await api.find(realm,token,type,`DocNumber = '${number}'`);
      if (matches.length) {
        // An earlier response might have been lost. Never adopt an unverified QuickBooks document.
        throw accountingError('QuickBooks already has this document number. Review the remote record before retrying.');
      }
    }
    const payload=qboPayload(doc,saved,rows,{customer,invoice,number});
    const result=await api.create(realm,token,type,payload,requestKey(realm,type,id));
    const remoteTotal=result.TotalAmt;
    if (remoteTotal!==undefined&&Math.round(Number(remoteTotal)*100)!==Number(doc.total_minor)) {
      throw accountingError('QuickBooks accepted a different amount. Review the remote record before any retry.');
    }
    await link(db,org,realm,kind,id,type,String(result.Id));
    await audit(db,org,null,'sync_posted',id,{type,remote:String(result.Id)});
  }

  async function tick() {
    if (!config||!api) return false;
    const lease=random();
    const job=await mutate(async db=>{
      const row=await first(db,`SELECT j.*,TIMESTAMPDIFF(SECOND,j.created_at,UTC_TIMESTAMP()) age_seconds
        FROM accounting_jobs j
        WHERE EXISTS (SELECT 1 FROM accounting_workspaces w WHERE w.org_id=j.org_id AND w.mode='managed')
          AND ((j.status='pending' AND j.next_attempt_at<=UTC_TIMESTAMP())
          OR (j.status='running' AND j.lease_until<=UTC_TIMESTAMP()))
        ORDER BY j.next_attempt_at,j.id LIMIT 1 FOR UPDATE`);
      if (!row) return null;
      await dbq(db,`UPDATE accounting_jobs SET status='running',lease=?,attempts=attempts+1,lease_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 5 MINUTE)
        WHERE id=?`,[lease,row.id]);
      return row;
    });
    if (!job) return false;
    let started=false;
    try {
      const token=await access(job.org_id,job.realm_id);
      await mutate(async db=>{
        const w=await settings(db,job.org_id,true);
        const c=await connection(db,job.org_id,true);
        const locked=await first(db,"SELECT id FROM accounting_jobs WHERE id=? AND lease=? AND status='running' FOR UPDATE",[job.id,lease]);
        if (!locked) return;
        if (!approved(w)||w.approved_revision!==job.mapping_revision||c?.realm_id!==job.realm_id||c.status!=='connected') {
          throw accountingError('Posting approval or company connection changed.');
        }
        const doc=await first(db,'SELECT * FROM accounting_documents WHERE org_id=? AND id=?',[job.org_id,job.document_id]);
        if (!doc||doc.book_date<w.managed_from) throw accountingError('Document is outside the approved posting window.');
        if (job.age_seconds>=21600&&Number(job.attempts)>0) {
          throw accountingError('Posting retry window elapsed. Check the QuickBooks company for a prior attempt.');
        }
        started=true;
        await post(db,job,doc,token,await maps(db,job.org_id));
        await dbq(db,`UPDATE accounting_jobs SET status='done',lease=NULL,lease_until=NULL,last_error=NULL WHERE id=? AND lease=?`,[job.id,lease]);
      });
    } catch(error) {
      const permanent=error.permanent||!error.waiting&&Number(job.attempts)>=7;
      const reason=error.accounting?error.message.slice(0,220):'Accounting provider or database request could not be completed.';
      await mutate(async db=>{
        await settings(db,job.org_id,true);
        if (error.http===401) await dbq(db,'UPDATE accounting_qbo_connections SET expires_at=UTC_TIMESTAMP() WHERE org_id=? AND realm_id=?',
          [job.org_id,job.realm_id]);
        const result=await dbq(db,`UPDATE accounting_jobs SET status=?,attempts=IF(?,attempts,GREATEST(attempts-1,0)),
          lease=NULL,lease_until=NULL,last_error=?,next_attempt_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP()) WHERE id=? AND lease=?`,
        [permanent?'exception':'pending',!error.waiting&&(started||!permanent),reason,error.waiting?300:Math.min(3600,30*2**Number(job.attempts)),job.id,lease]);
        if (result.affectedRows) await audit(db,job.org_id,null,permanent?'sync_exception':'sync_retry',job.document_id,{reason});
      });
    }
    return true;
  }

  async function recover(user,id,qbid) {
    if (!uuid(id)||!qboId(qbid)) throw accountingError('Select an exception and enter the verified QuickBooks record ID.');
    const c=await findConnection(user.org_id);
    if (!c) throw accountingError('Connect the QuickBooks company first.');
    const token=await access(user.org_id,c.realm_id);
    return mutate(async db=>{
      const w=await settings(db,user.org_id,true),locked=await connection(db,user.org_id,true);
      if (!approved(w)||locked?.realm_id!==c.realm_id||locked.status!=='connected') throw accountingError('Approval and realm must match.');
      const row=await first(db,`SELECT d.* FROM accounting_documents d JOIN accounting_jobs j ON j.document_id=d.id AND j.org_id=d.org_id
        WHERE d.org_id=? AND d.id=? AND j.realm_id=? AND j.status='exception' FOR UPDATE`,[user.org_id,id,c.realm_id]);
      if (!row) throw accountingError('No matching accounting exception.');
      const type=types[row.kind],number=docNumber(c.realm_id,type,id);
      const object=await api.get(c.realm_id,token,type,qbid);
      const total=object.TotalAmt??object.TotalAmount??
        (row.kind==='journal'?object.Line?.filter(l=>l.JournalEntryLineDetail?.PostingType==='Debit').reduce((n,l)=>n+Number(l.Amount),0):undefined);
      const custodial=row.customer_key?await remote(db,user.org_id,c.realm_id,'customer',row.customer_key):null;
      if (object.PrivateNote!=='LaundroCat '+number||object.TxnDate!==row.book_date||
        Math.round(Number(total)*100)!==Number(row.total_minor)||
        custodial&&String(object.CustomerRef?.value)!==custodial) {
        throw accountingError('The QuickBooks record does not match the amount, date and LaundroCat reference.');
      }
      if (!await remote(db,user.org_id,c.realm_id,row.kind,id)) await link(db,user.org_id,c.realm_id,row.kind,id,type,qbid);
      await dbq(db,`UPDATE accounting_jobs SET status='done',last_error=NULL WHERE org_id=? AND realm_id=? AND document_id=?`,
        [user.org_id,c.realm_id,id]);
      await audit(db,user.org_id,user.id,'sync_recovered',id,{remote:qbid,type});
    });
  }

  async function dashboard(org) {
    const [w,c,m,docs,jobs,reconciliations,customers,merchantInvoices,merchantRefunds,payouts,history]=await Promise.all([
      read('SELECT * FROM accounting_workspaces WHERE org_id=?',[org]).then(rows=>rows[0]??{mode:'csv',mapping_revision:1}),
      findConnection(org),read('SELECT * FROM accounting_account_mappings WHERE org_id=? ORDER BY code',[org]),
      read(`SELECT d.*,COALESCE(a.applied,0) applied,r.remote_id FROM accounting_documents d
        LEFT JOIN (SELECT invoice_id,SUM(total_minor) applied FROM accounting_documents WHERE org_id=? AND kind='payment' GROUP BY invoice_id) a ON a.invoice_id=d.id
        LEFT JOIN accounting_qbo_connections c ON c.org_id=d.org_id LEFT JOIN accounting_external_refs r
          ON r.org_id=d.org_id AND r.realm_id=c.realm_id AND r.kind=d.kind AND r.local_id=d.id
        WHERE d.org_id=? ORDER BY d.book_date DESC,d.id LIMIT 200`,[org,org]),
      read('SELECT * FROM accounting_jobs WHERE org_id=? ORDER BY id DESC LIMIT 100',[org]),
      read('SELECT * FROM accounting_reconciliations WHERE org_id=? ORDER BY bank_date DESC LIMIT 100',[org]),
      read("SELECT id,display_name FROM merchant_payment_customers WHERE org_id=? AND environment='sandbox' ORDER BY display_name LIMIT 300",[org]),
      read(`SELECT i.id,o.label,o.total_minor,o.created_at FROM merchant_payment_invoices i JOIN merchant_payment_orders o
        ON o.id=i.order_id AND o.org_id=i.org_id AND o.environment=i.environment WHERE i.org_id=? AND i.environment='sandbox'
        ORDER BY i.created_at DESC LIMIT 100`,[org]),
      read("SELECT id,amount_minor FROM merchant_payment_refunds WHERE org_id=? AND environment='sandbox' AND status='succeeded' ORDER BY created_at DESC LIMIT 100",[org]),
      read("SELECT id,amount_minor,arrival_at FROM merchant_payment_settlements WHERE org_id=? AND environment='sandbox' AND currency='USD' AND status='paid' ORDER BY arrival_at DESC LIMIT 100",[org]),
      read('SELECT actor_id,action,subject,created_at FROM accounting_audit WHERE org_id=? ORDER BY id DESC LIMIT 35',[org])
    ]);
    return {w,c,m,docs,jobs,reconciliations,customers,merchantInvoices,merchantRefunds,payouts,history,configured:Boolean(api)};
  }

  return {oauthStart,oauthFinish,disconnect,catalog,configure,setMap,approve,manualDocument,merchantInvoice,merchantRefund,settlement,
    bindCustomer,queue,recover,dashboard,tick};
}
