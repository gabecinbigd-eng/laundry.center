import PDFDocument from 'pdfkit';
import { financeScenario, fromJson, stageLabel } from './equipment-financing.mjs';

const ink = '#142c38', accent = '#116d80', soft = '#e3eff2';
const left = 46, width = 520;

export function equipmentFinancingPdf({loan,lender,location,fleet,valuation}) {
  const doc = new PDFDocument({size:'LETTER',margin:left,info:{Title:'LaundroCat equipment financing packet',Author:'LaundroCat'}});
  const format = currency=>new Intl.NumberFormat('en-US',{style:'currency',currency:currency||'USD'});
  const money = value=>value==null?'Not supplied':format(loan.currency).format(value/100);
  let page = 1;
  function title(text,subtitle) {
    doc.font('Helvetica-Bold').fontSize(22).fillColor(ink).text(text,left,44,{width});
    doc.moveDown(.35).font('Helvetica').fontSize(10).fillColor(accent).text(subtitle,{width});
    doc.moveDown(.7);
  }
  function footer() {
    const y=doc.y;
    doc.font('Helvetica').fontSize(8).fillColor(accent).text('LaundroCat  |  Confidential financing packet  |  '+page,left,755,{lineBreak:false});
    doc.y=y;
  }
  function section(text) {
    doc.moveDown(.45).font('Helvetica-Bold').fontSize(12).fillColor(accent).text(text,{width});
    doc.moveDown(.3);
  }
  function line(text) {
    doc.font('Helvetica').fontSize(10).fillColor(ink).text(text,{width,lineGap:2});
  }
  function facts(rows) {
    for (const [label,value] of rows) {
      doc.font('Helvetica').fontSize(10);
      const height = Math.max(doc.heightOfString(label,{width:185}),doc.heightOfString(String(value),{width:305}))+10;
      if (doc.y+height>730) {
        footer(); doc.addPage(); page++;
        title('Financing packet, continued',loan.title);
      }
      const y=doc.y;
      doc.rect(left,y,width,height).fill(soft);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text(label,left+8,y+5,{width:185});
      doc.font('Helvetica').text(String(value),left+199,y+5,{width:305});
      doc.x=left;
      doc.y=y+height+2;
    }
  }
  const scenario = fromJson(loan.scenario);
  const projection = financeScenario(scenario);
  title('Equipment financing packet',loan.title);
  line('Application #'+loan.id+'  |  '+stageLabel(loan.stage)+'  |  '+lender.name);
  section('Business and location');
  facts([
    ['Workspace',location.organization || location.name],
    ['Operating location',location.name],
    ['Address',[location.address_line_1,location.address_line_2,location.city,location.region,location.postal_code,location.country].filter(Boolean).join(', ')],
    ['Office phone',location.office_phone || 'Not supplied'],
    ['Services and amenities',[...(location.services||[]),...(location.amenities||[]),location.other_offerings]
      .filter(Boolean).map(value=>value.replaceAll('_',' ')).join(', ') || 'Not supplied'],
  ]);
  section('Equipment purchase projection');
  facts([
    ['Equipment cost / down payment',money(scenario.equipment)+' / '+money(scenario.down)],
    ['Financed principal',money(projection.principal)],
    ['Term / annual interest rate',scenario.months+' months / '+(scenario.rate===null?'Not supplied':scenario.rate+'%')],
    ['Added monthly revenue / costs',money(scenario.revenue)+' / '+money(scenario.operating)],
    ['Estimated monthly payment',money(projection.payment)],
    ['Added cash flow after debt',money(projection.afterDebt)],
    ['Simple equipment payback',projection.payback===null?'No positive operating contribution':projection.payback.toFixed(1)+' months'],
    ['Lender application reference',loan.lender_reference || 'Not supplied'],
  ]);
  line('Owner-entered planning assumptions. Payments model fixed-rate monthly amortization and exclude fees.');
  footer();
  doc.addPage(); page++;
  title('Valuation and registered fleet',location.name);
  section('Saved valuation scenario');
  if (valuation) {
    const usd=format('USD');
    facts([
      ['Estimated offer range (USD)',usd.format(valuation.low)+' to '+usd.format(valuation.high)],
      ['Normalized annual profit (USD)',usd.format(valuation.annualProfit)],
      ['Condition-adjusted fleet value (USD)',usd.format(valuation.equipmentValue)],
      ['Estimated repairs budget (USD)',usd.format(valuation.repairs)],
    ]);
    line('Planning figures from the saved location valuation.');
  } else {
    line('No valuation scenario saved for this location.');
  }
  section('Registered equipment');
  if (!fleet.length) line('No machines registered at this location.');
  for (const asset of fleet) {
    const model = [asset.brand,asset.model_number].filter(Boolean).join(' ') || 'Model not supplied';
    const purchase = asset.price_paid==null?'Purchase price not supplied':format(asset.purchase_currency).format(asset.price_paid);
    facts([[asset.name,[model,asset.serial_number?'Serial '+asset.serial_number:null,purchase].filter(Boolean).join('  |  ')]]);
  }
  footer();
  return doc;
}
