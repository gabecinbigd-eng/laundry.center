import { createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { query } from './db.mjs';
import { escape as e } from './views.mjs';
import { comparePlan, parseScenario, scenarioFields } from './payment-research.mjs';
import { acquisitionDay } from './provider-acquisition.mjs';

const root = '/catalog/payments/acquisition';
const archive = join(homedir(),'private','laundrocat-provider-outreach');
const heading = value => String(value ?? '').replaceAll('_',' ');
const getByProvider = (table, id) => query(`SELECT * FROM ${table} WHERE provider_id=? ORDER BY id DESC LIMIT 100`, [id]);

async function pipeline() {
  return query(`SELECT p.id,p.name,p.slug,a.priority,a.state,a.route,a.recipient,a.verified_on,a.blocked_reason,
    (SELECT MIN(f.due_on) FROM payment_provider_followups f WHERE f.provider_id=p.id AND f.state='queued') AS next_followup,
    (SELECT COUNT(*) FROM payment_provider_requirements r WHERE r.provider_id=p.id AND r.state='open') AS owner_requirements
    FROM payment_acquisition_pipeline a JOIN payment_providers p ON p.id=a.provider_id ORDER BY a.priority,p.name`);
}

async function correspondence(id) {
  return query(`SELECT id,direction,message_id,in_reply_to,contact,subject,transport_status,received_at
    FROM payment_provider_correspondence WHERE provider_id=? ORDER BY received_at DESC,id DESC LIMIT 100`, [id]);
}

async function compare(args) {
  const defaults = Object.fromEntries(Object.entries(scenarioFields).map(([key,[,value]]) => [key,value]));
  const input = { ...defaults, date: acquisitionDay(), channel: 'unattended', card: 'credit', ...args.scenario };
  const scenario = parseScenario(Object.fromEntries(Object.entries(input).map(([key,value])=>[key,String(value)])));
  if (!scenario) return { error: 'Check the scenario inputs.' };
  const plans = await query(`SELECT p.*,s.observed_on,s.url FROM payment_processing_plans p JOIN payment_research_sources s ON s.id=p.source_id
    WHERE p.market='US' AND p.currency='USD' AND p.channel=? AND p.card_class=? AND (? IS NULL OR p.provider_id=?)`,
  [scenario.channel,scenario.card,args.provider_id??null,args.provider_id??null]);
  return Promise.all(plans.map(async plan => {
    const [fees,agreements] = await Promise.all([
      query(`SELECT f.*,s.observed_on,s.url FROM payment_fee_schedules f JOIN payment_research_sources s ON s.id=f.source_id WHERE f.plan_id=?`, [plan.id]),
      query(`SELECT a.*,s.observed_on,s.url FROM payment_commercial_agreements a JOIN payment_research_sources s ON s.id=a.source_id WHERE a.plan_id=?`, [plan.id]),
    ]);
    const result = comparePlan(plan,fees,agreements,scenario);
    const savings = args.current_monthly === undefined || result.cost === null ? null : args.current_monthly-result.cost;
    return { ...result, monthly_savings: savings, annual_savings: savings === null ? null : savings*12 };
  }));
}

function partnerRevenue(args) {
  const { volume=0, residual_percent=0, hardware_qty=0, hardware_sale=0, hardware_cost=0,
    software_monthly=0, monthly_operating_cost=0 } = args.scenario || {};
  const monthlyResidual = volume * residual_percent / 100;
  return { basis: 'hypothetical', monthly_residual: monthlyResidual, monthly_software: software_monthly,
    one_time_hardware_profit: hardware_qty * (hardware_sale-hardware_cost),
    monthly_contribution: monthlyResidual+software_monthly-monthly_operating_cost };
}

async function draft(args) {
  const [provider] = await query(`SELECT p.name,a.campaign FROM payment_providers p JOIN payment_acquisition_pipeline a ON a.provider_id=p.id WHERE p.id=?`,[args.provider_id]);
  if (!provider) return { error: 'Provider is outside this campaign.' };
  const text = `Hello ${provider.name} team,\n\nThank you for discussing a potential LaundroCat partnership. Could you confirm the outstanding terms and the next step through your official partner channel?\n\nGabe Chambers\nLaundroCat`;
  await query(`INSERT INTO payment_provider_followups(provider_id,campaign,milestone,due_on,state,draft)
    VALUES(?,?,0,?,'needs_review',?) ON DUPLICATE KEY UPDATE draft=VALUES(draft)`,[args.provider_id,provider.campaign,acquisitionDay(),text]);
  return { status: 'needs_review', draft: text };
}

const records = (table,args) => getByProvider(table,args.provider_id);
const tools = {
  search_payment_providers: ['Search the partnership provider directory.', args => query(
    'SELECT id,slug,name,website,focus FROM payment_providers WHERE LOCATE(?,name)>0 ORDER BY priority,name LIMIT 100',[args.query || ''])],
  get_payment_provider: ['Get a provider’s corporate and acquisition details.', async args => (await query(
    'SELECT p.*,a.state,a.route,a.recipient,a.verified_on,a.blocked_reason FROM payment_providers p LEFT JOIN payment_acquisition_pipeline a ON a.provider_id=p.id WHERE p.id=?',
    [args.provider_id]))[0] || null],
  compare_payment_rates: ['Compare sourced provider cost schedules using the existing research methodology.', compare],
  list_provider_hardware: ['List provider hardware records.', args => records('payment_hardware',args)],
  get_hardware_compatibility: ['Read manufacturer compatibility and supported interface evidence.', async args => ({
    equipment: await records('payment_hardware_compatibility',args), interfaces: await records('payment_supported_interfaces',args) })],
  get_partner_program: ['List documented partner programs.', args => records('payment_partnership_programs',args)],
  list_partner_agreements: ['List agreement metadata and status.', args => query(
    'SELECT id,source_id,plan_id,label,status,effective_from,effective_to FROM payment_commercial_agreements WHERE provider_id=? ORDER BY id DESC LIMIT 100',[args.provider_id])],
  get_provider_correspondence: ['List correspondence metadata. Complete messages require the admin portal.', async (args,scope,origin) => ({
    rows: await correspondence(args.provider_id), portal: origin+root+'/'+args.provider_id })],
  list_outstanding_requirements: ['List information requests awaiting review.', args => query(
    "SELECT id,topic,reason,correspondence_id FROM payment_provider_requirements WHERE provider_id=? AND state='open' ORDER BY id DESC LIMIT 100",[args.provider_id])],
  calculate_merchant_savings: ['Estimate savings versus entered monthly cost using documented provider plans.', compare],
  calculate_partner_revenue: ['Estimate confidential partner economics using explicit hypothetical inputs.', partnerRevenue],
  get_partnership_pipeline: ['Show outreach status, upcoming follow-ups and owner requirements.', pipeline],
  draft_provider_followup: ['Create a neutral follow-up draft for administrator review.', draft],
  get_provider_integration_status: ['List documented API capabilities and research findings.', async args => ({
    capabilities: await records('payment_api_capabilities',args),
    findings: await query('SELECT topic,status,detail,source_id FROM payment_provider_findings WHERE provider_id=? ORDER BY topic',[args.provider_id]) })],
};

const providerId = { type:'integer',minimum:1,maximum:2147483647 };
const number = {type:'number',minimum:0,maximum:1e10};
const comparisonScenario = {type:'object',additionalProperties:false,properties:{
  ...Object.fromEntries(Object.keys(scenarioFields).map(key=>[key,number])),
  date:{type:'string',maxLength:10}, channel:{enum:['online','attended','unattended']},
  card:{enum:['debit','credit','commercial','international','mixed']},
}};
const revenueScenario = {type:'object',additionalProperties:false,properties:{
  ...Object.fromEntries(['volume','hardware_qty','hardware_sale','hardware_cost','software_monthly','monthly_operating_cost'].map(key=>[key,number])),
  residual_percent:{type:'number',minimum:0,maximum:100},
}};
const toolInputs = {
  search_payment_providers: { query:{type:'string',maxLength:160} },
  compare_payment_rates: {provider_id:providerId,scenario:comparisonScenario},
  calculate_merchant_savings: {provider_id:providerId,scenario:comparisonScenario,current_monthly:number},
  calculate_partner_revenue: {scenario:revenueScenario},
  get_partnership_pipeline: {},
};
export const acquisitionMcp = Object.entries(tools).map(([name,[description,handler]])=>({
  write:true, visible: permission => permission === 'write', handler, definition: { name,description,inputSchema:{
    type:'object',properties:toolInputs[name] || {provider_id:providerId},
    required:toolInputs[name] ? (name==='calculate_merchant_savings'?['current_monthly']:[]) : ['provider_id'],
    additionalProperties:false,
  } },
}));

const table = (headers,rows) => `<div class="panel part-grid"><table><thead><tr>${headers.map(value=>`<th scope="col">${e(value)}</th>`).join('')}</tr></thead>
<tbody>${rows.map(row=>`<tr>${row.map(value=>`<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const list = (rows,render) => rows.length ? `<ul>${rows.map(row=>`<li>${render(row)}</li>`).join('')}</ul>` : '<p>No records yet.</p>';
const numericId = value => /^[1-9]\d{0,12}$/.test(value);
const back = `<p><a href="/catalog/payments">Payment partnerships</a> · <a href="${root}">Partnership acquisition</a></p>`;

export function registerProviderAcquisition(app,{privatePage,protectedWrite}) {
  const admin = (req,res,next)=>req.user?.is_admin ? next() : res.sendStatus(403);
  app.get(root,privatePage,admin,async(req,res)=>{
    const [rows,runs] = await Promise.all([pipeline(),query('SELECT * FROM payment_acquisition_runs ORDER BY id DESC LIMIT 1')]);
    const totals = rows.reduce((counts,row)=>(counts[row.state]=(counts[row.state]||0)+1,counts),{});
    return res.page('Partnership acquisition',`<section class="section">${back}<h1>Partnership acquisition</h1>
      <p>${rows.length} providers. ${Object.entries(totals).map(([name,count])=>count+' '+e(heading(name))).join(' · ')}</p>
      <p>Most recent monitor run ${e(runs[0]?.status || 'Pending')} ${e(runs[0]?.completed_at || '')} UTC</p>
      <p><a href="/payment-savings">Merchant savings calculator and proposal</a> · <a href="${root}/economics">Private partner economics</a></p>
      ${table(['Priority','Provider','Status','Next follow-up','Open owner requirements','Blocker'],rows.map(row=>[
        e(row.priority),`<a href="${root}/${row.id}">${e(row.name)}</a>`,e(heading(row.state)),
        e(row.next_followup||'—'),e(row.owner_requirements),e(row.blocked_reason||'—'),
      ]))}</section>`);
  });
  app.get(root+'/economics',privatePage,admin,(req,res)=>{
    const values = Object.fromEntries(Object.keys(revenueScenario.properties).map(key=>[key,
      /^\d{1,9}(\.\d{1,4})?$/.test(req.query[key]) ? Number(req.query[key]) : 0]));
    const outputs = partnerRevenue({scenario:{...values,residual_percent:Math.min(values.residual_percent,100)}});
    return res.page('Private partner economics',`<section class="section">${back}<h1>Private partner economics</h1>
      <p>Hypothetical amounts in USD. Use the payment partnerships comparison for verified merchant rates and executed payout terms.</p>
      <form method="get" class="panel stack">${Object.keys(values).map(key=>`<label>${e(heading(key))}<input type="number" min="0"
        name="${key}" value="${values[key]}" step="any"${key==='residual_percent'?' max="100"':''}></label>`).join('')}<button>Calculate</button></form>
      ${table(['Measure','Estimate'],Object.entries(outputs).filter(([key])=>key!=='basis').map(([key,value])=>[e(heading(key)),e(value.toLocaleString('en-US',{style:'currency',currency:'USD'}))]))}</section>`);
  });
  app.get(root+'/:id',privatePage,admin,async(req,res)=>{
    if (!numericId(req.params.id)) return res.sendStatus(404);
    const id = Number(req.params.id);
    const [provider] = await query(`SELECT p.name,a.* FROM payment_providers p JOIN payment_acquisition_pipeline a ON a.provider_id=p.id WHERE p.id=?`,[id]);
    if (!provider) return res.sendStatus(404);
    const [mail,docs,requirements,findings,followups,notifications] = await Promise.all([
      correspondence(id),...['payment_provider_documents','payment_provider_requirements','payment_provider_review_items',
        'payment_provider_followups','payment_provider_notifications'].map(name=>getByProvider(name,id)),
    ]);
    return res.page(provider.name,`<section class="section">${back}<h1>${e(provider.name)}</h1>
      <p>${e(heading(provider.state))} · <a href="/catalog/payments/${id}">Research and rates</a> · <a href="${e(provider.route)}" rel="noreferrer">Official contact source</a></p>
      <p>${e(provider.blocked_reason)}</p><h2>Correspondence</h2>
      ${list(mail,row=>`<a href="${root}/${id}/mail/${row.id}">${e(row.subject)}</a> · ${e(row.contact)} · ${e(row.received_at)} UTC · ${e(row.transport_status)}<br><code>${e(row.message_id)}</code>`)}
      <h2>Notifications</h2>${list(notifications,row=>`${e(heading(row.event_type))} · ${e(row.summary)}`)}
      <h2>Extracted terms for review</h2>${list(findings,row=>`${e(heading(row.kind))} · ${e(row.excerpt)}`)}
      <h2>Documents</h2>${list(docs,row=>`${e(row.title)} · ${e(heading(row.kind))} · ${e(heading(row.scan_status))}`)}
      <h2>Owner requirements</h2>${list(requirements,row=>`${e(heading(row.topic))} · ${e(heading(row.state))} · ${e(row.reason)}`)}
      <h2>Follow-ups</h2>${list(followups,row=>`${e(row.due_on)} · ${e(heading(row.state))} ${row.draft?`<pre>${e(row.draft)}</pre>`:''}`)}
      <form method="post" action="${root}/${id}/draft"><input type="hidden" name="csrf" value="${e(req.user.csrf)}"><button>Draft follow-up for review</button></form></section>`);
  });
  app.get(root+'/:id/mail/:message',privatePage,admin,async(req,res)=>{
    if (!numericId(req.params.id)||!numericId(req.params.message)) return res.sendStatus(404);
    const [row] = await query('SELECT * FROM payment_provider_correspondence WHERE id=? AND provider_id=?',[req.params.message,req.params.id]);
    if (!row) return res.sendStatus(404);
    let message = 'The original message is held in the private mail archive.';
    if (/^[a-f0-9]{64}\.mail$/.test(row.secure_file || '')) {
      const [sealed,key] = await Promise.all([readFile(join(archive,row.secure_file)),readFile(join(archive,'archive.key'))]);
      const cipher = createDecipheriv('aes-256-gcm',key,sealed.subarray(0,12));
      cipher.setAAD(Buffer.from(row.secure_file));
      cipher.setAuthTag(sealed.subarray(12,28));
      const decoded = JSON.parse(Buffer.concat([cipher.update(sealed.subarray(28)),cipher.final()]).toString());
      message = decoded.text || 'This message had no plain-text body.';
    }
    return res.page('Provider message',`<section class="section">${back}<h1>${e(row.subject)}</h1>
      <p>${e(row.contact)} · ${e(row.received_at)} UTC</p><pre style="white-space:pre-wrap">${e(message)}</pre></section>`);
  });
  app.post(root+'/:id/draft',protectedWrite,privatePage,admin,async(req,res)=>{
    if (!numericId(req.params.id)) return res.sendStatus(404);
    const result = await draft({provider_id:Number(req.params.id)});
    return result.error ? res.sendStatus(404) : res.redirect(303,root+'/'+req.params.id);
  });
}
