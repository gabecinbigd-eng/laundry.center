import { query, transaction } from './db.mjs';
import { escape as e } from './views.mjs';
import { topics, feeKinds, stages, queueStatuses, channels, cardClasses, payoutBases,
  oneOf, valueText, day, decimal, httpsUrl, chicagoDay, scenarioFields, parseScenario, comparePlan, rankedPlans
} from './payment-research.mjs';

const root = '/catalog/payments';
const id = value => /^[1-9]\d{0,9}$/.test(String(value)) && Number(value)<=2147483647 ? Number(value) : null;
const label = value => String(value??'').replaceAll('_',' ');
const heading = value => label(value).replace(/^./,letter=>letter.toUpperCase());
const opts = (values,selected) => values.map(value=>Array.isArray(value)?value:[value,heading(value)])
  .map(([key,name])=>`<option value="${e(key)}"${String(key)===String(selected)?' selected':''}>${e(name)}</option>`).join('');
const select = (name,title,values,selected) =>
  `<label>${e(title)}<select name="${name}" required>${opts(values,selected)}</select></label>`;
const field = (name,title,{type='text',value='',required=true,max=700}={}) =>
  `<label>${e(title)}<input name="${name}" type="${type}" value="${e(value)}" maxlength="${max}"${required?' required':''}></label>`;
const notes = (title,value='',required=false) =>
  `<label>${e(title)}<textarea name="notes" maxlength="4000"${required?' required':''}>${e(value)}</textarea></label>`;
const link = (url,title) => httpsUrl(url)?`<a href="${e(url)}" rel="noreferrer">${e(title)}</a>`:'';
const table = (heads,rows) => `<div class="panel part-grid"><table><thead><tr>${heads.map(head=>`<th scope="col">${e(head)}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const money = value => value===null?'Unknown':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value);
const errorText = 'Check the required values, dates, and references. Use records from this provider.';
const back = `<p><a href="/catalog/admin">Catalog administration</a> · <a href="${root}">Payment partnerships</a></p>`;
const form = (user,action,content,button) => `<form class="panel stack" method="post" action="${action}">
  <input type="hidden" name="csrf" value="${e(user.csrf)}">${content}<button>${e(button)}</button></form>`;
const edit = (title,content) => `<details class="panel"><summary>${e(title)}</summary>${content}</details>`;
const plansSQL = `SELECT p.*,v.name AS provider,s.observed_on FROM payment_processing_plans p
  JOIN payment_providers v ON v.id=p.provider_id JOIN payment_research_sources s ON s.id=p.source_id`;
const feesSQL = `SELECT f.*,s.title,s.url,s.observed_on,ending.url AS end_url FROM payment_fee_schedules f
  JOIN payment_research_sources s ON s.id=f.source_id LEFT JOIN payment_research_sources ending ON ending.id=f.end_source_id`;
const agreementsSQL = `SELECT a.*,s.title,s.url,s.observed_on,ending.url AS end_url FROM payment_commercial_agreements a
  JOIN payment_research_sources s ON s.id=a.source_id LEFT JOIN payment_research_sources ending ON ending.id=a.end_source_id`;

