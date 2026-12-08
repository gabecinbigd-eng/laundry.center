import PDFDocument from 'pdfkit';
import { cash, primeSource, sbaPolicy, sbaTerms } from './valuation-views.mjs';
import { expenseFields } from './valuation.mjs';

const ink='#142c38', muted='#406071', accent='#116d80';
const x=38, right=754;
function title(doc,heading,subtitle){
  doc.font('Helvetica-Bold').fontSize(23).fillColor(ink).text(heading,x,37);
  doc.font('Helvetica').fontSize(10).fillColor(muted).text(subtitle,x,67,{width:right-x});
  doc.moveTo(x,87).lineTo(right,87).strokeColor('#bdd4da').stroke();
  doc.y=105;
}
function heading(doc,label){
  doc.moveDown(.55).font('Helvetica-Bold').fontSize(13).fillColor(accent).text(label,x);
}
function text(doc,value){
  doc.font('Helvetica').fontSize(10).fillColor(ink).text(value,x,doc.y,{width:right-x,lineGap:3});
}
function pairs(doc,rows,startY,left,width){
  let y=startY;
  for(const [label,value] of rows){
    doc.font('Helvetica').fontSize(9).fillColor(muted).text(label,left,y,{width:width-137,lineBreak:false,ellipsis:true});
    doc.font('Helvetica-Bold').fillColor(ink).text(String(value),left+width-133,y,{width:133,align:'right',lineBreak:false});
    doc.moveTo(left,y+13).lineTo(left+width,y+13).strokeColor('#e4edf0').stroke();y+=20;
  }
  return y;
}
function table(doc,headers,widths,rows){
  let y=doc.y;
  const total=widths.reduce((sum,width)=>sum+width,0);
  doc.rect(x,y,total,24).fill('#e4f1f4');
  const draw=(values,bold=false)=>{
    let left=x;
    for(const [index,value] of values.entries()){
      doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(8).fillColor(ink)
        .text(value,left+3,y+8,{width:widths[index]-7,align:index?'right':'left',lineBreak:false,ellipsis:true});
      left+=widths[index];
    }
    y+=21;
  };
  draw(headers,true);
  for(const [index,row] of rows.entries()){
    if(index%2===0) doc.rect(x,y,total,21).fill('#f3f7f8');
    draw(row);
  }
  doc.y=y+6;
}
const usd=cash;
const ratio=value=>value===null?'N/A':value.toFixed(2)+'x';

