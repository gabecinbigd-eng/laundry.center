import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import express from 'express';
import PDFDocument from 'pdfkit';
import { query, transaction } from './db.mjs';
import { random, withinLimit } from './auth.mjs';
import { documentFormat, maxDocumentBytes } from './document-vault.mjs';
import { chicagoDay, httpsUrl, valueText } from './payment-research.mjs';
import { activities, assumptions, benchmark, currentAndProposal, dollars, formatMetric, metricLabels, readScenario, tierFees } from './public/payment-savings-model.mjs';
import { adminLeads, calculator, leadForm, requestsPath, savingsPath } from './payment-savings-views.mjs';

const configuredKey = () => /^[a-f0-9]{64}$/i.test(process.env.PAYMENT_STATEMENT_KEY??'')
  ? Buffer.from(process.env.PAYMENT_STATEMENT_KEY,'hex'):null;
const context=id=>Buffer.from('payment-savings-statement:'+id);
const positiveId=value=>/^[1-9]\d{0,9}$/.test(value) && Number(value)<=2147483647?Number(value):null;
const uploadError='Choose a redacted PDF up to 5 MB, or send the request without a statement.';
const noStore=(req,res,next)=>{
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
  next();
};

export function parseLead(raw) {
  if (!raw || raw.consent!=='yes' || typeof raw.submission!=='string' || !/^[a-f0-9]{64}$/.test(raw.submission)) return null;
  const textFields={name:150,business:180,email:254,phone:40,processor:150};
  const data=Object.fromEntries(Object.entries(textFields).map(([key,max])=>[key,valueText(raw[key],max)]));
  const {activity,machines,locations,sales,submission}=raw;
  if (!data.name || !data.business || !data.processor || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) ||
    !Object.hasOwn(activities,activity) || !/^\d{1,6}$/.test(machines) || Number(machines)>100000 ||
    !/^\d{1,5}$/.test(locations) || Number(locations)<1 || Number(locations)>10000 ||
    !/^\d{1,9}(\.\d{1,2})?$/.test(sales) || Number(sales)>100000000) return null;
  return {...data,activity,machines:Number(machines),locations:Number(locations),sales:Number(sales),submission};
}

export function sealStatement(bytes,lead,key) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(context(lead));
  return { encrypted:Buffer.concat([cipher.update(bytes),cipher.final()]),iv,tag:cipher.getAuthTag() };
}

export function openStatement(row,key) {
  const cipher=createDecipheriv('aes-256-gcm',key,row.iv);
  cipher.setAAD(context(row.lead_id));
  cipher.setAuthTag(row.tag);
  return Buffer.concat([cipher.update(row.encrypted_file),cipher.final()]);
}

