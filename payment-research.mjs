export const topics = {
  corporate:'Corporate identity and contact', programs:'Referral, reseller, ISO, ISV and embedded programs',
  white_label:'White-label options', residuals:'Revenue share and residuals', onboarding:'Underwriting and merchant onboarding',
  minimum:'Minimum transaction', small_ticket:'Small-ticket interchange and eligibility',
  card_rates:'Credit, debit, commercial and international rates', fees:'Gateway, authorization, PCI and settlement fees',
  recurring:'Monthly terminal and connectivity charges', hardware:'Hardware cost, certified terminals and minimum commitments',
  disputes:'Refund and chargeback fees', contract:'Contract length, minimums and termination fees',
  channels:'Online, attended and unattended channels', interfaces:'MDB, pulse and serial retrofit compatibility',
  integrations:'APIs, SDKs and webhooks', sandbox:'Sandbox and credentials',
  portability:'Merchant account and token portability', quickbooks:'QuickBooks compatibility'
};

export const feeKinds = {
  processing_percent:['Processing percentage','percent'], processing_fixed:['Fixed charge per sale','usd'],
  interchange_percent:['Separate interchange percentage','percent'], interchange_fixed:['Separate interchange per sale','usd'],
  network_percent:['Separate network assessment percentage','percent'], network_fixed:['Separate network assessment per sale','usd'],
  gateway_monthly:['Monthly gateway','usd'], authorization:['Per authorization','usd'], pci:['Monthly PCI','usd'],
  settlement:['Per settlement','usd'], account_monthly:['Monthly account and other recurring charges','usd'],
  terminal_monthly:['Monthly per terminal','usd'], connectivity:['Monthly connectivity per terminal','usd'],
  hardware:['Hardware and installation per terminal','usd'], setup:['One-time merchant setup','usd'],
  refund:['Per refund','usd'], dispute:['Per chargeback','usd'], minimum_transaction:['Minimum ticket','usd'],
  monthly_minimum:['Minimum monthly processing fees','usd'], termination:['Early termination','usd']
};
export const stages = ['research','outreach','evaluating','qualified','hold','declined'];
export const queueStatuses = ['open','drafted','awaiting','resolved','blocked'];
export const channels = ['online','attended','unattended'];
export const cardClasses = ['credit','debit','commercial','international','mixed'];
export const payoutBases = ['volume_percent','monthly_flat','margin_percent'];
export const oneOf = (value, options) => options.includes(value) ? value : null;
export const valueText = (value,max) => typeof value==='string' && value.trim().length<=max ? value.trim() : '';
export const day = value => {
  if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value<'1000-01-01') return null;
  const date = new Date(value+'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0,10)===value ? value : null;
};
export const decimal = (value,max=10000000) => {
  if (typeof value!=='string' || !/^\d{1,10}(\.\d{1,4})?$/.test(value) || Number(value)>max) return null;
  return Number(value);
};
export const httpsUrl = value => {
  try {
    const url = new URL(valueText(value,700));
    return url.protocol==='https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
};
export const chicagoDay = () => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(new Date());

export const scenarioFields = {
  sales:['Monthly sales count','5000'], volume:['Monthly card volume in USD','20000'],
  smallest:['Smallest expected ticket in USD','2'], terminals:['Terminals','20'],
  months:['Months to spread upfront costs','36'], authorizations:['Monthly authorizations, including declines','5000'],
  settlements:['Monthly settlements','30'], refunds:['Monthly refunds','5'], disputes:['Monthly chargebacks','1']
};

export function parseScenario(input) {
  const scenario = {date:day(input.date),channel:oneOf(input.channel,channels),card:oneOf(input.card,cardClasses)};
  for (const key of Object.keys(scenarioFields)) scenario[key] = decimal(input[key]);
  if (Object.values(scenario).some(value=>value===null) || !scenario.sales || !scenario.volume || !scenario.months
    || !scenario.smallest || scenario.smallest>scenario.volume/scenario.sales
    || scenario.authorizations<scenario.sales || scenario.refunds>scenario.sales || scenario.disputes>scenario.sales
    || scenario.channel!=='online' && !scenario.terminals
    || Object.keys(scenarioFields).some(key=>!['volume','smallest'].includes(key) && !Number.isInteger(scenario[key]))) return null;
  return scenario;
}

const active = (row,date) => row.observed_on<=date && (!row.effective_from || row.effective_from<=date)
  && (!row.effective_to || row.effective_to>=date);
const currencyRound = value => Math.round(value*100)/100;

export function comparePlan(plan,fees,agreements,s) {
  const applicable = fees.filter(fee=>active(fee,s.date));
  const factors = {
    processing_percent:s.volume/100, processing_fixed:s.sales, interchange_percent:s.volume/100,
    interchange_fixed:s.sales, network_percent:s.volume/100, network_fixed:s.sales,
    gateway_monthly:1, authorization:s.authorizations, pci:1, settlement:s.settlements, account_monthly:1,
    terminal_monthly:s.terminals, connectivity:s.terminals, hardware:s.terminals/s.months, setup:1/s.months,
    refund:s.refunds, dispute:s.disputes, minimum_transaction:0, monthly_minimum:0
  };
  const gaps = [];
  const amounts = {};
  for (const kind of Object.keys(factors)) {
    const candidates = applicable.filter(fee=>fee.kind===kind);
    if (candidates.length!==1) {
      gaps.push(feeKinds[kind][0]+(candidates.length?' (overlapping records)':''));
      continue;
    }
    const fee = candidates[0];
    amounts[kind]=Number(fee.amount);
    if (!fee.effective_from && plan.basis!=='public') gaps.push(feeKinds[kind][0]+' (effective date unknown)');
  }
  const processingKinds = ['processing_percent','processing_fixed','interchange_percent','interchange_fixed','network_percent','network_fixed'];
  const processing = processingKinds.reduce((total,kind)=>total+(amounts[kind]??0)*factors[kind],0);
  const other = Object.keys(factors).filter(kind=>!processingKinds.includes(kind))
    .reduce((total,kind)=>total+(amounts[kind]??0)*factors[kind],0);
  const subtotal = currencyRound(Math.max(processing,amounts.monthly_minimum??0)+other);
  if (amounts.minimum_transaction>s.smallest) gaps.push('The transaction floor exceeds the smallest expected ticket');
  const cost = gaps.length || plan.basis==='public' || plan.observed_on>s.date ? null : subtotal;
  const live = agreements.filter(row=>row.status==='executed' && active(row,s.date));
  const agreement = live.length===1 ? live[0] : null;
  let payout = null;
  if (agreement?.payout_basis==='volume_percent') payout = currencyRound(s.volume*Number(agreement.payout_rate)/100);
  if (agreement?.payout_basis==='monthly_flat') payout = currencyRound(Number(agreement.payout_rate));
  const payoutGap = payout===null ? (live.length>1?'Overlapping executed agreements':agreement?'Contractual eligible margin needed':'Executed recurring payout unavailable') : '';
  return {plan,subtotal,cost,payout,gaps,payoutGap,hasRates:Object.keys(amounts).some(kind=>factors[kind]>0 || kind==='monthly_minimum')};
}

export function rankedPlans(results) {
  return results.filter(row=>row.cost!==null && row.payout!==null)
    .sort((a,b)=>a.cost-b.cost || b.payout-a.payout || a.plan.name.localeCompare(b.plan.name));
}
