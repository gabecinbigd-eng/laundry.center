import { createHash } from 'node:crypto';

const hour=3600000;
const day=24*hour;
export const normalizeEmail=value=>String(value??'').trim().toLowerCase();
export const topicPattern=/^[a-z0-9][a-z0-9-]{0,39}$/;
export const defaultTopic='general';
export const policyVersion='cms-marketing-1';

export function migrateSendPolicy(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS subscription_events(
      id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),email TEXT NOT NULL,topic TEXT NOT NULL,
      decision TEXT NOT NULL,source TEXT NOT NULL,version TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS subscription_lookup ON subscription_events(project,email,topic,id DESC);
    CREATE TABLE IF NOT EXISTS address_suppressions(
      project TEXT NOT NULL,email TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(project,email));
    CREATE TABLE IF NOT EXISTS template_delivery_policy(
      project TEXT NOT NULL,template INTEGER NOT NULL,topic TEXT NOT NULL,classification TEXT NOT NULL CHECK(classification='marketing'),
      PRIMARY KEY(project,template),FOREIGN KEY(project,template) REFERENCES message_templates(project,id));
    CREATE TABLE IF NOT EXISTS mail_delivery_policy(
      id INTEGER PRIMARY KEY REFERENCES marketing_mail(id),topic TEXT NOT NULL,classification TEXT NOT NULL CHECK(classification='marketing'));
    CREATE TABLE IF NOT EXISTS form_subscription_topics(project TEXT NOT NULL,form INTEGER NOT NULL,topic TEXT NOT NULL,PRIMARY KEY(project,form),FOREIGN KEY(project,form) REFERENCES lead_forms(project,id));
    CREATE TABLE IF NOT EXISTS recipient_delivery_settings(project TEXT NOT NULL,email TEXT NOT NULL,timezone TEXT NOT NULL,PRIMARY KEY(project,email));
    CREATE TABLE IF NOT EXISTS mail_preferences_tokens(hash TEXT PRIMARY KEY,project TEXT NOT NULL,email TEXT NOT NULL,mail INTEGER);
    CREATE TABLE IF NOT EXISTS send_reservations(
      delivery TEXT PRIMARY KEY,email TEXT NOT NULL,provider TEXT NOT NULL,domain TEXT NOT NULL,pool TEXT,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sends_by_address ON send_reservations(email,at);
    CREATE INDEX IF NOT EXISTS sends_by_provider ON send_reservations(provider,at);
    CREATE INDEX IF NOT EXISTS sends_by_domain ON send_reservations(domain,at);
    CREATE INDEX IF NOT EXISTS sends_by_pool ON send_reservations(pool,at);
    CREATE TABLE IF NOT EXISTS mail_deferrals(delivery TEXT PRIMARY KEY,until INTEGER,reason TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS provider_send_backoff(provider TEXT PRIMARY KEY,until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS legacy_provider_events(delivery INTEGER NOT NULL,event_id TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(delivery,event_id));
    CREATE TABLE IF NOT EXISTS signup_limits(key TEXT PRIMARY KEY,until INTEGER NOT NULL,requests INTEGER NOT NULL);
    INSERT OR IGNORE INTO template_delivery_policy SELECT project,id,'general','marketing' FROM message_templates;
    INSERT OR IGNORE INTO mail_delivery_policy SELECT id,'general','marketing' FROM marketing_mail;
    CREATE INDEX IF NOT EXISTS suppressions_by_email ON address_suppressions(email);
    CREATE INDEX IF NOT EXISTS marketing_recipient_email ON marketing_mail(lower(trim(recipient)),state);
    CREATE INDEX IF NOT EXISTS owners_normalized_email ON owners(lower(trim(email)));
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT 1 FROM cms_migrations WHERE version=5').get()) {
      // Promote active, documented opt-ins only. Older history remains in consent_log.
      db.exec(`
        INSERT INTO subscription_events(project,email,topic,decision,source,version,at)
        SELECT l.project,lower(trim(o.email)),'general','opt_in',l.source,'legacy-documented',unixepoch(l.recorded_at)*1000
        FROM consent_log l JOIN owners o ON o.project=l.project AND o.id=l.owner
        WHERE l.id=(SELECT max(h.id) FROM consent_log h WHERE h.project=l.project AND h.owner=l.owner AND h.decision IN ('opt_in','unsubscribe'))
          AND l.decision='opt_in' AND o.opted_in=1 AND o.suppressed=0 AND o.email IS NOT NULL;
        INSERT OR IGNORE INTO address_suppressions
          SELECT m.project,lower(trim(m.recipient)),'hard bounce',unixepoch(ev.created_at)*1000
          FROM mail_events ev JOIN marketing_mail m ON m.project=ev.project AND m.id=ev.mail
          WHERE ev.kind='bounced' AND m.mode='live';
        INSERT OR IGNORE INTO send_reservations
          SELECT 'marketing:'||m.id,lower(trim(m.recipient)),'legacy-unknown',lower(substr(p.sender,instr(p.sender,'@')+1)),NULL,unixepoch(ev.created_at)*1000
          FROM mail_events ev JOIN marketing_mail m ON m.project=ev.project AND m.id=ev.mail JOIN projects p ON p.slug=m.project
          WHERE ev.kind IN ('accepted','needs_review') AND m.mode='live' AND unixepoch(ev.created_at) IS NOT NULL
          ORDER BY ev.id;
        INSERT OR IGNORE INTO address_suppressions
          SELECT project,lower(trim(email)),'legacy suppression',unixepoch()*1000 FROM owners WHERE suppressed=1 AND email IS NOT NULL;
        INSERT INTO cms_migrations(version) VALUES(5);
      `);
    }
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}

export function subscriptionEvent(db,project,address,topic,decision,source,version,now=Date.now()) {
  const email=normalizeEmail(address);
  if (!email || !(topic==='*'||topicPattern.test(topic))) return;
  const last=db.prepare(`SELECT decision FROM subscription_events WHERE project=? AND email=? AND topic=? ORDER BY id DESC LIMIT 1`).get(project,email,topic);
  if (decision==='opt_out' && last?.decision===decision) return;
  db.prepare('INSERT INTO subscription_events(project,email,topic,decision,source,version,at) VALUES(?,?,?,?,?,?,?)')
    .run(project,email,topic,decision,source,version,now);
  if (decision==='opt_out') {
    db.prepare(`UPDATE marketing_mail SET state='unsubscribed' WHERE project=? AND lower(trim(recipient))=?
      AND state='queued' AND mode='live' AND (?='*' OR id IN (SELECT id FROM mail_delivery_policy WHERE topic=?))`)
      .run(project,email,topic,topic);
    if (topic==='*' || topic===defaultTopic) db.prepare(`UPDATE queue SET state='stopped' WHERE project=? AND state='scheduled'
      AND owner IN (SELECT id FROM owners WHERE project=? AND lower(trim(email))=?)`).run(project,project,email);
  }
}

export function suppressAddress(db,project,address,reason,now=Date.now()) {
  const email=normalizeEmail(address);
  db.prepare(`INSERT INTO address_suppressions VALUES(?,?,?,?) ON CONFLICT(project,email)
    DO UPDATE SET reason=excluded.reason,at=excluded.at
    WHERE address_suppressions.reason NOT IN ('hard bounce','spam complaint')
      AND excluded.reason IN ('hard bounce','spam complaint')`).run(project,email,reason,now);
  db.prepare("UPDATE marketing_mail SET state='suppressed' WHERE lower(trim(recipient))=? AND (project=? OR ? IN ('hard bounce','spam complaint')) AND state='queued' AND mode='live'").run(email,project,reason);
  db.prepare(`UPDATE queue SET state='stopped' WHERE project=? AND state='scheduled'
    AND owner IN (SELECT id FROM owners WHERE project=? AND lower(trim(email))=?)`).run(project,project,email);
}

export function subscriptionStatus(db,project,address,topic) {
  const email=normalizeEmail(address);
  const hard=db.prepare('SELECT reason FROM address_suppressions WHERE email=? AND (project=? OR reason IN (\'hard bounce\',\'spam complaint\')) ORDER BY at LIMIT 1').get(email,project);
  if (hard) return hard.reason;
  if (db.prepare('SELECT 1 FROM owners WHERE project=? AND lower(trim(email))=? AND suppressed=1').get(project,email)) return 'contact suppressed';
  const event=db.prepare(`SELECT topic,decision FROM subscription_events WHERE project=? AND email=? AND topic IN (?, '*')
    AND decision IN ('opt_in','opt_out') ORDER BY id DESC LIMIT 1`).get(project,email,topic);
  return event?.topic===topic&&event.decision==='opt_in'?'subscribed':event?'unsubscribed':'consent unknown';
}

export function loadSendPolicy(raw=process.env.CMS_MARKETING_LIMITS) {
  if (!raw) return null;
  const value=JSON.parse(raw);
  const positive=n=>Number.isSafeInteger(n)&&n>0;
  const zone=name=>typeof name==='string'&&new Intl.DateTimeFormat('en',{timeZone:name});
  const validLimits=limits=>limits&&['spacingMinutes','cap24h','cap7d'].every(key=>positive(limits[key]));
  if (!validLimits(value)||!zone(value.fallbackZone)||!positive(value.providerPerMinute)||!positive(value.domainPerMinute)||
      !positive(value.expirationHours)||(value.temporaryBackoffSeconds!==undefined&&!positive(value.temporaryBackoffSeconds))||!value.provider||typeof value.provider!=='string'||
      (value.pool&&(!positive(value.poolPerMinute)||typeof value.pool!=='string'))||
      ![value.startHour,value.endHour].every(n=>Number.isInteger(n)&&n>=0&&n<=24)||
      value.startHour===24||value.endHour===0||value.startHour===value.endHour||
      (value.groups&&(!Array.isArray(value.groups)||!value.groups.every(group=>['list','tag'].includes(group.kind)&&group.name&&validLimits(group)))))
    throw Error('Invalid CMS_MARKETING_LIMITS configuration.');
  return value;
}

function windowTime(now,zone,start,end) {
  const formatter=new Intl.DateTimeFormat('en',{timeZone:zone,hour:'2-digit',hourCycle:'h23'});
  for (let candidate=now;candidate<=now+26*hour;candidate=Math.floor(candidate/60000)*60000+60000) {
    const local=Number(formatter.format(candidate));
    if (start<end?local>=start&&local<end:local>=start||local<end) return candidate;
  }
  throw Error('No next local sending window.');
}

export function evaluateSend(db,entry,config,now=Date.now()) {
  if (entry.classification!=='marketing') return {state:'suppressed',reason:'classification unavailable'};
  const email=normalizeEmail(entry.recipient);
  const subscription=subscriptionStatus(db,entry.project,email,entry.topic);
  if (subscription!=='subscribed') return {state:'suppressed',reason:subscription};
  if (!config) return {state:'deferred',reason:'launch limits not configured'};
  const original=Date.parse(entry.due_at);
  const expires=original+config.expirationHours*hour;
  if (!Number.isFinite(original)||now>=expires) return {state:'expired',reason:'sending window expired'};
  const domain=entry.sender.split('@').at(-1).toLowerCase();
  const limits={...config};
  const groups=db.prepare(`SELECT DISTINCT p.kind,p.name FROM contact_properties p JOIN owners o ON o.project=p.project AND o.id=p.owner
    WHERE lower(trim(o.email))=? AND p.kind IN ('list','tag')`).all(email);
  for (const group of config.groups||[]) if (groups.some(row=>row.kind===group.kind&&row.name===group.name)) {
    limits.spacingMinutes=Math.max(limits.spacingMinutes,group.spacingMinutes);
    limits.cap24h=Math.min(limits.cap24h,group.cap24h);
    limits.cap7d=Math.min(limits.cap7d,group.cap7d);
  }
  let until=Math.max(now,original), reason=original>now?'scheduled time':'ready';
  const defer=(time,why)=>{ if (time>until) { until=time; reason=why; } };
  const latest=db.prepare('SELECT max(at) AS at FROM send_reservations WHERE email=?').get(email).at;
  if (latest!==null) defer(latest+limits.spacingMinutes*60000,'minimum spacing');
  const cap=(field,key,period,count,why)=>{
    const row=db.prepare(`SELECT at FROM send_reservations WHERE ${field}=? AND at>? ORDER BY at DESC LIMIT 1 OFFSET ?`)
      .get(key,now-period,count-1);
    if (row) defer(row.at+period,why);
  };
  cap('email',email,day,limits.cap24h,'rolling 24-hour cap');
  cap('email',email,7*day,limits.cap7d,'rolling seven-day cap');
  cap('provider',config.provider,60000,config.providerPerMinute,'provider pacing');
  cap('domain',domain,60000,config.domainPerMinute,'sending domain pacing');
  if (config.pool) cap('pool',config.pool,60000,config.poolPerMinute,'outbound pool pacing');
  defer(db.prepare('SELECT until FROM provider_send_backoff WHERE provider=?').get(config.provider)?.until||0,'provider backoff');
  const zone=db.prepare('SELECT timezone FROM recipient_delivery_settings WHERE project=? AND email=?').get(entry.project,email)?.timezone||config.fallbackZone;
  const adjusted=windowTime(until,zone,config.startHour,config.endHour);
  defer(adjusted,'recipient local sending hours');
  if (until>=expires) return {state:'expired',reason:'next eligible time exceeds expiration'};
  return {state:until>now?'deferred':'eligible',reason,until,email,domain};
}

// Called in the same BEGIN IMMEDIATE transaction as marking a queue item sending.
export function reserveSend(db,entry,delivery,config,now=Date.now()) {
  const result=evaluateSend(db,entry,config,now);
  if (result.state==='eligible') {
    db.prepare('INSERT INTO send_reservations VALUES(?,?,?,?,?,?)').run(delivery,result.email,config.provider,result.domain,config.pool||null,now);
    db.prepare('DELETE FROM mail_deferrals WHERE delivery=?').run(delivery);
  } else db.prepare(`INSERT INTO mail_deferrals VALUES(?,?,?) ON CONFLICT(delivery)
    DO UPDATE SET until=excluded.until,reason=excluded.reason`).run(delivery,result.until??null,result.reason);
  return result;
}

export function providerBackoff(db,provider,until) {
  db.prepare(`INSERT INTO provider_send_backoff VALUES(?,?) ON CONFLICT(provider)
    DO UPDATE SET until=max(until,excluded.until)`).run(provider,until);
}

export function signupAllowed(db,source,email,now=Date.now()) {
  db.prepare('DELETE FROM signup_limits WHERE until<=?').run(now);
  const increment=db.prepare(`INSERT INTO signup_limits VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET requests=requests+1 RETURNING requests`);
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const fromIp=increment.get('ip:'+digest(source),now+hour).requests;
  if (fromIp>30) return false;
  return increment.get('email:'+digest(normalizeEmail(email)),now+hour).requests<=5;
}