export async function savePaymentSavingsLead(data,{bytes,encryption,transact=transaction}={}) {
  try {
    await transact(async db=>{
      const [saved]=await db.execute(`INSERT INTO payment_savings_leads
        (submission,name,business,email,phone,activity,machines,locations,monthly_sales,current_processor,authorized_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,[data.submission,data.name,data.business,data.email,data.phone||null,
        data.activity,data.machines,data.locations,data.sales,data.processor]);
      if (!bytes) return;
      const sealed=sealStatement(bytes,saved.insertId,encryption);
      await db.execute(`INSERT INTO payment_savings_statements(lead_id,encrypted_file,iv,tag,expires_at)
        VALUES(?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 DAY))`,[saved.insertId,sealed.encrypted,sealed.iv,sealed.tag]);
    });
  } catch(error) {
    if (error.code!=='ER_DUP_ENTRY') throw error;
  }
}

export async function publicBenchmarks(read=query,date=chicagoDay()) {
  const rows=await read(`SELECT p.id,p.name,p.channel,p.card_class,v.name AS provider,
    f.kind,f.amount,f.effective_from,f.effective_to,s.title,s.url,s.observed_on
    FROM payment_processing_plans p JOIN payment_providers v ON v.id=p.provider_id
    JOIN payment_research_sources plan_source ON plan_source.id=p.source_id
    JOIN payment_fee_schedules f ON f.plan_id=p.id AND f.provider_id=p.provider_id
    JOIN payment_research_sources s ON s.id=f.source_id AND s.provider_id=p.provider_id
    WHERE p.basis='public' AND p.market='US' AND p.currency='USD' AND plan_source.observed_on<=? AND s.observed_on<=?
      AND (f.effective_from IS NULL OR f.effective_from<=?)
      AND (f.effective_to IS NULL OR f.effective_to>=?)
    ORDER BY v.name,p.name,f.kind`,[date,date,date,date]);
  const plans=new Map();
  for (const row of rows) {
    const url=httpsUrl(row.url);
    if (!url || row.kind==='termination') continue;
    if (!plans.has(row.id)) plans.set(row.id,{id:row.id,name:row.name,provider:row.provider,
      channel:row.channel,card_class:row.card_class,fees:[]});
    plans.get(row.id).fees.push({kind:row.kind,amount:Number(row.amount),source:row.title,url,observed:row.observed_on,
      from:row.effective_from,through:row.effective_to});
  }
  return [...plans.values()];
}

function proposalDocument(s,plans,date) {
  const doc=new PDFDocument({size:'LETTER',margin:48,info:{Title:'LaundroCat payment cost estimate',Author:'LaundroCat'}});
  const heading=title=>doc.moveDown(.6).font('Helvetica-Bold').fontSize(13).fillColor('#116d80').text(title);
  const line=text=>doc.font('Helvetica').fontSize(10).fillColor('#142c38').text(text,{lineGap:2});
  const {current,proposal}=currentAndProposal(s);
  doc.font('Helvetica-Bold').fontSize(24).fillColor('#142c38').text('Payment processing estimate');
  line(`Prepared ${date}  |  ${activities[s.activity][0]}  |  USD`);
  line('Scenario estimate only. Published rates are reference prices. Entered proposal terms are supplied by the user. Confirm all fees and eligibility with the processor before switching.');
  heading('Business assumptions');
  line(`${s.locations} locations, ${s.machines} machines or paid terminals, ${dollars(s.sales)} monthly sales, ${s.count} transactions and a ${dollars(s.ticket)} average ticket.`);
  for (const row of s.mix) {
    line(`${row.card}: ${row.share}% of transactions at ${dollars(row.ticket)}`);
    for (const [key,label] of Object.entries(tierFees)) if (row[key]!==undefined && (proposal || key.startsWith('current'))) line(`${label}: ${row[key]}`);
  }
  const facts=(title,keys)=>{heading(title);for (const key of keys) line(`${assumptions[key][0]}: ${s[key]}`);};
  facts('Baseline fees',['currentPercent','currentFixed','currentTerminal','currentConnectivity','currentLease','currentGateway','currentOther']);
  if (proposal) facts('Entered proposal terms',['proposedPercent','proposedFixed','markupPercent','markupFixed','proposedTerminal',
    'proposedConnectivity','proposedLease','proposedGateway','proposedOther','hardware','installation','termination']);
  if (proposal && s.economics) facts('LaundroCat economics assumptions',['retained','servicing']);
  const result=(title,values)=>{
    heading(title);
    for (const [key,value] of Object.entries(values)) line(`${metricLabels[key]}: ${value==null?'Unavailable':formatMetric(key,value)}`);
  };
  result('Current processor',current);
  if (proposal) result(s.quoteType==='quote'?'Entered negotiated quotation estimate':'Entered what-if proposal',proposal);
  for (const plan of plans) {
    const resultRow=benchmark(s,plan);
    if (!resultRow) continue;
    if (resultRow.comparison) result(plan.provider+' — '+plan.name+' (published estimate)',resultRow.comparison);
    else {
      heading(plan.provider+' — '+plan.name+' (published reference)');
      if (resultRow.subtotal!==null) line('Known monthly charges '+dollars(resultRow.subtotal)+' for '+resultRow.coverage+'% of transactions.');
      line('Missing or inapplicable: '+resultRow.gaps.join(', ')+'.');
    }
    for (const fee of plan.fees) line(`${fee.kind.replaceAll('_',' ')}: ${fee.amount} • checked ${fee.observed}${fee.from?' • effective '+fee.from:' • start unpublished'}${fee.through?' • through '+fee.through:''} • ${fee.url}`);
  }
  return doc;
}

export function registerPaymentSavings(app,{origin,privatePage,protectedWrite,read=query,transact=transaction,
  limit=withinLimit,key=configuredKey}={}) {
  const sameOrigin=(req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const admin=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
  const throttle=(name,max,seconds)=>async(req,res,next)=>{
    if (await limit('payment-savings:'+name+':'+req.ip,max,seconds)) return next();
    return res.set('Retry-After',String(seconds)).sendStatus(429);
  };
  app.get(savingsPath,(req,res)=>res.page('Payment processing savings calculator',calculator({embedded:false,origin}),savingsPath));
  app.get(savingsPath+'/embed',noStore,(req,res)=>{
    res.set('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors https: http:; form-action 'none'");
    res.removeHeader('X-Frame-Options');
    res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>LaundroCat payment savings calculator</title><link rel="stylesheet" href="/styles.css"></head>
      <body><main class="wrap">${calculator({embedded:true,origin})}</main></body></html>`);
  });
  app.get(savingsPath+'/rates',noStore,throttle('rates',120,60),async(req,res)=>res.json({plans:await publicBenchmarks(read)}));
  app.post(savingsPath+'/proposal',noStore,sameOrigin,throttle('proposal',20,900),async(req,res,next)=>{
    const s=readScenario({...req.body,economics:false});
    if (!s) return res.sendStatus(422);
    const date=chicagoDay();
    const doc=proposalDocument(s,await publicBenchmarks(read,date),date);
    res.attachment('laundrocat-payment-estimate.pdf').type('application/pdf');
    doc.on('error',next);
    doc.pipe(res);
    doc.end();
  });
  app.get(savingsPath+'/request',noStore,(req,res)=>{
    if (req.query.received==='1') return res.page('Rate request received',
      '<section class="section narrow"><h1>Rate request received</h1><p>Your request is available for authorized review.</p></section>');
    return res.page('Request a better rate',leadForm(random(),Boolean(key()),{
      activity:req.query.activity,machines:valueText(req.query.machines,10),locations:valueText(req.query.locations,10),sales:valueText(req.query.sales,15)
    }));
  });
  app.post(savingsPath+'/request',noStore,sameOrigin,throttle('lead',5,3600),
    express.raw({type:'multipart/form-data',limit:maxDocumentBytes+64*1024}),async(req,res)=>{
      if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
      let fields;
      try {fields=await new Response(req.body,{headers:{'Content-Type':req.get('content-type')}}).formData();}
      catch {return res.sendStatus(400);}
      if (new Set(fields.keys()).size!==[...fields.keys()].length) return res.sendStatus(400);
      const body=Object.fromEntries([...fields].filter(([,value])=>typeof value==='string'));
      const data=parseLead(body);
      const encryption=key();
      const bad=message=>res.status(422).page('Check your payment rate request',leadForm(data?.submission??random(),Boolean(encryption),body,message));
      if (!data) return bad('Enter your contact details, equipment count, card sales and authorization.');
      const file=fields.get('statement');
      let bytes;
      if (file instanceof File && file.size) {
        if (!encryption || file.size>maxDocumentBytes) return bad(uploadError);
        bytes=Buffer.from(await file.arrayBuffer());
        if (documentFormat(bytes)?.[0]!=='application/pdf') return bad(uploadError);
      }
      await savePaymentSavingsLead(data,{bytes,encryption,transact});
      return res.redirect(303,savingsPath+'/request?received=1');
    });
  app.use(requestsPath,noStore,privatePage,admin);
  const leads=`SELECT l.*,s.lead_id AS statement FROM payment_savings_leads l LEFT JOIN payment_savings_statements s
    ON s.lead_id=l.id AND s.expires_at>UTC_TIMESTAMP() AND l.status<>'closed'`;
  app.get(requestsPath,async(req,res)=>{
    const before=positiveId(req.query.before)||2147483647;
    const rows=await read(leads+' WHERE l.id<? ORDER BY l.id DESC LIMIT 101',[before]);
    const page=rows.slice(0,100);
    res.page('Rate requests',adminLeads(req.user,page)+(rows.length>100?
      `<p><a href="${requestsPath}?before=${page.at(-1).id}">Older requests</a></p>`:''));
  });
  app.get(requestsPath+'/:id',async(req,res)=>{
    const id=positiveId(req.params.id);
    const [row]=id?await read(leads+' WHERE l.id=?',[id]):[];
    return row?res.page('Rate request',adminLeads(req.user,[],row)):res.sendStatus(404);
  });
  app.get(requestsPath+'/:id/statement',async(req,res)=>{
    const id=positiveId(req.params.id);
    const encryption=key();
    if (!id||!encryption) return res.sendStatus(404);
    const [row]=await read(`SELECT s.lead_id,s.encrypted_file,s.iv,s.tag FROM payment_savings_statements s
      JOIN payment_savings_leads l ON l.id=s.lead_id WHERE s.lead_id=? AND s.expires_at>UTC_TIMESTAMP() AND l.status<>'closed'`,[id]);
    if (!row) return res.sendStatus(404);
    res.set({'Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin'});
    return res.attachment('merchant-statement.pdf').type('application/octet-stream').send(openStatement(row,encryption));
  });
  app.post(requestsPath+'/:id',sameOrigin,protectedWrite,async(req,res)=>{
    const id=positiveId(req.params.id),status=req.body?.status;
    if (!id||!['new','reviewing','contacted','closed'].includes(status)) return res.sendStatus(422);
    const saved=await transact(async db=>{
      const [result]=await db.execute('UPDATE payment_savings_leads SET status=? WHERE id=?',[status,id]);
      if (status==='closed') await db.execute('DELETE FROM payment_savings_statements WHERE lead_id=?',[id]);
      return result.affectedRows;
    });
    return saved?res.redirect(303,requestsPath+'/'+id):res.sendStatus(404);
  });
  app.post(requestsPath+'/:id/statement/remove',sameOrigin,protectedWrite,async(req,res)=>{
    const id=positiveId(req.params.id);
    if (!id) return res.sendStatus(404);
    await read('DELETE FROM payment_savings_statements WHERE lead_id=?',[id]);
    return res.redirect(303,requestsPath+'/'+id);
  });
}
