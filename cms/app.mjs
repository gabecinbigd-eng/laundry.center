import { defaultTopic, evaluateSend, loadSendPolicy, normalizeEmail, policyVersion, signupAllowed, suppressAddress, subscriptionEvent, subscriptionStatus } from './send-policy.mjs';
import { DatabaseSync } from 'node:sqlite';
import { trackingHandler } from './tracking.mjs';
import { trackingReport } from './tracking-ui.mjs';
import { emailCampaignLink, saveSocialIntegration, socialProfilePage } from './social-profile.mjs';
import { researchUi } from './research-ui.mjs';
import { marketingUi, writeDeal } from './marketing-ui.mjs';
import { recordConsent, recordMailEvent, stopMail } from './marketing.mjs';
import { transact } from './audiences.mjs';
import { receiveProviderEvent } from './provider-events.mjs';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { addCenter, checkPassword, digest, hashPassword, openStore, token } from './store.mjs';

const db = openStore();
const logo = readFileSync(new URL('./cms-logo.png', import.meta.url));
const stylesheet = readFileSync(new URL('./style.css', import.meta.url));
const origin = process.env.CMS_ORIGIN || 'http://localhost:3080';
const trackingDb = new DatabaseSync(process.env.CMS_DATABASE);
trackingDb.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=25");
const tracking = trackingHandler(trackingDb, origin);
const secure = new URL(origin).protocol === 'https:' ? '; Secure' : '';
const dummy = hashPassword(token());
const loginAttempts = new Map();
const e = value => String(value ?? '').replace(/[&<>"']/g, char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const text = (form,key,max=240) => (form.get(key)||'').trim().slice(0,max);
const stages = ['new','researching','contacted','in_discussion','qualified','closed_won','closed_lost'];
const channels = ['email','sms','call','linkedin','social','letter','meeting','note'];
const page = (title,body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)} · 4DFW CMS</title><link rel="stylesheet" href="/style.css"><link rel="icon" type="image/png" href="/cms-logo.png"><header class="masthead"><div><a href="/"><img src="/cms-logo.png" alt="" width="40" height="40"><span class="brand-name">4DFW <span>CMS</span></span></a></div></header><main><h1>${e(title)}</h1>${body}</main></html>`;
const input = (label,name,required=true) => `<label>${e(label)}<input name="${name}" ${required?'required':''} maxlength="240"></label>`;
const select = (label,name,options) => `<label>${label}<select name="${name}">${options.map(value=>`<option>${e(value)}</option>`).join('')}</select></label>`;
const formStart = (action,csrf='') => `<form method="post" action="${action}"><input type="hidden" name="csrf" value="${e(csrf)}">`;
const list = values => values.length ? '<ul>'+values.map(value=>'<li>'+value+'</li>').join('')+'</ul>' : '<p>No records yet.</p>';
const publicSource = `EXISTS(SELECT 1 FROM sources s WHERE s.project=centers.project
  AND s.center=centers.id AND (s.source LIKE 'Overture Places %' OR s.source='Clean Laundry operator site'))`;
const csrfOk = (form,session) => session && form.get('csrf')===session.csrf;
function reply(res,status,title,body) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});
  res.end(page(title,body));
}
function redirect(res,to) { res.writeHead(303,{Location:to}); res.end(); }
const notFound = res=>reply(res,404,'Page not found','');
async function readBody(req,limit) {
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size += chunk.length;
    if (size>limit) throw new Error('Form is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readForm(req) {
  if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) throw new Error('Invalid form encoding.');
  return new URLSearchParams((await readBody(req,131072)).toString());
}
const marketing=marketingUi(db,{e,text,input,select,formStart,list,reply,redirect,notFound,projectNav});
const enrichment=researchUi(db,{e,text,input,select,formStart,list,reply,redirect,notFound,projectNav});
function limited(req,scope,limit) {
  const now=Date.now();
  for (const [key,value] of loginAttempts) if (value.until<now) loginAttempts.delete(key);
  if (loginAttempts.size>10000) return true;
  const k=scope+':'+req.socket.remoteAddress;
  const attempt=loginAttempts.get(k)||{count:0,until:now+900000};
  attempt.count++;
  loginAttempts.set(k,attempt);
  return attempt.count>limit;
}
function authenticate(req) {
  const raw=req.headers.cookie?.match(/(?:^|;\s*)cms_session=([a-f\d]{64})(?:;|$)/)?.[1];
  return raw ? db.prepare('SELECT * FROM sessions WHERE id=? AND expiry>?').get(digest(raw),Date.now()) : null;
}

async function main(req,res) {
  const url=new URL(req.url,origin);
  const route=url.pathname;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options','nosniff');
  // no-referrer can make browsers send Origin: null for a same-origin form POST.
  res.setHeader('Referrer-Policy','same-origin');
  if (route.startsWith('/t/')) return tracking(req,res,route);
  const posting=req.method==='POST';
  if (posting && route==='/events/mail') {
    if (!req.headers['content-type']?.startsWith('application/json')) return reply(res,415,'Unsupported format','');
    const accepted=receiveProviderEvent(db,await readBody(req,16384),req.headers['x-cms-signature'],process.env.CMS_EVENT_SECRET);
    res.writeHead(accepted?204:403);
    return res.end();
  }
  const oneClick=posting&&/^\/unsubscribe\/[a-f0-9]{64}$/.test(route)&&!req.headers.origin;
  if (posting && !oneClick && req.headers.origin!==origin) return reply(res,403,'Invalid form origin','');
  if (!posting && req.method!=='GET') return reply(res,405,'Method unavailable','');
  if (!posting && route==='/healthz') {
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify({service:'4dfw-cms',status:'ok'}));
  }
  if (!posting && route==='/cms-logo.png') {
    res.setHeader('Content-Type','image/png');
    res.setHeader('Cache-Control','public, max-age=3600');
    return res.end(logo);
  }
  if (!posting && route==='/style.css') {
    res.setHeader('Content-Type','text/css');
    return res.end(stylesheet);
  }
  const preference=route.match(/^\/(unsubscribe|preferences)\/([a-f0-9]{64})$/);
  if (preference) {
    const [,action,secret]=preference;
    const hash=digest(secret);
    const key=db.prepare(`SELECT project,email FROM mail_preferences_tokens WHERE hash=?`).get(hash)||
      db.prepare(`SELECT k.project,coalesce(m.recipient,o.email) AS email FROM opt_out k
        JOIN owners o ON o.project=k.project AND o.id=k.owner
        LEFT JOIN marketing_unsubscribe_links l ON l.token_hash=k.token_hash
        LEFT JOIN marketing_mail m ON m.project=l.project AND m.id=l.mail WHERE k.token_hash=?`).get(hash);
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    if (!key?.email) return notFound(res);
    const topics=[...new Set([defaultTopic,...db.prepare('SELECT topic FROM template_delivery_policy WHERE project=? UNION SELECT topic FROM form_subscription_topics WHERE project=?').all(key.project,key.project).map(row=>row.topic)])];
    if (posting) {
      let form;
      if (oneClick&&req.headers['content-type']?.startsWith('multipart/form-data')) {
        const boundary=req.headers['content-type'].match(/boundary=(?:"([^"]+)"|([^; ]+))/i);
        const raw=(await readBody(req,4096)).toString();
        const delimiter=boundary?.[1]||boundary?.[2];
        const valid=delimiter&&raw.split('--'+delimiter).some(part=>/^\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n$/i.test(part));
        form=new URLSearchParams(valid?'List-Unsubscribe=One-Click':'');
      } else form=await readForm(req);
      if (oneClick&&form.get('List-Unsubscribe')!=='One-Click') return reply(res,400,'Invalid unsubscribe request','');
      const topic=action==='unsubscribe'?'*':text(form,'topic');
      const decision=action==='unsubscribe'?'opt_out':text(form,'decision');
      if ((!topics.includes(topic)&&topic!=='*')||!['opt_in','opt_out'].includes(decision)||(topic==='*'&&decision==='opt_in'))
        return reply(res,400,'Invalid preference','');
      transact(db,()=>subscriptionEvent(db,key.project,key.email,topic,decision,oneClick?'One-click unsubscribe':'Recipient preferences',policyVersion));
      if (oneClick) { res.writeHead(204); return res.end(); }
      return redirect(res,'/preferences/'+secret);
    }
    if (action==='unsubscribe') return reply(res,200,'Unsubscribe from marketing email',formStart(route)+'<button>Stop all marketing email from this project</button></form>');
    const rows=topics.map(topic=>{
      const state=subscriptionStatus(db,key.project,key.email,topic);
      return '<li>'+e(topic)+' · '+e(state)+formStart(route)+
        '<input type="hidden" name="topic" value="'+e(topic)+'"><button name="decision" value="'+
        (state==='subscribed'?'opt_out">Unsubscribe':'opt_in">Subscribe')+'</button></form></li>';
    });
    return reply(res,200,'Email preferences','<ul>'+rows.join('')+'</ul>'+formStart('/unsubscribe/'+secret)+'<button>Stop all marketing email from this project</button></form>');
  }
  if (route==='/login') {
    const loginForm=formStart('/login')+input('Email','email')+
      '<label>Password<input type="password" name="password" autocomplete="current-password" required></label><button>Sign in</button></form>';
    if (!posting) return reply(res,200,'Sign in',loginForm);
    if (limited(req,'login',20)) return reply(res,429,'Try again later','');
    const form=await readForm(req);
    const account=db.prepare('SELECT * FROM accounts WHERE email=?').get(text(form,'email').toLowerCase());
    if (!checkPassword(form.get('password'),account?.password_hash||dummy)||!account) return reply(res,401,'Check your email and password',loginForm);
    const secret=token();
    db.prepare('DELETE FROM sessions WHERE expiry<=?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(digest(secret),account.email,token(),Date.now()+28800000);
    res.setHeader('Set-Cookie','cms_session='+secret+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800'+secure);
    const memberships=db.prepare('SELECT project FROM memberships WHERE email=?').all(account.email);
    return redirect(res,memberships.length===1?'/p/'+memberships[0].project+'/centers':'/');
  }

  const lead=route.match(/^\/lead\/([a-z0-9_-]+)\/([a-z0-9-]+)(\/embed)?$/);
  if (lead) {
    if (posting&&limited(req,'inquiry:'+lead[1],45)) return reply(res,429,'Try again later','');
    const form=posting?await readForm(req):null;
    if (form&&!signupAllowed(db,req.socket.remoteAddress||'unknown',form.get('email'))) return reply(res,429,'Try again later','');
    return marketing.publicForm(res,url,lead[1],lead[2],Boolean(lead[3]),form);
  }
  const publicClaim=route.match(/^\/directory\/([a-z0-9_-]+)(?:\/(\d+))?$/);
  if (publicClaim) {
    const [,project,id]=publicClaim;
    if (!db.prepare('SELECT slug FROM projects WHERE slug=?').get(project)) return notFound(res);
    if (!id && !posting) return directory(res,url,project,true);
    const center=db.prepare('SELECT name,id FROM centers WHERE project=? AND id=? AND '+publicSource).get(project,id||null);
    if (!center) return notFound(res);
    if (!posting) return reply(res,200,'Request verification for '+center.name,
      '<p>Staff review claims using independent evidence. Enter a business contact email. Do not enter a password, EIN or private documents.</p>'+
      formStart(route)+input('Your name','claimant')+input('Business email','email')+input('Owner or legal business name','owner_name')+
      input('Public business site or record supporting your request','evidence')+'<button>Submit for review</button></form>');
    if (limited(req,'claim',20)) return reply(res,429,'Try again later','');
    const form=await readForm(req);
    const claimant=text(form,'claimant'), email=text(form,'email').toLowerCase(), owner=text(form,'owner_name'), evidence=text(form,'evidence');
    if (!claimant||!owner||!/^\S+@\S+\.\S+$/.test(email)||!evidence) return reply(res,422,'Complete the verification request','');
    db.prepare('INSERT OR IGNORE INTO claims(project,center,claimant,email,owner_name,evidence) VALUES(?,?,?,?,?,?)')
      .run(project,center.id,claimant,email,owner,evidence);
    return reply(res,202,'Request received','<p>The claim is pending review.</p>');
  }

  const session=authenticate(req);
  if (!session) return redirect(res,'/login');
  if (route==='/logout' && posting) {
    if (!csrfOk(await readForm(req),session)) return reply(res,403,'Invalid form','');
    db.prepare('DELETE FROM sessions WHERE id=?').run(session.id);
    res.setHeader('Set-Cookie','cms_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'+secure);
    return redirect(res,'/login');
  }
  if (route==='/profile') {
    const helpers={e,input,formStart,reply};
    if (!posting) return socialProfilePage(db,res,session,helpers);
    const form=await readForm(req);
    if (!csrfOk(form,session)) return reply(res,403,'Invalid form','');
    const provider=text(form,'provider'), label=text(form,'label',80);
    try {
      if (form.get('action')==='link') return socialProfilePage(db,res,session,helpers,
        emailCampaignLink(text(form,'destination',2000),text(form,'campaign',120)));
      if (form.get('action')==='save') saveSocialIntegration(db,session.email,provider,label,text(form,'identifier',300));
      else if (form.get('action')==='remove') {
        db.prepare('DELETE FROM profile_social_integrations WHERE email=? AND provider=? AND label=?')
          .run(session.email,provider,label);
      } else return notFound(res);
    } catch(error) {
      if (error.code) throw error;
      return reply(res,422,'Check profile settings','<p>'+e(error.message)+'</p><p><a href="/profile">Back to your profile</a></p>');
    }
    return redirect(res,'/profile');
  }
  if (route==='/'&&!posting) {
    const projects=db.prepare(`SELECT p.* FROM projects p JOIN memberships m ON m.project=p.slug WHERE m.email=? ORDER BY p.name`).all(session.email);
    return reply(res,200,'Your projects','<p><a href="/profile">Profile</a></p>'+list(projects.map(p=>`<a href="/p/${p.slug}/centers">${e(p.name)}</a>`))+
      formStart('/logout',session.csrf)+'<button>Sign out</button></form>');
  }
  const researchRoute=route.match(/^\/p\/([a-z0-9_-]+)\/(?:contacts\/(\d+)\/research|emailprompt)$/);
  if (researchRoute) {
    const [,project,contact]=researchRoute;
    if (!db.prepare('SELECT 1 FROM memberships WHERE email=? AND project=?').get(session.email,project)) return notFound(res);
    const form=posting?await readForm(req):null;
    if (form&&!csrfOk(form,session)) return reply(res,403,'Invalid form','');
    if (contact&&form?.get('action')==='search'&&limited(req,'research:'+session.email,10))
      return reply(res,429,'Try again later','');
    return contact?enrichment.research(res,project,contact,session,form):enrichment.prompt(res,url,project,session,form);
  }
  const subscriptionRoute=route.match(/^\/p\/([a-z0-9_-]+)\/subscriptions\/(\d+)$/);
  if (subscriptionRoute) {
    const [,project,id]=subscriptionRoute;
    if (!db.prepare('SELECT 1 FROM memberships WHERE email=? AND project=?').get(session.email,project)) return notFound(res);
    const entry=db.prepare('SELECT o.email,p.sender FROM owners o JOIN projects p ON p.slug=o.project WHERE o.project=? AND o.id=?').get(project,id);
    if (!entry?.email) return notFound(res);
    const address=normalizeEmail(entry.email);
    if (posting) {
      const form=await readForm(req);
      if (!csrfOk(form,session)) return reply(res,403,'Invalid form','');
      const zone=text(form,'timezone');
      try { if (zone) new Intl.DateTimeFormat('en',{timeZone:zone}); }
      catch { return reply(res,422,'Use an IANA time zone',''); }
      if (zone) db.prepare('INSERT INTO recipient_delivery_settings VALUES(?,?,?) ON CONFLICT(project,email) DO UPDATE SET timezone=excluded.timezone').run(project,address,zone);
      else db.prepare('DELETE FROM recipient_delivery_settings WHERE project=? AND email=?').run(project,address);
      return redirect(res,route);
    }
    const config=loadSendPolicy();
    const history=db.prepare('SELECT * FROM subscription_events WHERE project=? AND email=? ORDER BY id DESC LIMIT 100').all(project,address);
    const topics=[...new Set([defaultTopic,...db.prepare('SELECT topic FROM template_delivery_policy WHERE project=? UNION SELECT topic FROM form_subscription_topics WHERE project=?').all(project,project).map(row=>row.topic)])];
    const last=db.prepare('SELECT max(at) AS at FROM send_reservations WHERE email=?').get(address)?.at;
    const time=value=>value==null?'Unavailable':new Date(value).toISOString();
    const summaries=topics.map(topic=>{
      const state=subscriptionStatus(db,project,address,topic);
      const next=evaluateSend(db,{...entry,project,recipient:address,topic,classification:'marketing',due_at:new Date().toISOString()},config);
      return e(topic)+' · '+e(state)+' · '+e(next.reason)+(next.until?' · '+time(next.until):'');
    });
    const zone=db.prepare('SELECT timezone FROM recipient_delivery_settings WHERE project=? AND email=?').get(project,address)?.timezone;
    const legacy=db.prepare('SELECT decision,source,recorded_at FROM consent_log WHERE project=? AND owner=? ORDER BY id DESC LIMIT 100').all(project,id);
    return reply(res,200,'Email subscriptions','<p>'+e(address)+'</p><p>Last send reservation '+time(last)+'</p>'+list(summaries)+
      formStart(route,session.csrf)+'<label>Recipient IANA time zone<input name="timezone" value="'+e(zone)+'"></label><button>Save time zone</button></form>'+
      '<h2>Address consent history</h2>'+list(history.map(row=>e(row.topic+' · '+row.decision+' · '+row.source+' · '+row.version+' · '+time(row.at))))+
      '<h2>Contact consent history</h2>'+list(legacy.map(row=>e(row.decision+' · '+row.source+' · '+row.recorded_at))));
  }
  const trackingRoute=route.match(/^\/p\/([a-z0-9_-]+)\/tracking\/(\d+)$/);
  if (trackingRoute && !posting) {
    const [,project,id]=trackingRoute;
    if (!db.prepare('SELECT 1 FROM memberships WHERE email=? AND project=?').get(session.email,project)) return notFound(res);
    return trackingReport(db,res,url,project,id,reply,notFound);
  }
  const extension=route.match(/^\/p\/([a-z0-9_-]+)\/(audiences|forms|campaigns|automations|deals)$/);
  if (extension) {
    const [,project,section]=extension;
    if (!db.prepare('SELECT 1 FROM memberships WHERE email=? AND project=?').get(session.email,project)) return notFound(res);
    if (!posting) return marketing.render(res,url,project,section,session);
    const form=await readForm(req);
    if (!csrfOk(form,session)) return reply(res,403,'Invalid form','');
    return marketing.change(res,project,section,session,form);
  }
  const match=route.match(/^\/p\/([a-z0-9_-]+)\/(centers|workflows|contacts|pipeline)(?:\/(\d+|new))?(?:\/([a-z]+))?$/);
  if (!match) return notFound(res);
  const [,project,section,id,action]=match;
  if (!db.prepare('SELECT 1 FROM memberships WHERE email=? AND project=?').get(session.email,project)) return notFound(res);
  if (!posting && section==='centers' && !id) return directory(res,url,project,false);
  if (!posting && section==='workflows' && !id) return workflows(res,project,session.csrf);
  if (section==='contacts'||section==='pipeline') {
    return posting||id ? notFound(res) : relatedRecords(res,url,project,section);
  }
  if (posting) {
    const form=await readForm(req);
    if (!csrfOk(form,session)) return reply(res,403,'Invalid form','');
    if (section==='workflows') return changeWorkflow(res,project,id,action,form);
    if (id==='new') {
      const street=text(form,'street'), city=text(form,'city'), region=text(form,'region'), postal=text(form,'postal');
      const services=text(form,'services').split(';').map(s=>s.trim()).filter(Boolean);
      const centerId=addCenter(db,project,{name:text(form,'name'),street,city,region,postal,source:'operator',
        source_id:token(),source_url:text(form,'source'),observed:new Date().toISOString().slice(0,10),services});
      return centerId ? redirect(res,`/p/${project}/centers/${centerId}`) : reply(res,422,'Enter a complete U.S. street address','');
    }
    return changeCenter(res,project,id,action,form,session);
  }
  if (id==='new') return reply(res,200,'Add a Laundry Center',formStart(route,session.csrf)+
    input('Name','name')+input('Street including unit','street')+input('City','city')+input('Two-letter state','region')+
    input('ZIP','postal')+input('Services separated by semicolons','services',false)+input('Source URL or citation','source')+
    '<button>Save center</button></form>');
  if (section==='centers'&&id) return centerPage(res,project,id,session.csrf);
  return notFound(res);
}

function projectNav(project) {
  const prefix='/p/'+project;
  return `<nav aria-label="Project"><a href="${prefix}/centers">Centers</a> · <a href="${prefix}/contacts">Contacts</a> ·
    <a href="${prefix}/deals">Deal board</a> · <a href="${prefix}/workflows">Workflows</a> ·
    <a href="${prefix}/audiences">Audiences</a> · <a href="${prefix}/forms">Forms</a> · <a href="${prefix}/campaigns">Campaigns</a> ·
    <a href="${prefix}/automations">Automations</a> · <a href="/profile">Profile</a></nav>`;
}

function relatedRecords(res,url,project,section) {
  const prefix='/p/'+project;
  const query=(url.searchParams.get('q')||'').trim().slice(0,120);
  const filter=url.searchParams.get('kind');
  const kind=['pitch','acquisition'].includes(filter) ? filter : '';
  const offset=Math.max(0,Math.min(100000,Number.parseInt(url.searchParams.get('offset'),10)||0));
  const nav=projectNav(project)+`<form action="${prefix}/${section}"><label>Search <input name="q" value="${e(query)}"></label>
    ${section==='pipeline'?`<label>Pipeline<select name="kind"><option value="">All opportunities</option>
    <option value="pitch"${kind==='pitch'?' selected':''}>Service pitch</option>
    <option value="acquisition"${kind==='acquisition'?' selected':''}>Acquisition</option></select></label>`:''}<button>Filter</button></form>`;
  const rows=section==='contacts' ?
    db.prepare(`SELECT o.id,o.name,o.email,o.phone,o.verified_at,o.suppressed
      FROM owners o WHERE o.project=? AND instr(lower(o.name||' '||coalesce(o.email,'')),lower(?))>0
      ORDER BY o.name,o.id LIMIT 51 OFFSET ?`).all(project,query,offset).map(row=>{
      const centers=db.prepare(`SELECT c.id,c.name FROM centers c JOIN center_owners link ON link.center=c.id AND link.project=c.project
        WHERE c.project=? AND link.owner=? ORDER BY c.name`).all(project,row.id);
      const properties=db.prepare('SELECT kind,name,value FROM contact_properties WHERE project=? AND owner=? ORDER BY kind,name').all(project,row.id);
      return `${e(row.name)} <small>· Contact #${row.id}</small> · <a href="${prefix}/contacts/${row.id}/research">Research</a> · <a href="${prefix}/subscriptions/${row.id}">Subscriptions</a> · <a href="${prefix}/emailprompt?owner=${row.id}">Email prompt</a> · ${e(row.email||row.phone||'No contact method')} ${row.verified_at?' · Verified':''}${row.suppressed?' · Suppressed':''}
        ${properties.length?`<br><small>${properties.map(item=>e(item.kind+' · '+item.name+(item.kind==='field'?' = '+item.value:''))).join(' | ')}</small>`:''}
        <br><small>${centers.map(c=>`<a href="${prefix}/centers/${c.id}">${e(c.name)}</a>`).join(' · ')}</small>`;
    }) :
    db.prepare(`SELECT o.center,o.kind,o.stage,o.notes,c.name,c.city,c.region FROM opportunities o
      JOIN centers c ON c.id=o.center AND c.project=o.project
      WHERE o.project=? AND (?='' OR o.kind=?) AND instr(lower(c.name||' '||c.city||' '||c.region||' '||o.notes),lower(?))>0
      ORDER BY o.id DESC LIMIT 51 OFFSET ?`).all(project,kind,kind,query,offset).map(row=>
      `<a href="${prefix}/centers/${row.center}">${e(row.name)}</a> · ${e(row.city)}, ${e(row.region)} ·
        ${row.kind==='pitch'?'Service pitch':'Acquisition'} · ${e(row.stage.replaceAll('_',' '))}`);
  const path=`${prefix}/${section}?q=${encodeURIComponent(query)}&amp;kind=${kind}&amp;offset=`;
  return reply(res,200,section==='contacts'?'Business contacts':'Opportunity pipeline',nav+list(rows.slice(0,50))+
    (offset>0?`<a href="${path}${Math.max(0,offset-50)}">Previous page</a> `:'')+
    (rows.length>50?`<a href="${path}${offset+50}">Next page</a>`:''));
}

function directory(res,url,project,isPublic) {
  const q=(url.searchParams.get('q')||'').trim().slice(0,120);
  const offset=Math.max(0,Math.min(100000,Number.parseInt(url.searchParams.get('offset'),10)||0));
  const path=isPublic ? '/directory/'+project : '/p/'+project+'/centers';
  const where=` FROM centers WHERE project=? AND instr(lower(name||' '||street||' '||city||' '||region||' '||postal),lower(?))>0`;
  const result=isPublic&&!q?[]:db.prepare('SELECT id,name,street,city,region,postal'+where+
    (isPublic?' AND '+publicSource:'')+' ORDER BY name,id LIMIT 51 OFFSET ?').all(project,q,offset);
  const total=isPublic ? '' : '<p>'+db.prepare('SELECT count(*) AS total'+where).get(project,q).total+' matching centers</p>';
  return reply(res,200,'Laundry Center directory',`<form action="${path}"><label>Name, street, city, state or ZIP
    <input name="q" value="${e(q)}"></label><button>Search</button></form>${total}`+
    (isPublic?'':projectNav(project)+'<p><a href="'+path+'/new">Add center</a></p>')+
    '<p><small>Directory source: <a href="https://docs.overturemaps.org/attribution/">Overture Maps Foundation</a>. Listings may be incomplete or out of date.</small></p>'+
    list(result.slice(0,50).map(c=>`<a href="${path}/${c.id}">${e(c.name)}</a><br><small>${e([c.street,c.city,c.region,c.postal].join(', '))}</small>`))+
    (offset>0?`<a href="${path}?q=${encodeURIComponent(q)}&amp;offset=${Math.max(0,offset-50)}">Previous page</a> `:'')+
    (result.length>50?`<a href="${path}?q=${encodeURIComponent(q)}&amp;offset=${offset+50}">Next page</a>`:''));
}

function centerPage(res,project,id,csrf) {
  const row=db.prepare('SELECT * FROM centers WHERE project=? AND id=?').get(project,id);
  if (!row) return notFound(res);
  const base=`/p/${project}/centers/${id}`;
  const owners=db.prepare(`SELECT o.*,c.role FROM owners o JOIN center_owners c ON c.owner=o.id AND c.project=o.project
    WHERE c.project=? AND c.center=? ORDER BY o.name`).all(project,id);
  const query = table=>db.prepare(`SELECT * FROM ${table} WHERE project=? AND center=? ORDER BY rowid DESC LIMIT 100`).all(project,id);
  const start = action=>formStart(base+'/'+action,csrf);
  const ownerSelector=label=>`<label>${label}<select name="owner"><option value="">Select</option>${owners.map(o=>`<option value="${o.id}">${e(o.name)}</option>`).join('')}</select></label>`;
  const workflowList=db.prepare('SELECT id,name FROM workflows WHERE project=? AND active=1 ORDER BY name').all(project);
  const opportunities=query('opportunities');
  const pipeline=['pitch','acquisition'].map(kind=>{
    const current=opportunities.find(item=>item.kind===kind);
    return `<h3>${kind==='pitch'?'Service pitch':'Acquisition'} · ${e(current?.stage||'new')}</h3>`+start('opportunity')+
    `<input type="hidden" name="kind" value="${kind}"><label>Stage<select name="stage">${stages.map(stage=>`<option${current?.stage===stage?' selected':''}>${stage}</option>`).join('')}</select></label>
      <label>Notes<textarea name="notes">${e(current?.notes)}</textarea></label><button>Save</button></form>`;
  }).join('');
  return reply(res,200,row.name,`${projectNav(project)}<p>${e([row.street,row.city,row.region,row.postal].join(', '))}</p>
    <p>${e(row.phone)} ${e(row.website)}</p><h2>Services</h2>`+list(query('services').map(s=>e(s.service)))+
    start('service')+input('Additional service','name')+'<button>Add service</button></form>'+
    '<h2>People and ownership</h2>'+list(owners.map(o=>e([o.name,o.role,o.email,o.phone,o.source].filter(Boolean).join(' · '))+
      (o.suppressed?' · Suppressed':start('suppression')+`<input type="hidden" name="owner" value="${o.id}"><button>Suppress email</button></form>`)))+
    start('owner')+input('Contact name','name')+input('Contact email','email',false)+input('Business phone','phone',false)+
    select('Role','role',['owner','manager','broker','other'])+input('Evidence or source','source')+
    '<label><input type="checkbox" name="optin"> Documented opt-in for automated email</label><button>Save contact</button></form>'+
    '<h2>Opportunities</h2>'+pipeline+'<h2>Conversation history</h2>'+list(query('activities').map(a=>
      `${e(a.created_at)} · ${e(a.direction)} ${e(a.channel)} · ${e(a.body)}`))+
    start('activity')+ownerSelector('Contact (optional)')+select('Channel','channel',channels)+select('Direction','direction',['inbound','outbound','internal'])+
    '<label>Summary<textarea name="notes" required></textarea></label><button>Log activity</button></form>'+
    '<h2>Ownership claims</h2>'+list(query('claims').map(c=>`${e(c.claimant)} · ${e(c.email)} · ${e(c.owner_name)} · ${e(c.evidence)} · ${e(c.state)}`+
      (c.state!=='pending'?'':start('claim')+`<input type="hidden" name="claim" value="${c.id}">`+
      select('Decision','state',['verified','declined'])+input('Independent verification evidence','evidence')+'<button>Record decision</button></form>')))+
    '<h2>Scheduled email</h2>'+list(query('queue').map(q=>`${e(q.due_at)} UTC · ${e(q.state)}`))+
    (workflowList.length?start('enroll')+ownerSelector('Opted-in contact')+'<label>Workflow<select name="workflow">'+
      workflowList.map(w=>`<option value="${w.id}">${e(w.name)}</option>`).join('')+'</select></label><button>Enroll contact</button></form>':'<p>No active workflows.</p>')+
    '<h2>Sources</h2>'+list(query('sources').map(s=>`${e(s.source)} · ${e(s.source_url)} · ${e(s.observed)}`)));
}

function changeCenter(res,project,id,action,f,session) {
  if (!db.prepare('SELECT 1 FROM centers WHERE project=? AND id=?').get(project,id||null)) return notFound(res);
  const get=(key,max)=>text(f,key,max);
  const owner=get('owner');
  const linked=owner&&db.prepare('SELECT 1 FROM center_owners WHERE project=? AND center=? AND owner=?').get(project,id,owner);
  if (action==='service'&&get('name')) db.prepare('INSERT OR IGNORE INTO services VALUES(?,?,?)').run(project,id,get('name'));
  else if (action==='owner'&&get('name')&&get('source')&&['owner','manager','broker','other'].includes(get('role'))) {
    const email=get('email').toLowerCase();
    if (email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(res,422,'Enter a valid email','');
    db.exec('BEGIN IMMEDIATE');
    try {
      const record=email?db.prepare('SELECT id FROM owners WHERE project=? AND email=? ORDER BY id LIMIT 1').get(project,email):null;
      const key=record?.id||db.prepare('INSERT INTO owners(project,name,email,phone,source,opted_in) VALUES(?,?,?,?,?,?)')
        .run(project,get('name'),email||null,get('phone')||null,get('source'),f.has('optin')?1:0).lastInsertRowid;
      if (email&&f.has('optin')) {
        recordConsent(db,project,key,'opt_in','Documented by '+session.email+' · '+get('source'));
        db.prepare('UPDATE owners SET opted_in=1 WHERE project=? AND id=?').run(project,key);
      }
      db.prepare('INSERT OR IGNORE INTO center_owners VALUES(?,?,?,?)').run(project,id,key,get('role'));
      db.exec('COMMIT');
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  } else if (action==='opportunity'&&['pitch','acquisition'].includes(get('kind'))&&stages.includes(get('stage'))) {
    transact(db,()=>writeDeal(db,project,id,get('kind'),get('stage'),get('notes',4000),session.email));
  } else if (action==='activity'&&channels.includes(get('channel'))&&['inbound','outbound','internal'].includes(get('direction'))&&get('notes',4000)&&(!owner||linked)) {
    db.prepare('INSERT INTO activities(project,center,owner,channel,direction,body) VALUES(?,?,?,?,?,?)')
      .run(project,id,owner||null,get('channel'),get('direction'),get('notes',4000));
    if (owner&&get('direction')==='inbound') {
      db.prepare("UPDATE queue SET state='stopped' WHERE project=? AND owner=? AND state='scheduled'").run(project,owner);
      stopMail(db,project,owner,'replied');
    }
  } else if (action==='suppression'&&linked) {
    transact(db,()=>{
      recordConsent(db,project,owner,'unsubscribe','Operator suppression');
      const address=db.prepare('SELECT email FROM owners WHERE project=? AND id=?').get(project,owner).email;
      if (address) suppressAddress(db,project,address,'operator suppression');
      db.prepare('UPDATE owners SET suppressed=1 WHERE project=? AND id=?').run(project,owner);
    });
    db.prepare("UPDATE queue SET state='stopped' WHERE project=? AND owner=? AND state='scheduled'").run(project,owner);
  } else if (action==='claim'&&['verified','declined'].includes(get('state'))&&get('evidence')) {
    const claim=db.prepare("SELECT id,claimant,email FROM claims WHERE project=? AND center=? AND id=? AND state='pending'").get(project,id,get('claim'));
    if (!claim) return notFound(res);
    db.exec('BEGIN IMMEDIATE');
    try {
      const updated=db.prepare(`UPDATE claims SET state=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP WHERE project=? AND id=? AND state='pending'`)
        .run(get('state'),session.email,project,claim.id);
      if (updated.changes && get('state')==='verified') {
        const contact=db.prepare('SELECT id FROM owners WHERE project=? AND email=? ORDER BY id LIMIT 1').get(project,claim.email);
        const key=contact?.id||db.prepare("INSERT INTO owners(project,name,email,source,verified_at) VALUES(?,?,?,?,CURRENT_TIMESTAMP)")
          .run(project,claim.claimant,claim.email,'Verified claim '+claim.id+': '+get('evidence')).lastInsertRowid;
        db.prepare(`INSERT INTO center_owners VALUES(?,?,?,'owner')
          ON CONFLICT(project,center,owner) DO UPDATE SET role='owner'`).run(project,id,key);
      }
      if (updated.changes) db.prepare("INSERT INTO activities(project,center,channel,direction,body) VALUES(?,?,'note','internal',?)")
        .run(project,id,'Claim '+claim.id+' '+get('state')+' by '+session.email+'. Evidence: '+get('evidence'));
      db.exec('COMMIT');
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  } else if (action==='enroll'&&linked) {
    const contact=db.prepare('SELECT email FROM owners WHERE project=? AND id=?').get(project,owner);
    const steps=db.prepare('SELECT s.* FROM steps s JOIN workflows w ON w.id=s.workflow AND w.project=s.project WHERE s.project=? AND w.id=? AND w.active=1 ORDER BY s.id')
      .all(project,get('workflow'));
    if (subscriptionStatus(db,project,contact?.email,defaultTopic)!=='subscribed'||!steps.length) return reply(res,422,'An opted-in contact and active workflow with steps are required','');
    let clock=Date.now();
    for (const s of steps) {
      clock+=s.delay_hours*3600000;
      db.prepare('INSERT OR IGNORE INTO queue(project,center,owner,step,due_at) VALUES(?,?,?,?,?)')
        .run(project,id,owner,s.id,new Date(clock).toISOString());
    }
  } else return reply(res,422,'Check the required fields','');
  return redirect(res,`/p/${project}/centers/${id}`);
}

function workflows(res,project,csrf) {
  const base=`/p/${project}/workflows`;
  const all=db.prepare('SELECT * FROM workflows WHERE project=? ORDER BY id').all(project);
  return reply(res,200,'Email workflows',`<p><a href="/p/${project}/centers">Laundry Centers</a></p>
    <p>Add delays in hours. Each delay starts after the previous step. Enroll a contact from the center page.</p>`+
    formStart(base+'/new',csrf)+input('Workflow name','name')+'<button>Create draft</button></form>'+
    all.map(w=>`<section><h2>${e(w.name)} · ${w.active?'Active':'Paused'}</h2>`+
      list(db.prepare('SELECT * FROM steps WHERE project=? AND workflow=? ORDER BY id').all(project,w.id)
        .map(s=>`${s.delay_hours} hours · ${e(s.subject)}`))+
      formStart(base+'/'+w.id+'/step',csrf)+'<label>Delay in hours<input name="delay" type="number" min="0" max="8760" required></label>'+
      input('Subject','subject')+'<label>Email body<textarea name="body" required></textarea></label><button>Add email step</button></form>'+
      formStart(base+'/'+w.id+'/toggle',csrf)+`<button>${w.active?'Pause':'Activate'}</button></form></section>`).join(''));
}
function changeWorkflow(res,project,id,action,f) {
  if (id==='new'&&text(f,'name')) db.prepare('INSERT INTO workflows(project,name) VALUES(?,?)').run(project,text(f,'name'));
  else if (!db.prepare('SELECT 1 FROM workflows WHERE project=? AND id=?').get(project,id||null)) return notFound(res);
  else if (action==='toggle') db.prepare('UPDATE workflows SET active=1-active WHERE project=? AND id=?').run(project,id);
  else if (action==='step'&&/^\d{1,4}$/.test(text(f,'delay'))&&Number(text(f,'delay'))<=8760&&text(f,'subject')&&text(f,'body',8000)) {
    db.prepare('INSERT INTO steps(project,workflow,delay_hours,subject,body) VALUES(?,?,?,?,?)')
      .run(project,id,Number(text(f,'delay')),text(f,'subject'),text(f,'body',8000));
  } else return reply(res,422,'Check workflow fields','');
  return redirect(res,`/p/${project}/workflows`);
}

createServer((req,res)=>main(req,res).catch(error=>{
  console.error(error.code||error.name);
  if (!res.headersSent) reply(res,500,'The request could not be completed','');
  else res.end();
})).listen(process.env.PORT||3080);
