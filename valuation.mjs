import { addMonths, dateOnly } from './fleet.mjs';

export const expenseFields={
  rent:'Rent or market rent', labor:'Payroll and payroll taxes', utilities:'Water, sewer, gas and electric',
  insurance:'Insurance, permits and licenses', maintenance:'Routine maintenance', supplies:'Supplies and cleaning', other:'Other operating expenses',
};
export const inputs={
  recordedRevenue:'Recorded monthly sales',washers:'Revenue-producing washers',washerTurns:'Paid washer cycles per day per machine',
  washerPrice:'Average washer vend price',dryers:'Revenue-producing dryers',dryerTurns:'Paid dryer cycles per day per machine',
  dryerPrice:'Average revenue per paid dryer cycle',days:'Operating days per month',otherRevenue:'Other monthly service revenue',
  ...expenseFields,variableRate:'Variable costs (% of core sales)',lowMultiple:'Low profit multiple',highMultiple:'High profit multiple',
  equipmentFactor:'Equipment value multiplier',propertyOverride:'Property value override',propertyNoi:'Annual property NOI',
  capRate:'Property cap rate (%)',offer:'Purchase price to model',workingCapital:'Opening working capital',fees:'Closing / lender fees paid in cash',
  cashTarget:'Target monthly cash surplus',monthlyReserve:'Monthly capital reserve',monthlyTax:'Estimated monthly income taxes',
  sbaDown:'SBA project equity (%)',prime:'Base / prime rate (%)',spread:'Lender spread (percentage points)',quotedRate:'Lender-quoted annual rate (%)',
  sbaYears:'SBA loan term (years)',equipmentLoanBudget:'Equipment cost allocated to separate financing',
  equipmentDown:'Equipment down payment (%)',equipmentRate:'Equipment loan annual rate (%)',equipmentYears:'Equipment loan term (years)',
};
export const defaults={
  days:30,lowMultiple:2,highMultiple:4,equipmentFactor:1,capRate:8,sbaDown:10,prime:7,spread:3,sbaYears:10,
  equipmentDown:20,equipmentRate:10,equipmentYears:5,method:'records',equipmentMode:'embedded',
};
const nullable=new Set(['offer','propertyOverride','quotedRate']);
const percentages=new Set(['variableRate','sbaDown','equipmentDown']);
const years=new Set(['sbaYears','equipmentYears']);
const clean=(value,max=120)=>typeof value==='string'?value.trim().slice(0,max):'';
const list=value=>value===undefined?[]:Array.isArray(value)?value:[value];
export function readValuation(body){
  const errors=[];
  const number=(value,label,max=1e9,empty=0)=>{
    if (value==='' || value===undefined) return empty;
    if (typeof value!=='string' || !/^\d+(?:\.\d{1,4})?$/.test(value) || Number(value)>max) {
      errors.push('Enter a valid amount for '+label+'.');
      return empty;
    }
    return Number(value);
  };
  const values={};
  for (const [key,label] of Object.entries(inputs)){
    values[key]=number(body[key],label,percentages.has(key)?100:years.has(key)?25:key==='days'?31:1e9,nullable.has(key)?null:0);
  }
  values.method=['records','turns'].includes(body.method)?body.method:'records';
  values.equipmentMode=['embedded','separate','excluded'].includes(body.equipmentMode)?body.equipmentMode:'embedded';
  values.includeProperty=body.includeProperty==='1';
  values.deductRepairs=body.deductRepairs==='1';
  values.startMonth=dateOnly(clean(body.startMonth,7)+'-01');
  values.notes=clean(body.notes,1800);
  if (!values.startMonth || values.startMonth<'1900-01-01' || values.startMonth>'9998-12-01') errors.push('Choose a valid first projection month.');
  if (values.highMultiple<values.lowMultiple) errors.push('The high profit multiple must be at least the low multiple.');
  if (values.variableRate>=100) errors.push('Variable costs must be less than 100% of core sales.');
  if ([...years].some(key=>!Number.isInteger(values[key]) || values[key]<1)) errors.push('Enter loan terms from 1 to 25 years.');
  if (values.includeProperty && values.propertyOverride===null && !values.capRate) errors.push('Enter a cap rate or a property value override.');

  const eq=Object.fromEntries(['equipmentName','quantity','resale','condition','repair'].map(key=>[key,list(body[key])]));
  const equipmentCount=Math.max(...Object.values(eq).map(rows=>rows.length));
  values.equipment=Array.from({length:Math.min(equipmentCount,100)},(_,i)=>({
    name:clean(eq.equipmentName[i]),quantity:number(eq.quantity[i],'equipment quantity',1000,1),
    resale:number(eq.resale[i],'equipment resale value'),condition:number(eq.condition[i],'equipment condition (%)',100,100),
    repair:number(eq.repair[i],'repair cost per unit'),
  })).filter(row=>row.name || row.resale || row.repair);
  if (values.equipment.some(row=>!row.name)) errors.push('Name each equipment entry with a value or repair cost.');
  const ex=Object.fromEntries(['serviceName','startDate','serviceRevenue','serviceCost','startupCost'].map(key=>[key,list(body[key])]));
  const expansionCount=Math.max(...Object.values(ex).map(rows=>rows.length));
  values.expansions=Array.from({length:Math.min(expansionCount,15)},(_,i)=>({
    name:clean(ex.serviceName[i]),start:dateOnly(ex.startDate[i]),revenue:number(ex.serviceRevenue[i],'new service monthly revenue'),
    cost:number(ex.serviceCost[i],'new service monthly cost'),startup:number(ex.startupCost[i],'new service startup cost'),
  })).filter(row=>row.name || row.start || row.revenue || row.cost || row.startup);
  if (values.expansions.some(row=>!row.name || !row.start)) errors.push('Enter a service name and start date for each expansion.');
  if (values.equipment.some(row=>!Number.isInteger(row.quantity)||row.quantity<1)) errors.push('Use a positive whole number for equipment quantities.');
  if (equipmentCount>100 || expansionCount>15) errors.push('Use up to 100 equipment rows and 15 service expansions.');
  return {values,errors:[...new Set(errors)]};
}
export function amortization(principal,apr,years){
  if (!principal) return 0;
  const n=years*12, r=apr/1200;
  return r?principal*r/(1-(1+r)**(-n)):principal/n;
}
const sbaMaxSpread=principal=>principal<=50000?6.5:principal<=250000?6:principal<=350000?4.5:3;

