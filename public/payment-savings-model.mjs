export const activities = {
  laundry:['Commercial laundry','unattended'], vending:['Vending','unattended'],
  retail:['Attended retail','attended'], wash_fold:['Wash and fold','attended'],
  online:['Online orders','online'], delivery:['Delivery services','online']
};
export const cards = {debit:'Debit',credit:'Credit',commercial:'Commercial',international:'International'};
export const assumptions = {
  machines:['Machines or paid terminals',20,100000], locations:['Locations',1,10000],
  sales:['Monthly card sales',20000,100000000], ticket:['Average transaction value',4,100000],
  count:['Monthly transactions',5000,10000000],
  currentPercent:['Processing percentage',3.5,100], currentFixed:['Fixed fee per transaction',0.10,100],
  currentTerminal:['Monthly terminal fee per machine',4,100000], currentConnectivity:['Monthly connectivity per machine',3,100000],
  currentLease:['Monthly hardware lease per machine',0,100000], currentGateway:['Monthly gateway per location',0,100000],
  currentOther:['Other monthly fees across all locations',0,1000000],
  proposedPercent:['Base processing percentage',0,100], proposedFixed:['Base fee per transaction',0,100],
  markupPercent:['Additional markup percentage',0,100], markupFixed:['Additional markup per transaction',0,100],
  proposedTerminal:['Monthly terminal fee per machine',0,100000], proposedConnectivity:['Monthly connectivity per machine',0,100000],
  proposedLease:['Monthly hardware lease per machine',0,100000], proposedGateway:['Monthly gateway per location',0,100000],
  proposedOther:['Other monthly fees across all locations',0,1000000],
  hardware:['Replacement hardware per machine',0,100000], installation:['Installation per location',0,1000000],
  termination:['One-time termination costs across all locations',0,1000000],
  retained:['Share of proposed markup payable to LaundroCat (%)',0,100],
  servicing:['Monthly LaundroCat servicing cost',0,1000000],
  authorizations:['Extra monthly authorizations (declines or retries)',0,10000000], settlements:['Monthly settlements',30,10000000],
  refunds:['Monthly refunds',0,10000000], disputes:['Monthly disputes',0,10000000]
};
export const tierFees = {currentPercent:'Current %',currentFixed:'Current fixed fee',proposedPercent:'Proposed base %',proposedFixed:'Proposed base fixed fee'};
const countFields = new Set(['machines','locations','count','authorizations','settlements','refunds','disputes']);
const number = (value,max,whole=false) => {
  const n = typeof value==='number'?value:typeof value==='string'&&/^\d+(\.\d{1,4})?$/.test(value)?Number(value):NaN;
  return Number.isFinite(n)&&n>=0&&n<=max&&(!whole||Number.isInteger(n))?n:null;
};
export const round = value=>Math.round((value+Number.EPSILON)*100)/100;
export function readScenario(raw) {
  if (!raw || typeof raw.activity!=='string' || !Object.hasOwn(activities,raw.activity) || !['ticket','count'].includes(raw.basis)) return null;
  const {activity,basis} = raw;
  const input={activity,basis,manual:raw.manual===true,distributed:raw.distributed===true,quoteType:raw.quoteType==='quote'?'quote':'estimate',economics:raw.economics===true};
  for (const [key,[,,max]] of Object.entries(assumptions)) {
    if (key===(basis==='ticket'?'count':'ticket')) continue;
    const value=number(raw[key],max,countFields.has(key));
    if (value===null) return null;
    input[key]=value;
  }
  if (input.locations<1 || input.sales<=0 || basis==='ticket'&&!input.ticket || basis==='count'&&!input.count) return null;
  const distributions=[];
  if (input.distributed) {
    if (!Array.isArray(raw.mix) || !raw.mix.length || raw.mix.length>12) return null;
    for (const row of raw.mix) {
      if (!row || typeof row.card!=='string' || !Object.hasOwn(cards,row.card)) return null;
      const share=number(row.share,100);
      const ticket=number(row.ticket,100000);
      if (share===null || !ticket) return null;
      const overrides={};
      for (const key of Object.keys(tierFees)) {
        if (row[key]==='' || row[key]===undefined) continue;
        const value=number(row[key],100);
        if (value===null) return null;
        overrides[key]=value;
      }
      if (share>0) distributions.push({card:row.card,share,ticket,...overrides});
    }
    if (Math.abs(distributions.reduce((total,row)=>total+row.share,0)-100)>0.00001) return null;
  }
  const mixedTicket=distributions.reduce((total,row)=>total+row.ticket*row.share/100,0);
  input.count=basis==='count'?input.count:Math.round(input.sales/(mixedTicket||input.ticket));
  input.ticket=input.sales/input.count;
  if (!input.count || input.count>assumptions.count[2] || input.ticket>assumptions.ticket[2] || input.refunds>input.count || input.disputes>input.count ||
    basis==='count' && mixedTicket && Math.abs(input.ticket-mixedTicket)>0.005) return null;
  input.mix=distributions.length?distributions.map(row=>({...row,count:input.count*row.share/100,volume:input.sales*row.share*row.ticket/(100*mixedTicket)})):
    [{card:'credit',share:100,ticket:input.ticket,count:input.count,volume:input.sales}];
  return input;
}
const operating = (s,prefix) => s.machines*(s[prefix+'Terminal']+s[prefix+'Connectivity']+s[prefix+'Lease'])+
  s.locations*s[prefix+'Gateway']+s[prefix+'Other'];
