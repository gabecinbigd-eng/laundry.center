import { assumptions, benchmark, currentAndProposal, dollars, formatMetric, metricLabels, readScenario } from './payment-savings-model.mjs';

const root=document.querySelector('[data-savings]');
const form=root.querySelector('[data-calculator]');
const get=name=>form.elements.namedItem(name);
const mix=root.querySelector('[data-mix-rows]');
const add=root.querySelector('[data-add-ticket]');
const result=root.querySelector('[data-result]');
const status=root.querySelector('[data-savings-status]');
const download=root.querySelector('[data-proposal]');
const downloadStatus=root.querySelector('[data-pdf-status]');
const lead=root.querySelector('[data-lead-link]');
let plans=[];
let rateState='loading';
let lastInput=null;
let downloading=false;

function node(tag,text,className) {
  const element=document.createElement(tag);
  if (text!=null) element.textContent=text;
  if (className) element.className=className;
  return element;
}

function appendMix(card,share,ticket) {
  const row=root.querySelector('[data-ticket-row]').content.firstElementChild.cloneNode(true);
  row.querySelector('[data-card]').value=card;
  row.querySelector('[data-share]').value=share;
  row.querySelector('[data-ticket]').value=ticket;
  row.querySelector('[data-remove-ticket]').addEventListener('click',()=>{
    row.remove();
    add.disabled=mix.children.length>=12;
    render();
  });
  mix.append(row);
  add.disabled=mix.children.length>=12;
}
appendMix('debit',40,3);
appendMix('credit',50,4.4);
appendMix('commercial',10,6);
add.addEventListener('click',()=>{appendMix('credit',0,4);render();});

function inputValues() {
  const raw={activity:get('activity').value,basis:get('basis').value,distributed:get('distributed').checked,
    manual:get('manual').checked&&get('confirmProposal').checked,economics:false,quoteType:get('quoteType').value};
  for (const key of Object.keys(assumptions)) raw[key]=get(key)?.value??assumptions[key][1];
  raw.mix=[...mix.children].map(row=>({
    card:row.querySelector('[data-card]').value,share:row.querySelector('[data-share]').value,ticket:row.querySelector('[data-ticket]').value,
    ...Object.fromEntries([...row.querySelectorAll('[data-tier-fee]')].map(field=>[field.dataset.tierFee,field.value]))
  }));
  return raw;
}

get('salesPerMachine').addEventListener('input', event => {
  if (Number(get('machines').value)>0) get('sales').value=(Number(event.target.value)*Number(get('machines').value)).toFixed(2);
});

function chart(entries,title,metric) {
  const wrapper=node('div',null,'savings-chart');
  wrapper.append(node('h3',title));
  const maximum=Math.max(1,...entries.map(([,entry])=>entry[metric]));
  for (const [label,entry] of entries) {
    const row=node('div',null,'savings-chart-row');
    row.append(node('span',label),node('strong',dollars(entry[metric])));
    const meter=node('meter');
    meter.min=0;
    meter.max=maximum;
    meter.value=entry[metric];
    meter.setAttribute('aria-label',label+' · '+title);
    row.append(meter);
    wrapper.append(row);
  }
  return wrapper;
}

function facts(label,values) {
  const section=node('section',null,'savings-result-card');
  section.append(node('h3',label));
  const list=node('dl');
  for (const [key,value] of Object.entries(values)) {
    const row=node('div');
    row.append(node('dt',metricLabels[key]),node('dd',formatMetric(key,value)));
    list.append(row);
  }
  section.append(list);
  return section;
}

function evidence(block,plan) {
  const details=node('details');
  details.append(node('summary','Published rate sources'));
  const list=node('ul');
  for (const fee of plan.fees) {
    const item=node('li',fee.kind.replaceAll('_',' ')+' · '+(fee.kind.endsWith('percent')?fee.amount+'%':dollars(fee.amount))+' · ');
    const link=node('a',fee.source);
    link.href=fee.url;
    link.target='_blank';
    link.rel='noopener noreferrer';
    item.append(link,document.createTextNode(' · Checked '+fee.observed+(fee.from?' · Effective '+fee.from:' · Start unpublished')+
      (fee.through?' · Through '+fee.through:'')));
    list.append(item);
  }
  details.append(list);
  block.append(details);
}