export function estimateValuation(v){
  const monthlyTurns=v.days*(v.washers*v.washerTurns*v.washerPrice+v.dryers*v.dryerTurns*v.dryerPrice);
  const coreRevenue=(v.method==='turns'?monthlyTurns:v.recordedRevenue)+v.otherRevenue;
  const fixedCosts=Object.keys(expenseFields).reduce((sum,key)=>sum+v[key],0);
  const variable=v.variableRate/100;
  const coreProfit=coreRevenue*(1-variable)-fixedCosts;
  const annualProfit=coreProfit*12;
  const equipmentValue=v.equipment.reduce((sum,row)=>sum+row.quantity*row.resale*row.condition/100,0);
  const repairs=v.equipmentMode==='excluded'?0:v.equipment.reduce((sum,row)=>sum+row.quantity*row.repair,0);
  const propertyValue=v.includeProperty?(v.propertyOverride??v.propertyNoi*100/v.capRate):0;
  const includedEquipment=v.equipmentMode==='separate'?equipmentValue*v.equipmentFactor:0;
  const repairDiscount=v.deductRepairs?repairs:0;
  const assess=multiple=>Math.max(0,annualProfit)*multiple+propertyValue+includedEquipment;
  const low=Math.max(0,assess(v.lowMultiple)-repairDiscount);
  const high=Math.max(0,assess(v.highMultiple)-repairDiscount);
  const offer=v.offer??(low+high)/2;
  const project=offer+repairs+v.workingCapital;
  const maxEquipmentAllocation=Math.min(offer,equipmentValue*v.equipmentFactor);
  const equipmentAllocation=v.equipmentMode==='excluded'?0:Math.min(v.equipmentLoanBudget,maxEquipmentAllocation);
  const equipmentEquity=equipmentAllocation*v.equipmentDown/100;
  const equipmentPrincipal=equipmentAllocation-equipmentEquity;
  const sbaProject=project-equipmentAllocation;
  // Plan for the requested contribution on the full project without counting separate loan proceeds as equity.
  const sbaEquity=Math.min(sbaProject,Math.max(0,project*v.sbaDown/100-equipmentEquity));
  const sbaPrincipal=sbaProject-sbaEquity;
  const maximumApr=v.prime+sbaMaxSpread(sbaPrincipal);
  const apr=v.quotedRate??(v.prime+v.spread);
  const sbaPayment=amortization(sbaPrincipal,apr,v.sbaYears);
  const equipmentPayment=amortization(equipmentPrincipal,v.equipmentRate,v.equipmentYears);
  const debt=sbaPayment+equipmentPayment;
  const cashAtClose=sbaEquity+equipmentEquity+v.fees;
  const annualPropertyIncome=v.includeProperty?v.propertyNoi:0;
  const propertyIncome=annualPropertyIncome/12;
  const operations=coreRevenue-coreProfit;
  const warnings=[];
  if (v.equipmentLoanBudget>equipmentAllocation) warnings.push('Separate equipment financing was limited to the equipment value included in this deal and the purchase price.');
  if (sbaPrincipal>5000000) warnings.push('The modeled SBA principal exceeds the standard 7(a) $5 million program maximum.');
  if (sbaPrincipal && v.quotedRate===null && apr>maximumApr) warnings.push('The modeled variable APR exceeds the published size-tier maximum for the entered base rate.');
  if (sbaPrincipal && v.sbaYears>10 && !v.includeProperty) warnings.push('Confirm the SBA term with the lender. Longer terms usually depend on eligible real estate or qualifying equipment.');
  if (annualProfit<0) warnings.push('Core operations project a loss. The earnings component of the price range is zero.');
  let cash=v.workingCapital;
  const months=Array.from({length:12},(_,i)=>{
    const start=addMonths(v.startMonth,i), end=addMonths(start,1);
    let addRevenue=0,addCost=0,startup=0;
    for (const row of v.expansions) {
      if (!row.start || row.start>=end) continue;
      const days=(Date.parse(end)-Date.parse(start))/86400000;
      const share=row.start<=start?1:(Date.parse(end)-Date.parse(row.start))/86400000/days;
      addRevenue+=row.revenue*share;addCost+=row.cost*share;
      if (row.start>=start) startup+=row.startup;
    }
    const revenue=coreRevenue+addRevenue, expenses=operations+addCost;
    const operating=revenue+propertyIncome-expenses;
    const serviceDebt=(i<v.sbaYears*12?sbaPayment:0)+(i<v.equipmentYears*12?equipmentPayment:0);
    const outflows=startup+v.monthlyReserve+v.monthlyTax;
    const net=operating-serviceDebt-outflows;
    const needed=Math.max(0,(fixedCosts+addCost+outflows+serviceDebt+v.cashTarget-propertyIncome-addRevenue)/(1-variable))+addRevenue;
    const opening=cash;
    cash+=net;
    return {start,revenue,expenses,operating,debt:serviceDebt,addRevenue,addCost,startup,reserve:v.monthlyReserve,tax:v.monthlyTax,net,opening,cash,needed};
  });
  if (months.some(row=>row.cash<0)) warnings.push('Projected cash runs below zero. Review revenue assumptions, funding, and expansion timing.');
  const annual=Object.fromEntries(['revenue','expenses','operating','debt','addRevenue','addCost','startup','reserve','tax','net']
    .map(key=>[key,months.reduce((sum,row)=>sum+row[key],0)]));
  return {monthlyTurns,coreRevenue,fixedCosts,coreProfit,annualProfit,equipmentValue,repairs,propertyValue,includedEquipment,repairDiscount,low,high,offer,
    project,sbaEquity,equipmentEquity,sbaPrincipal,equipmentPrincipal,maximumApr,apr,sbaPayment,equipmentPayment,debt,cashAtClose,
    propertyIncome,months,annual,warnings,coverage:annual.debt?annual.operating/annual.debt:null};
}