const transactionFees=(s,prefix)=>s.mix.reduce((sum,row)=>sum+row.volume*(row[prefix+'Percent']??s[prefix+'Percent'])/100+
  row.count*(row[prefix+'Fixed']??s[prefix+'Fixed']),0);
const baseline=s=>transactionFees(s,'current')+operating(s,'current');
export function metrics(s,rawMonthly,rawInvestment=0) {
  const monthly=round(rawMonthly);
  const investment=round(rawInvestment);
  const current=round(baseline(s));
  const monthlySavings=round(current-monthly);
  return {monthly, annual:round(monthly*12), effective:round(100*monthly/s.sales), monthlySavings,annualSavings:round(monthlySavings*12),
    investment, payback:monthlySavings>0?round(investment/monthlySavings):null, tco3:round(monthly*36+investment),tco5:round(monthly*60+investment)};
}
export function currentAndProposal(s) {
  const current=metrics(s,baseline(s));
  if (!s.manual) return {current,proposal:null};
  const markup=s.sales*s.markupPercent/100+s.count*s.markupFixed;
  const investment=s.hardware*s.machines+s.installation*s.locations+s.termination;
  const proposal=metrics(s,transactionFees(s,'proposed')+markup+operating(s,'proposed'),investment);
  proposal.revenue=s.economics?round(markup*s.retained/100):null;
  proposal.contribution=s.economics?round(proposal.revenue-s.servicing):null;
  proposal.marginPercent=proposal.revenue?round(proposal.contribution/proposal.revenue*100):null;
  return {current,proposal};
}

const variable = ['processing_percent','processing_fixed','interchange_percent','interchange_fixed','network_percent','network_fixed'];
const overhead = ['gateway_monthly','authorization','pci','settlement','account_monthly','terminal_monthly','connectivity','refund','dispute'];
const upfront = ['hardware','setup'];
const priceKinds = [...variable,...overhead,...upfront,'monthly_minimum','minimum_transaction'];
export function benchmark(s,plan) {
  if (plan.channel!==activities[s.activity][1]) return null;
  const fees=new Map();
  for (const kind of priceKinds) {
    const matches=plan.fees.filter(row=>row.kind===kind);
    if (matches.length===1) fees.set(kind,matches[0].amount);
  }
  const eligible = s.mix.filter(row=>plan.card_class===row.card ||
    plan.card_class==='mixed'&&['credit','debit'].includes(row.card));
  const coverage = eligible.reduce((sum,row)=>sum+row.share,0);
  if (!coverage) return {plan,coverage,subtotal:null,comparison:null,gaps:['No published pricing for the selected card mix']};
  const value = kind=>fees.get(kind)??0;
  const volume = eligible.reduce((sum,row)=>sum+row.volume,0);
  const count = eligible.reduce((sum,row)=>sum+row.count,0);
  const costs = ['processing','interchange','network'].reduce((sum,layer)=>
    sum+volume*value(layer+'_percent')/100+count*value(layer+'_fixed'),0);
  const factors={gateway_monthly:s.locations,authorization:s.count+s.authorizations,pci:s.locations,settlement:s.settlements,
    account_monthly:s.locations,terminal_monthly:s.machines,connectivity:s.machines,refund:s.refunds,dispute:s.disputes};
  const relevant = priceKinds.filter(kind=>kind!=='hardware'||s.machines>0).filter(kind=>!(kind in factors)||factors[kind]>0);
  const gaps=relevant.filter(kind=>!fees.has(kind)).map(kind=>kind.replaceAll('_',' '));
  if (coverage<100-0.00001) gaps.push('Rates do not cover the full card mix');
  if (fees.has('minimum_transaction')&&eligible.some(row=>row.ticket<value('minimum_transaction'))) gaps.push('Ticket below the published minimum');
  const subtotal=Object.keys(factors).reduce((total,key)=>total+factors[key]*value(key),Math.max(costs,value('monthly_minimum')*s.locations));
  const comparison=gaps.length?null:metrics(s,subtotal,value('hardware')*s.machines+value('setup')*s.locations+s.termination);
  const hasMonthlyCharge=[...variable,'monthly_minimum',...overhead.filter(kind=>factors[kind]>0)].some(kind=>fees.has(kind));
  return {plan,coverage,subtotal:hasMonthlyCharge?round(subtotal):null,comparison,gaps};
}

export const metricLabels = {
  monthly:'Monthly expense',annual:'Annual expense',effective:'Effective rate',monthlySavings:'Monthly savings',
  annualSavings:'Annual savings', investment:'Conversion investment',payback:'Payback in months',
  tco3:'Three-year total cost',tco5:'Five-year total cost',revenue:'Monthly LaundroCat revenue',
  contribution:'Monthly contribution',marginPercent:'Contribution margin'
};
export const dollars = value=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value);
export const formatMetric = (key,value) => value==null?'—':
  ['effective','marginPercent'].includes(key)?value.toFixed(2)+'%':key==='payback'?String(value):dollars(value);