function render() {
  const raw=inputValues();
  if (document.activeElement!==get('salesPerMachine')) {
    get('salesPerMachine').value=Number(raw.machines)>0 && Number(raw.sales)>0 ? (raw.sales/raw.machines).toFixed(2) : '';
  }
  const useTickets=raw.basis==='ticket';
  get('ticket').readOnly=!useTickets||raw.distributed;
  get('count').readOnly=useTickets;
  root.querySelector('[data-mix]').hidden=!raw.distributed;
  root.querySelector('[data-manual]').hidden=!get('manual').checked;
  for (const slider of root.querySelectorAll('[data-field]')) {
    const field=get(slider.dataset.field);
    slider.disabled=field.readOnly;
    if (field.value) slider.value=field.value;
  }
  const scenario=readScenario(raw);
  result.replaceChildren();
  download.disabled=!scenario||downloading;
  lastInput=scenario?raw:null;
  if (!scenario) {
    status.textContent='Check your inputs. Card shares must total 100%, and the weighted ticket size must match sales divided by the transaction count when you enter a count.';
    return;
  }
  if (get('ticket').readOnly) get('ticket').value=scenario.ticket.toFixed(4);
  if (get('count').readOnly) get('count').value=scenario.count;
  if (lead) {
    const params=new URLSearchParams({activity:scenario.activity,machines:scenario.machines,locations:scenario.locations,sales:scenario.sales.toFixed(2)});
    lead.href='/payment-savings/request?'+params;
  }
  status.textContent=scenario.count.toLocaleString()+' estimated transactions per month at '+dollars(scenario.ticket)+' on average.';
  const {current,proposal}=currentAndProposal(scenario);
  const proposalLabel=scenario.quoteType==='quote'?'Entered negotiated quotation estimate':'Entered what-if proposal';
  const benchmarks=plans.map(plan=>benchmark(scenario,plan)).filter(Boolean);
  const plotted=[['Current processor',current]];
  if (proposal) plotted.push([proposalLabel,proposal]);
  for (const row of benchmarks) if (row.comparison) plotted.push([row.plan.provider+' · published',row.comparison]);
  result.append(chart(plotted,'Monthly cost comparison','monthly'));
  if (plotted.length>1) result.append(chart(plotted,'Five-year ownership cost','tco5'));
  result.append(facts('Current processor',current));
  if (proposal) result.append(facts(proposalLabel,proposal));
  else result.append(node('p',get('manual').checked?'Confirm your entered costs to compare this proposal.':'Enter a proposal to model hardware costs, payback and LaundroCat revenue.'));
  const providerSection=node('section',null,'savings-provider-costs');
  providerSection.append(node('h3','Published processor benchmarks'));
  if (rateState==='loading') providerSection.append(node('p','Loading published rates…'));
  else if (rateState==='error') providerSection.append(node('p','Published rates are temporarily unavailable.'));
  else if (!benchmarks.length) providerSection.append(node('p','No verified published rate record is available for this payment channel.'));
  for (const row of benchmarks) {
    const title=row.plan.provider+' · '+row.plan.name;
    const block=row.comparison?facts(title,row.comparison):node('section',null,'savings-result-card');
    if (!row.comparison) {
      block.append(node('h4',title),node('p',row.subtotal==null?'No comparable charges for this card mix.':
        dollars(row.subtotal)+' in known monthly charges covering '+Number(row.coverage.toFixed(2))+'% of transactions. Full cost and savings are unavailable.'));
      const gaps=node('details');
      gaps.append(node('summary','Missing or inapplicable fees'),node('p',row.gaps.join(', ')));
      block.append(gaps);
    }
    evidence(block,row.plan);
    providerSection.append(block);
  }
  result.append(providerSection);
}

form.addEventListener('submit',event=>event.preventDefault());
form.addEventListener('input',event=>{
  if (event.target.matches('[data-field]')) get(event.target.dataset.field).value=event.target.value;
  render();
});
download.addEventListener('click',async()=>{
  if (!lastInput||downloading) return;
  downloading=true;
  download.disabled=true;
  downloadStatus.textContent='Preparing estimate…';
  try {
    const response=await fetch('/payment-savings/proposal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(lastInput)});
    if (!response.ok) throw new Error();
    const url=URL.createObjectURL(await response.blob());
    const link=node('a');
    link.href=url;
    link.download='laundrocat-payment-estimate.pdf';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    downloadStatus.textContent='Estimate ready.';
  } catch {
    downloadStatus.textContent='The estimate could not be downloaded. Please try again.';
  } finally {
    downloading=false;
    download.disabled=!lastInput;
  }
});
render();
fetch('/payment-savings/rates').then(async response=>{
  if (!response.ok) throw new Error();
  ({plans}=await response.json());
  rateState='ready';
}).catch(()=>{rateState='error';}).finally(render);
