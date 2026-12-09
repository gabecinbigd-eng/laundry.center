import { locationAllowed, workspaceWide } from './location-access.mjs';
import { query, transaction } from './db.mjs';
import { minorUnits } from './payment-connectors.mjs';
import { amortization } from './valuation.mjs';

export const loanStages = ['draft','submitted','approved','ordered','delivered','funded'];
export const nextLoanStage = stage => loanStages.includes(stage) ? loanStages[loanStages.indexOf(stage)+1] : undefined;
export const stageLabel = value => value[0].toUpperCase()+value.slice(1);
export const loanId = value => typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=2147483647 ? Number(value) : null;
export const fromJson = value => typeof value==='string' ? JSON.parse(value) : value;
const clean = (value,max) => typeof value==='string' && value.length<=max ? value.trim() : null;
const optionalMoney = value => value===undefined || value==='' ? 0 : minorUnits(value);
export const loanError = message => Object.assign(new Error(message),{code:'LOAN_INPUT'});

export function readScenario(body) {
  const equipment = minorUnits(body.equipment);
  const down = optionalMoney(body.down);
  const revenue = optionalMoney(body.revenue);
  const operating = optionalMoney(body.operating);
  const months = /^\d{1,3}$/.test(String(body.months)) && typeof body.months==='string' ? Number(body.months) : null;
  const rate = body.rate==='' || body.rate===undefined ? null : typeof body.rate==='string' &&
    /^\d{1,3}(?:\.\d{1,4})?$/.test(body.rate) && Number(body.rate)<=100 ? Number(body.rate) : NaN;
  if (!(equipment>0) || [down,revenue,operating].some(value=>value===null || value<0) ||
      down>equipment || !months || months>360 || Number.isNaN(rate)) return null;
  return {equipment,down,revenue,operating,months,rate};
}

export function financeScenario(scenario) {
  const principal = scenario.equipment-scenario.down;
  const margin = scenario.revenue-scenario.operating;
  const payment = !principal ? 0 : scenario.rate===null ? null :
    amortization(principal,scenario.rate,scenario.months/12);
  return {principal,margin,payment,totalInterest:payment===null ? null : Math.max(0,Math.round(payment*scenario.months-principal)),
    payback:margin>0 ? scenario.equipment/margin : null,
    afterDebt:payment===null ? null : margin-payment};
}

export function readLoanFee(body) {
  const amount = minorUnits(body.amount);
  const reference = clean(body.reference ?? '',150);
  if (!['referral','origination'].includes(body.kind) || !['lender','borrower','supplier','other'].includes(body.payer) ||
      !['proposed','agreed','paid','void'].includes(body.status) || !(amount>0) || reference===null ||
      (body.status==='paid' && !reference)) return null;
  return {kind:body.kind,payer:body.payer,status:body.status,amount,reference:reference||null};
}

export const stageFields = {submitted:'lender_reference',ordered:'purchase_order',delivered:'delivery_reference',funded:'funding_reference'};

export function readTransition(current,body,quote) {
  const stage = body.stage;
  const reference = clean(body.reference ?? '',150);
  const note = clean(body.note ?? '',1000);
  if (nextLoanStage(current.stage)!==stage || !stage || reference===null || note===null) throw loanError('This application stage changed. Reload and try again.');
  if (stageFields[stage] && !reference) throw loanError('Enter the external reference for this stage.');
  if (stage==='ordered' && /^SIM-/i.test(reference)) throw loanError('Record a real supplier purchase order, not a sandbox reference.');
  if (stage==='ordered' && current.supplier_quote_id && quote?.status!=='quoted') throw loanError('The linked supplier request must be quoted before recording an order.');
  return {stage,reference:reference||null,note};
}

export function getLoan(id,user,db,lock=false) {
  return query('SELECT * FROM equipment_loans WHERE id=?'+(user.is_admin?'':' AND org_id=?')+(lock?' FOR UPDATE':''),
    user.is_admin?[id]:[id,user.org_id],db).then(([loan])=>loan && locationAllowed(user,loan.location_id)?loan:null);
}

export async function recordLoanStage(user,id,body,runTransaction=transaction) {
  return runTransaction(async db=>{
    const loan = await getLoan(id,user,db,true);
    if (!loan) return false;
    if (!user.is_admin && body.stage!=='submitted') throw loanError('The financing operator records approvals, orders, delivery and funding.');
    const [quote] = loan.supplier_quote_id && body.stage==='ordered' ?
      await query('SELECT status FROM supplier_quote_requests WHERE id=? AND org_id=? FOR UPDATE',[loan.supplier_quote_id,loan.org_id],db) : [];
    const {stage,reference,note} = readTransition(loan,body,quote);
    const field = stageFields[stage];
    await query('UPDATE equipment_loans SET stage=?'+(field?', '+field+'=?':'')+' WHERE id=?',
      field?[stage,reference,id]:[stage,id],db);
    await query(`INSERT INTO equipment_loan_events(loan_id,actor_id,stage,reference,note,occurred_at)
      VALUES (?,?,?,?,?,UTC_TIMESTAMP())`,[id,user.id,stage,reference,note],db);
    return true;
  });
}

export async function linkLoanQuote(user,id,value,runTransaction=transaction) {
  if (!workspaceWide(user)) throw loanError('Supplier quote linking requires workspace-wide access.');
  const quoteId = value==='' ? null : loanId(value);
  if (!quoteId && value!=='') throw loanError('Choose a supplier quote request.');
  return runTransaction(async db=>{
    const loan = await getLoan(id,user,db,true);
    if (!loan) return false;
    if (!['draft','submitted','approved'].includes(loan.stage)) throw loanError('The quote link is locked once an order is recorded.');
    if (quoteId) {
      const [quote] = await query('SELECT id FROM supplier_quote_requests WHERE id=? AND org_id=? FOR UPDATE',[quoteId,loan.org_id],db);
      if (!quote) throw loanError('Choose a quote request from this workspace.');
    }
    await query('UPDATE equipment_loans SET supplier_quote_id=? WHERE id=?',[quoteId,id],db);
    return true;
  });
}