function dashboard(providers,input,scenario,results,invalid,user) {
  const ranked = rankedPlans(results);
  const costOnly = results.filter(row=>row.cost!==null && row.payout===null);
  const rest = results.filter(row=>row.cost===null);
  const rows = [...ranked,...costOnly,...rest];
  return `<section class="section">${back}<h1>Payment partnerships</h1><p><a href="/catalog/payments/acquisition">Partnership acquisition</a> · <a href="/catalog/payments/requests">Review rate requests</a> · <a href="/payment-savings">Public savings calculator</a></p>
    <p>Research, qualify and compare payment providers for commercial laundry.</p>
    <h2>Provider research queue</h2>
    ${table(['Priority','Provider','Evaluation focus','Qualification','Open topics','Next review'],providers.map(p=>[
      e(p.priority),`<a href="${root}/${p.id}">${e(p.name)}</a>`,e(p.focus),e(heading(p.stage)),e(p.open_topics??0),e(p.next_review??'Unscheduled')
    ]))}
    ${edit('Add a provider',form(user,root+'/new',field('name','Provider name',{max:150})+field('slug','Short key, lowercase letters and hyphens',{max:100})+
      field('website','Official website',{type:'url'})+field('focus','Evaluation focus',{max:180})+notes('Corporate information','',true),'Add provider'))}
    <h2>Monthly merchant cost and LaundroCat revenue</h2>
    <p>Ask each acquirer to confirm the merchant category and small-ticket eligibility for the proposed terminal, card and ticket size. <a rel="noreferrer" href="https://usa.visa.com/content/dam/VCOM/download/merchants/visa-merchant-data-standards-manual.pdf">Visa merchant category guidance</a> · <a rel="noreferrer" href="https://www.mastercard.us/content/dam/public/mastercardcom/na/us/en/smb/documents/merchant-rates-2025-2026.pdf">Mastercard 2025–2026 interchange reference</a></p>
    <p>Compare one US card class and payment channel at a time. Fixed charges use the entered event counts. Hardware and setup are spread over the selected term. A ranking requires a complete dated quote or contract schedule and an executed recurring payout. Lower merchant cost ranks first, with higher recurring revenue breaking ties.</p>
    <form class="panel stack" action="${root}" method="get"><div class="grid two">
    ${field('date','Compare as of',{type:'date',value:input.date})}
    ${select('channel','Payment channel',channels,input.channel)}
    ${select('card','Card class',[...cardClasses.map(key=>[key,key==='mixed'?'Bundled domestic benchmark':heading(key)])],input.card)}
    ${Object.entries(scenarioFields).map(([key,[title,fallback]])=>field(key,title,{value:input[key]??fallback})).join('')}
    </div><button>Compare plans</button></form>
    ${invalid?'<p role="alert">Check ticket size, counts, and comparison date.</p>':''}
    ${scenario?`<p>${ranked.length?'The ranking uses comparable plans with documented recurring terms.':'No plan currently qualifies for a financial ranking in this scenario.'}</p>
      <p>Known charges may cover only part of a merchant’s bill. When both amounts are available, use the cost and payout columns to compare the trade-off.</p>
      ${rows.length?table(['Rank','Provider and plan','Monthly merchant total','Known monthly charges','Monthly LaundroCat revenue','Missing evidence'],
        rows.map(row=>[ranked.includes(row)?e(ranked.indexOf(row)+1):'—',
          `<a href="${root}/${row.plan.provider_id}">${e(row.plan.provider)}</a><small>${e(row.plan.name)} · ${e(heading(row.plan.basis))}</small>`,
          money(row.cost),money(row.hasRates?row.subtotal:null),money(row.payout),
          [row.plan.basis==='public'?'Public reference':null,...row.gaps,row.payoutGap].filter(Boolean).map(e).join(', ') || 'Complete'
        ])):'<p>No plans match the selected channel and card class.</p>'}`:''}
    </section>`;
}