export function valuationPdf({location,values:v,result:r}){
  const doc=new PDFDocument({size:'LETTER',layout:'landscape',margin:x,info:{Title:'LaundroCat acquisition and cash-flow report',Author:'LaundroCat'}});
  const subtitle=location.name+'  |  '+[location.city,location.region].filter(Boolean).join(', ')+'  |  USD  |  Projection starts '+v.startMonth.slice(0,7);
  title(doc,'Acquisition valuation and financing',subtitle);
  const y1=pairs(doc,[
    ['Estimated offer range',usd(r.low)+' to '+usd(r.high)],['Price modeled',usd(r.offer)],
    ['Annual normalized operating profit',usd(r.annualProfit)],['Earnings multiples',v.lowMultiple+'x to '+v.highMultiple+'x'],
    ['Real estate included',usd(r.propertyValue)],['Annual property NOI',usd(v.propertyNoi)],
    ['Equipment value after condition adjustment',usd(r.equipmentValue)],['Equipment added to offer range',usd(r.includedEquipment)],
    ['Immediate repairs budget',usd(r.repairs)],['Repair discount in offer range',usd(r.repairDiscount)],
    ['Opening working capital',usd(v.workingCapital)],
  ],105,x,346);
  const y2=pairs(doc,[
    ['Total project uses before closing fees',usd(r.project)],['Upfront closing / lender fees',usd(v.fees)],
    ['SBA 7(a) equity contribution',usd(r.sbaEquity)],['Separate equipment down payment',usd(r.equipmentEquity)],
    ['Estimated cash at closing',usd(r.cashAtClose)],['SBA 7(a) principal',usd(r.sbaPrincipal)],
    ['SBA annual rate / term',r.apr.toFixed(2)+'% / '+v.sbaYears+' years'],['SBA monthly debt service',usd(r.sbaPayment)],
    ['Equipment principal / payment',usd(r.equipmentPrincipal)+' / '+usd(r.equipmentPayment)],
    ['Equipment rate / term',v.equipmentRate.toFixed(2)+'% / '+v.equipmentYears+' years'],
    ['Combined monthly debt service',usd(r.debt)],['Projected year-one operating DSCR',ratio(r.coverage)],
  ],105,404,350);
  doc.y=Math.max(y1,y2)+3;
  heading(doc,'Finance basis');
  text(doc,`SBA equity assumption ${v.sbaDown}%. Base rate ${v.prime}% plus ${v.spread} percentage points. ${v.quotedRate===null?'Rate modeled as variable.':'Lender-quoted APR overrides base plus spread.'} ${r.sbaPrincipal?'Published variable ceiling at the entered base and modeled principal: '+r.maximumApr.toFixed(2)+'%. ':''}These are planning estimates. Confirm lender terms and eligible uses.`);
  for(const warning of r.warnings) text(doc,'• '+warning);
  heading(doc,'Reference links');
  for(const [label,url] of [['SBA 7(a) terms and rate limits',sbaTerms],['SBA loan origination policy',sbaPolicy],['Federal Reserve bank prime series',primeSource]]){
    doc.font('Helvetica').fontSize(9).fillColor(accent).text(label,x,doc.y,{link:url,underline:true});
  }

  doc.addPage();
  title(doc,'12-month projected cash flow',subtitle);
  text(doc,'Monthly operating cash includes net property income when included. Sales needed is the level required to cover costs, scheduled debt, and the modeled cash surplus target.');
  doc.moveDown(.5);
  table(doc,['Month','Opening','Sales','Property','Op. costs','Loan pmt.','Startup','Tax/reserve','Net cash','Ending','Sales need'],
    [58,65,67,58,64,64,60,68,67,72,73],r.months.map(row=>[row.start.slice(0,7),
      ...[row.opening,row.revenue,r.propertyIncome,row.expenses,row.debt,row.startup,row.reserve+row.tax,row.net,row.cash,row.needed].map(usd)]));
  const annual=r.annual;
  text(doc,`Year one   Sales ${usd(annual.revenue)}     Operating expenses ${usd(annual.expenses)}     Debt service ${usd(annual.debt)}     Net cash ${usd(annual.net)}`);
  text(doc,`New services   Sales ${usd(annual.addRevenue)}     Operating costs ${usd(annual.addCost)}     Launch outlays ${usd(annual.startup)}`);
  text(doc,`Opening working capital ${usd(v.workingCapital)}     Ending cash ${usd(r.months.at(-1).cash)}     Monthly cash surplus target ${usd(v.cashTarget)}`);

  doc.addPage();
  title(doc,'Operating assumptions and expansion plan',subtitle);
  text(doc,`Core monthly sales ${usd(r.coreRevenue)} using ${v.method==='turns'?'paid machine turns':'owner-entered recorded sales'}. Other recurring monthly sales ${usd(v.otherRevenue)}. Daily turns estimate ${v.washers} washers × ${v.washerTurns} cycles × $${v.washerPrice.toFixed(2)} and ${v.dryers} dryers × ${v.dryerTurns} cycles × $${v.dryerPrice.toFixed(2)}, over ${v.days} operating days per month.`);
  heading(doc,'Monthly expense assumptions');
  text(doc,Object.entries(expenseFields).map(([key,label])=>label+' '+usd(v[key])).join('  |  ')+'  |  Variable operating cost '+v.variableRate+'% of core sales.');
  heading(doc,'Scheduled service expansions');
  if(!v.expansions.length) text(doc,'No service expansions entered.');
  for(const row of v.expansions){
    if(doc.y>520){doc.addPage();title(doc,'Service expansions continued',subtitle);}
    text(doc,`${row.start}   ${row.name}   |   ${usd(row.revenue)}/mo sales   |   ${usd(row.cost)}/mo expense   |   ${usd(row.startup)} startup cost`);
  }
  heading(doc,'Owner’s notes and records');
  text(doc,v.notes || 'No additional assumptions provided.');
  text(doc,'This report is a projection. Attach payment reports, collection logs, bank statements, historical financials and lender-requested supporting records separately.');
  if(v.equipment.length){
    for(let i=0;i<v.equipment.length;i+=18){
      doc.addPage();title(doc,'Equipment valuation and immediate repairs',subtitle);
      table(doc,['Machine or group','Qty','Resale per unit','Condition','Repairs per unit'],[390,56,92,78,100],
        v.equipment.slice(i,i+18).map(row=>[row.name,String(row.quantity),usd(row.resale),row.condition+'%',usd(row.repair)]));
      text(doc,'Condition-adjusted equipment value: '+usd(r.equipmentValue)+'   |   Immediate repair budget: '+usd(r.repairs));
    }
  }
  return doc;
}