function providerView(user,p,records,invalid=false) {
  const {sources,plans,fees,contacts,hardware,interfaces,programs,agreements,findings,queue} = records;
  const path = root+'/'+p.id;
  const source = select('source_id','Supporting source',sources.map(row=>[row.id,row.title]));
  const plan = select('plan_id','Processing plan',plans.map(row=>[row.id,row.name]));
  const when = (required=false) => field('effective_from','Effective from',{type:'date',required})+
    field('effective_to','Effective through',{type:'date',required:false});
  const entry = (type,title,content) => edit(title,form(user,path+'/'+type,content,'Save record'));
  const evidence = row => link(row.url,row.title);
  const finding = new Map(findings.map(row=>[row.topic,row]));
  const pending = new Map(queue.map(row=>[row.topic,row]));
  const planNames = new Map(plans.map(row=>[row.id,row.name]));
  const hardwareNames = new Map(hardware.map(row=>[row.id,row.name]));
  return `<section class="section">${back}<h1>${e(p.name)}</h1>
    <p>${e(p.corporate_info)} · ${link(p.website,'Official website')}</p>
    ${invalid?`<p role="alert">${errorText}</p>`:''}
    ${form(user,path+'/qualification',`<div class="grid two">${select('stage','Qualification stage',stages,p.stage)}
      ${field('priority','Research priority',{value:p.priority})}</div>${notes('Qualification notes',p.notes)}`,'Save qualification')}
    ${entry('profile','Edit provider profile',field('name','Provider name',{value:p.name,max:150})+
      field('website','Official website',{type:'url',value:p.website})+field('focus','Evaluation focus',{value:p.focus,max:180})+
      notes('Corporate information',p.corporate_info,true))}
    <h2>Provider contacts</h2>
    ${table(['Role','Email','Phone','Contact route','Evidence'],contacts.map(c=>[e(c.role),e(c.email||'Unavailable'),e(c.phone||'Unavailable'),link(c.contact_url,'Contact'),evidence(c)]))}
    <h2>Research and next actions</h2>
    ${table(['Topic','Current evidence','Queue'],Object.entries(topics).map(([key,title])=>{
      const f=finding.get(key);
      const q=pending.get(key);
      return [e(title),f?`<strong>${e(heading(f.status))}</strong><small>${e(f.detail)}</small>${evidence(f)}`:'Unavailable · no verified source',
        edit(q?`${heading(q.status)}${q.next_review?' · '+q.next_review:''}`:'Open',
          form(user,path+'/queue',`<input type="hidden" name="topic" value="${key}">${select('status','Status',queueStatuses,q?.status)}
          ${field('next_review','Next review',{type:'date',value:q?.next_review,required:false})}${notes('Next action',q?.notes)}`,'Save queue item'))];
    }))}
    ${entry('source','Add research source',field('title','Source title',{max:200})+field('url','Official URL or restricted document reference',{type:'url'})+
      field('observed_on','Date checked or received',{type:'date',value:chicagoDay()}))}
    ${entry('finding','Record a finding',select('topic','Research topic',Object.entries(topics))+
      select('status','Evidence status',['verified','partial','unavailable'])+source+notes('Finding and scope','',true))}
    ${entry('contact','Add or update a contact',field('role','Contact role',{max:100})+field('email','Email',{type:'email',required:false,max:254})+
      field('phone','Phone',{required:false,max:60})+field('url','Contact URL',{type:'url',required:false})+source)}
    <h2>Partnership programs and agreements</h2>
    ${table(['Program','Scope','Evidence'],programs.map(row=>[e(row.program_type),e(row.details),evidence(row)]))}
    ${entry('program','Add or update a program',field('program_type','Program type',{max:50})+source+notes('Program scope and outstanding terms','',true))}
    ${table(['Agreement','Plan','Status','Recurring payout','Effective window','Conditions','Evidence'],agreements.map(row=>[
      e(row.label),e(planNames.get(row.plan_id)),e(heading(row.status)),e(row.payout_basis==='monthly_flat'?money(Number(row.payout_rate))+' monthly':
        Number(row.payout_rate)+'% '+(row.payout_basis==='margin_percent'?'of eligible margin':'of volume')),
      e(row.effective_from+' to '+(row.effective_to||'open')),e(row.conditions),
      evidence(row)+(row.end_url?' · '+link(row.end_url,'End-date evidence'):'')
    ]))}
    ${plans.length?entry('agreement','Record an existing proposal or agreement',plan+source+field('title','Agreement label',{max:180})+
      select('status','Document status',['proposed','executed'])+select('payout_basis','Recurring payout basis',payoutBases)+
      field('amount','Rate as a percentage or USD per month')+when(true)+notes('Conditions, vesting, eligibility, term and clawbacks','',true)):''}
    ${agreements.some(row=>!row.effective_to)?entry('close-agreement','End an existing agreement',
      select('agreement_id','Agreement',agreements.filter(row=>!row.effective_to).map(row=>[row.id,row.label+' #'+row.id]))+
      field('effective_to','Last day this agreement applies',{type:'date'})+source):''}
    <h2>Processing plans and fee history</h2>
    ${table(['Plan','Basis','Channel','Card class'],plans.map(row=>[e(row.name),e(heading(row.basis)),e(heading(row.channel)),e(heading(row.card_class))]))}
    ${entry('plan','Add US processing plan','<p>Public plans and their fee sources appear in the public savings calculator. Use quote or contract for confidential schedules.</p>'+field('title','Plan name',{max:180})+source+
      select('basis','Pricing basis',['quote','contract','public'])+select('channel','Payment channel',channels)+select('card_class','Card class',cardClasses))}
    ${table(['Plan','Fee','Rate','Effective window','Checked','Source'],fees.map(row=>[
      e(planNames.get(row.plan_id)),e(feeKinds[row.kind]?.[0]??row.kind),
      e(row.unit==='percent'?Number(row.amount)+'%':Number(row.amount).toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:4})),
      e((row.effective_from||'Start unpublished')+' to '+(row.effective_to||'open')),e(row.observed_on),evidence(row)+(row.end_url?' · '+link(row.end_url,'End-date evidence'):'')
    ]))}
    ${plans.length?entry('fee','Record a rate',plan+source+select('kind','Fee',Object.entries(feeKinds).map(([key,[name,unit]])=>[key,name+' ('+unit+')']))+
      field('amount','Amount, including documented zero when applicable')+when()):''}
    ${fees.length?entry('close-fee','End an existing rate',select('fee_id','Fee record',fees.map(row=>[row.id,
      `${planNames.get(row.plan_id)} / ${feeKinds[row.kind]?.[0]??row.kind} / ${row.effective_from??'unknown start'} / #${row.id}`]))+
      field('effective_to','Last day this rate applies',{type:'date'})+source):''}
    <h2>Hardware and equipment interfaces</h2>
    ${table(['Hardware','Details','Evidence'],hardware.map(row=>[e(row.name),e(row.details),evidence(row)]))}
    ${entry('hardware','Add or update hardware',field('title','Hardware model',{max:180})+source+notes('Certification, costs and fitment scope','',true))}
    ${table(['Hardware','Protocol','Scope','Evidence'],interfaces.map(row=>[e(hardwareNames.get(row.hardware_id)),e(row.protocol),e(row.scope),evidence(row)]))}
    ${hardware.length?entry('interface','Add or update an interface',select('hardware_id','Hardware',hardware.map(row=>[row.id,row.name]))+
      field('protocol','Protocol',{max:50})+source+notes('Harness, firmware, machine and certification scope','',true)):''}
    </section>`;
}

const sourceJoin = tableName => `SELECT r.*,s.title,s.url FROM ${tableName} r
  JOIN payment_research_sources s ON s.id=r.source_id WHERE r.provider_id=? ORDER BY r.source_id`;
async function providerRecords(read,key) {
  const queries = {
    sources:'SELECT * FROM payment_research_sources WHERE provider_id=? ORDER BY title',
    plans:plansSQL+' WHERE p.provider_id=? ORDER BY p.name',
    fees:feesSQL+' WHERE f.provider_id=? ORDER BY f.plan_id,f.kind,f.effective_from DESC',
    agreements:agreementsSQL+' WHERE a.provider_id=? ORDER BY a.effective_from DESC',
    contacts:sourceJoin('payment_contacts'), hardware:sourceJoin('payment_hardware'),
    interfaces:sourceJoin('payment_supported_interfaces'), programs:sourceJoin('payment_partnership_programs'),
    findings:sourceJoin('payment_provider_findings'), queue:'SELECT * FROM payment_research_queue WHERE provider_id=?'
  };
  return Object.fromEntries(await Promise.all(Object.entries(queries).map(async ([name,sql])=>[name,await read(sql,[key])])));
}

const writeRecord = async (execute,key,action,b) => {
  const str = (name,max) => valueText(b[name],max);
  const note = str('notes',4000);
  const topic = Object.hasOwn(topics,b.topic)?b.topic:null;
  if (action==='qualification') {
    const stage = oneOf(b.stage,stages);
    const priority = decimal(b.priority,32767);
    if (!stage || !Number.isInteger(priority) || priority<1) return false;
    await execute('UPDATE payment_providers SET stage=?,priority=?,notes=? WHERE id=?',[stage,priority,note,key]);
    return true;
  }
  if (action==='profile') {
    const name = str('name',150);
    const website = httpsUrl(b.website);
    const focus = str('focus',180);
    if (!name || !website || !focus || !note) return false;
    await execute('UPDATE payment_providers SET name=?,website=?,focus=?,corporate_info=? WHERE id=?',[name,website,focus,note,key]);
    return true;
  }
  if (action==='queue') {
    const status = oneOf(b.status,queueStatuses);
    const review = day(b.next_review);
    if (!topic || !status || b.next_review && !review) return false;
    await execute(`INSERT INTO payment_research_queue(provider_id,topic,status,next_review,notes) VALUES(?,?,?,?,?)
      ON DUPLICATE KEY UPDATE status=VALUES(status),next_review=VALUES(next_review),notes=VALUES(notes)`,
    [key,topic,status,review,note]);
    return true;
  }
  if (action==='source') {
    const title = str('title',200);
    const url = httpsUrl(b.url);
    const observed = day(b.observed_on);
    if (!title || !url || !observed || observed>chicagoDay()) return false;
    await execute('INSERT INTO payment_research_sources(provider_id,source_key,title,url,observed_on) VALUES(?,UUID(),?,?,?)',
      [key,title,url,observed]);
    return true;
  }
  const source = id(b.source_id);
  if (!source) return false;
  const prefix = [key,source];
  if (action==='finding') {
    const status = oneOf(b.status,['verified','partial','unavailable']);
    if (!topic || !note || !status) return false;
    await execute(`INSERT INTO payment_provider_findings(provider_id,source_id,topic,status,detail) VALUES(?,?,?,?,?)
      ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),status=VALUES(status),detail=VALUES(detail)`,[...prefix,topic,status,note]);
    return true;
  }
  if (action==='contact') {
    const role = str('role',100);
    const email = str('email',254);
    const phone = str('phone',60);
    const url = httpsUrl(b.url);
    if (!role || !email&&!phone&&!url || b.url&&!url || email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false;
    await execute(`INSERT INTO payment_contacts(provider_id,source_id,role,email,phone,contact_url) VALUES(?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),email=VALUES(email),phone=VALUES(phone),contact_url=VALUES(contact_url)`,
    [...prefix,role,email||null,phone||null,url]);
    return true;
  }
  if (action==='program' || action==='hardware') {
    const isHardware = action==='hardware';
    const name = isHardware?str('title',180):str('program_type',50);
    if (!name || !note) return false;
    await execute(`INSERT INTO ${isHardware?'payment_hardware':'payment_partnership_programs'}
      (provider_id,source_id,${isHardware?'name':'program_type'},details) VALUES(?,?,?,?)
      ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),details=VALUES(details)`,[...prefix,name,note]);
    return true;
  }
  if (action==='interface') {
    const hardware = id(b.hardware_id);
    const protocol = str('protocol',50);
    if (!hardware || !protocol || !note) return false;
    await execute(`INSERT INTO payment_supported_interfaces(provider_id,source_id,hardware_id,protocol,scope) VALUES(?,?,?,?,?)
      ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),scope=VALUES(scope)`,[...prefix,hardware,protocol,note]);
    return true;
  }
  const title = str('title',180);
  if (action==='plan') {
    const basis = oneOf(b.basis,['public','quote','contract']);
    const channel = oneOf(b.channel,channels);
    const card = oneOf(b.card_class,cardClasses);
    if (!title || !basis || !channel || !card || card==='mixed'&&basis!=='public') return false;
    await execute('INSERT INTO payment_processing_plans(provider_id,source_id,name,basis,channel,card_class) VALUES(?,?,?,?,?,?)',
      [...prefix,title,basis,channel,card]);
    return true;
  }
  const from = day(b.effective_from);
  const to = day(b.effective_to);
  if (b.effective_from&&!from || b.effective_to&&!to || from&&to&&to<from) return false;
  if (action==='close-fee' || action==='close-agreement') {
    const isFee = action==='close-fee';
    const record = id(isFee?b.fee_id:b.agreement_id);
    if (!record || !to) return false;
    const result = await execute(`UPDATE ${isFee?'payment_fee_schedules':'payment_commercial_agreements'} SET effective_to=?,end_source_id=?
      WHERE provider_id=? AND id=? AND effective_to IS NULL AND (effective_from IS NULL OR effective_from<=?)`,[to,source,key,record,to]);
    return result.affectedRows===1;
  }
  const planKey = id(b.plan_id);
  const kind = Object.hasOwn(feeKinds,b.kind)?b.kind:null;
  const amount = decimal(b.amount);
  if (!planKey || amount===null) return false;
  // The plan row serializes changes that could introduce conflicting fee or agreement windows.
  const [scope] = await execute('SELECT basis FROM payment_processing_plans WHERE provider_id=? AND id=? FOR UPDATE',[key,planKey]);
  if (!scope) return false;
  if (action==='fee') {
    if (!kind || feeKinds[kind][1]==='percent' && amount>100 || !from && scope.basis!=='public') return false;
    const [overlap] = await execute(`SELECT id FROM payment_fee_schedules WHERE plan_id=? AND kind=?
      AND (? IS NULL OR effective_from IS NULL OR effective_from<=?)
      AND (? IS NULL OR effective_to IS NULL OR effective_to>=?) LIMIT 1`,[planKey,kind,to,to,from,from]);
    if (overlap) return false;
    await execute(`INSERT INTO payment_fee_schedules(provider_id,source_id,plan_id,kind,unit,amount,effective_from,effective_to)
      VALUES(?,?,?,?,?,?,?,?)`,[...prefix,planKey,kind,feeKinds[kind][1],amount,from,to]);
    return true;
  }
  if (action==='agreement') {
    const status = oneOf(b.status,['proposed','executed']);
    const basis = oneOf(b.payout_basis,payoutBases);
    if (!status || !basis || !title || !from || !note || basis!=='monthly_flat'&&amount>100 || scope.basis==='public') return false;
    if (status==='executed') {
      const [overlap] = await execute(`SELECT id FROM payment_commercial_agreements WHERE plan_id=? AND status='executed'
        AND (? IS NULL OR effective_from<=?) AND (effective_to IS NULL OR effective_to>=?) LIMIT 1`,[planKey,to,to,from]);
      if (overlap) return false;
    }
    await execute(`INSERT INTO payment_commercial_agreements(provider_id,source_id,plan_id,label,status,payout_basis,payout_rate,
      effective_from,effective_to,conditions) VALUES(?,?,?,?,?,?,?,?,?,?)`,[...prefix,planKey,title,status,basis,amount,from,to,note]);
    return true;
  }
  return false;
};

export function registerPaymentResearch(app,{origin,privatePage,protectedWrite,read=query,transact=transaction}) {
  const admin = (req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
  app.get(root,privatePage,admin,async(req,res)=>{
    const defaults={date:chicagoDay(),channel:'unattended',card:'credit'};
    for (const [key,[,value]] of Object.entries(scenarioFields)) defaults[key]=value;
    const input = Object.fromEntries(Object.entries(defaults).map(([key,value])=>[key,
      req.query[key]===undefined?value:valueText(req.query[key],40)]));
    const scenario = parseScenario(input);
    const providers = await read(`SELECT p.*,q.open_topics,q.next_review FROM payment_providers p LEFT JOIN (
      SELECT provider_id,COUNT(*) open_topics,MIN(next_review) next_review FROM payment_research_queue
      WHERE status<>'resolved' GROUP BY provider_id) q ON q.provider_id=p.id ORDER BY p.priority,p.name`);
    let results = [];
    if (scenario) {
      const scope = " JOIN payment_processing_plans plan ON plan.id=";
      const filter = " WHERE plan.market='US' AND plan.currency='USD' AND plan.channel=? AND plan.card_class=?";
      const params = [scenario.channel,scenario.card];
      const [plans,fees,agreements] = await Promise.all([
        read(plansSQL+filter.replaceAll('plan.','p.'),params),
        read(feesSQL+scope+'f.plan_id'+filter,params),
        read(agreementsSQL+scope+'a.plan_id'+filter,params)
      ]);
      results=plans.map(plan=>comparePlan(plan,fees.filter(row=>row.plan_id===plan.id),
        agreements.filter(row=>row.plan_id===plan.id),scenario));
    }
    return res.status(scenario?200:422).page('Payment partnerships',dashboard(providers,input,scenario,results,!scenario,req.user));
  });
  app.get(root+'/:id',privatePage,admin,async(req,res)=>{
    const key = id(req.params.id);
    if (!key) return res.sendStatus(404);
    const [provider] = await read('SELECT * FROM payment_providers WHERE id=?',[key]);
    if (!provider) return res.sendStatus(404);
    return res.page(provider.name,providerView(req.user,provider,await providerRecords(read,key)));
  });
  app.post(root+'/new',protectedWrite,privatePage,admin,async(req,res)=>{
    if (req.headers.origin!==origin) return res.sendStatus(403);
    const {body:b}=req;
    const slug=valueText(b.slug,100),name=valueText(b.name,150),website=httpsUrl(b.website);
    const corporate=valueText(b.notes,4000),focus=valueText(b.focus,180);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || !name || !website || !corporate || !focus) return res.status(422).send(errorText);
    try {
      const key=await transact(async connection=>{
        const [{insertId}]=await connection.execute(`INSERT INTO payment_providers(slug,name,website,corporate_info,focus) VALUES(?,?,?,?,?)`,
          [slug,name,website,corporate,focus]);
        for (const topic of Object.keys(topics)) await connection.execute('INSERT INTO payment_research_queue(provider_id,topic) VALUES(?,?)',[insertId,topic]);
        return insertId;
      });
      return res.redirect(303,root+'/'+key);
    } catch (error) {
      if (error.code==='ER_DUP_ENTRY') return res.status(409).send('A provider with that key already exists.');
      throw error;
    }
  });
  app.post(root+'/:id/:action',protectedWrite,privatePage,admin,async(req,res)=>{
    if (req.headers.origin!==origin) return res.sendStatus(403);
    const key = id(req.params.id);
    if (!key) return res.sendStatus(404);
    const [provider] = await read('SELECT * FROM payment_providers WHERE id=?',[key]);
    if (!provider) return res.sendStatus(404);
    try {
      const success=await transact(connection=>writeRecord(async (sql,args)=>(await connection.execute(sql,args))[0],key,req.params.action,req.body));
      if (success) return res.redirect(303,root+'/'+key);
    } catch (error) {
      if (!['ER_DUP_ENTRY','ER_NO_REFERENCED_ROW_2'].includes(error.code)) throw error;
    }
    return res.status(422).page(provider.name,providerView(req.user,provider,await providerRecords(read,key),true));
  });
}
