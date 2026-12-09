import { randomBytes, createHash } from 'node:crypto';
import { isIP } from 'node:net';

const secret = () => randomBytes(24).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const links = /https?:\/\/[^\s<>"']+/gi;
const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');

export function migrateTracking(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS campaign_tracking(project TEXT,campaign INTEGER,enabled INTEGER NOT NULL,share_body TEXT NOT NULL,
      PRIMARY KEY(project,campaign),FOREIGN KEY(project,campaign) REFERENCES campaigns(project,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS tracking_preferences(project TEXT,owner INTEGER,PRIMARY KEY(project,owner),
      FOREIGN KEY(project,owner) REFERENCES owners(project,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS tracking_tokens(hash TEXT PRIMARY KEY,project TEXT NOT NULL,mail INTEGER NOT NULL,
      kind TEXT NOT NULL, payload TEXT NOT NULL, FOREIGN KEY(project,mail) REFERENCES marketing_mail(project,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS tracking_events(id INTEGER PRIMARY KEY,project TEXT NOT NULL,campaign INTEGER NOT NULL,
      mail INTEGER NOT NULL,kind TEXT NOT NULL,at TEXT NOT NULL,client TEXT NOT NULL,location TEXT,
      FOREIGN KEY(project,mail) REFERENCES marketing_mail(project,id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS tracking_campaign_events ON tracking_events(project,campaign,mail,at);
    CREATE INDEX IF NOT EXISTS tracking_retention ON tracking_events(at);
    CREATE INDEX IF NOT EXISTS tracking_delivery_limit ON tracking_events(mail,kind,at);
    INSERT OR IGNORE INTO cms_migrations(version) VALUES(4);
  `);
}

export function allowedDestination(value) {
  try {
    const url = new URL(value);
    const decoded = decodeURIComponent(url.pathname + '?' + url.search.slice(1) + url.hash);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      url.hostname.includes('.') && !isIP(url.hostname) &&
      !/\.(local|localhost|internal|test|example|invalid)\.?$/i.test(url.hostname) &&
      !/unsubscribe|opt[-_]?out|preferences?|auth|sign[-_]?in|login|logout|reset|password|invite|checkout|payment|account|portal|claim|verify|session|\/t\/|redirect|[?&#](?:next|url|return[^=]*|token|code|key|sig(?:nature)?|email)=|@/i.test(decoded);
  } catch { return false; }
}

export function saveTracking(db, project, id, enabled, copy) {
  if (!db.prepare('SELECT 1 FROM campaigns WHERE project=? AND id=?').get(project,id)) throw Error('Campaign unavailable.');
  const body = copy.trim();
  if (body && (/\{\{|\}\}|@|https?:|www\./i.test(body) || body.length > 8000))
    throw Error('Use public text with no personalization, email addresses or links.');
  db.prepare(`INSERT INTO campaign_tracking VALUES(?,?,?,?) ON CONFLICT(project,campaign)
    DO UPDATE SET enabled=excluded.enabled,share_body=excluded.share_body`).run(project,id,Number(enabled),body);
}

export function prepareTracking(db, mail, origin) {
  if (!mail.campaign || !['live','test'].includes(mail.mode)) return null;
  const settings = db.prepare(`SELECT ct.* FROM campaign_tracking ct JOIN owners o ON o.project=ct.project AND o.id=?
    WHERE ct.project=? AND ct.campaign=? AND ct.enabled=1 AND o.suppressed=0 AND
    NOT EXISTS(SELECT 1 FROM tracking_preferences p WHERE p.project=o.project AND p.owner=o.id)`).get(mail.owner,mail.project,mail.campaign);
  if (!settings || new URL(origin).protocol !== 'https:') return null;
  const records = [];
  const make = (kind,payload='') => {
    const token = secret();
    records.push([hash(token),mail.project,mail.id,kind,payload]);
    return new URL('/t/'+kind+'/'+token,origin).href;
  };
  const wrapped = new Map();
  const body = mail.body.replace(links, match => {
    const value = match.replace(/[.,!;:]+$/, '');
    if (!allowedDestination(value) || (!wrapped.has(value) && wrapped.size >= 100)) return match;
    if (!wrapped.has(value)) wrapped.set(value,make('c',value));
    return wrapped.get(value)+match.slice(value.length);
  });
  const result = {body,image:make('o'),share:settings.share_body?make('s',settings.share_body):null,preferences:make('p')};
  db.exec('SAVEPOINT prepare_tracking');
  try {
    const insert = db.prepare('INSERT INTO tracking_tokens VALUES(?,?,?,?,?)');
    for (const record of records) insert.run(...record);
    db.exec('RELEASE prepare_tracking');
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO prepare_tracking; RELEASE prepare_tracking');
    throw error;
  }
}

export function classify(headers) {
  const agent = headers['user-agent'] || '';
  if (/googleimageproxy|yahoo.*(?:mail|image).*proxy|applemailproxy|imageproxy/i.test(agent)) return 'likely proxy';
  if (/prefetch|preview/i.test([headers.purpose,headers['sec-purpose'],headers['x-purpose']].join(' '))) return 'likely prefetch';
  if (/proofpoint|barracuda|mimecast|safelinks|urlscan|crawler|bot\b|headless|linkchecker/i.test(agent)) return 'likely scanner';
  return agent ? 'unclassified client' : 'unknown client';
}

export function requestLocation(req, trusted) {
  if (!trusted.has(req.socket.remoteAddress)) return null;
  // The configured proxy must overwrite these headers with IP-derived values.
  const country = req.headers['x-cms-geo-country'];
  const region = req.headers['x-cms-geo-region'];
  return /^[A-Z]{2}$/.test(country || '') ? country + (/^[A-Z0-9]{1,3}$/.test(region || '') ? '-'+region : '') : null;
}

export function pruneTracking(db, days=Number(process.env.CMS_TRACKING_RETENTION_DAYS || 90)) {
  if (!Number.isInteger(days) || days < 1 || days > 365) days = 90;
  db.prepare('DELETE FROM tracking_events WHERE at < ?').run(new Date(Date.now()-days*86400000).toISOString());
}

export function trackingHandler(db, origin) {
  const trusted = new Set((process.env.CMS_TRACKING_TRUSTED_PROXIES || '').split(',').map(value=>value.trim()).filter(isIP));
  const lookup = db.prepare(`SELECT t.*,m.campaign,m.owner FROM tracking_tokens t
    JOIN marketing_mail m ON m.project=t.project AND m.id=t.mail WHERE t.hash=? AND t.kind=?`);
  const insert = db.prepare(`INSERT INTO tracking_events(project,campaign,mail,kind,at,client,location)
    SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(
      SELECT 1 FROM tracking_preferences p WHERE p.project=? AND p.owner=?
    ) AND NOT EXISTS(SELECT 1 FROM owners WHERE project=? AND id=? AND suppressed=1)
    AND NOT EXISTS(SELECT 1 FROM campaign_tracking WHERE project=? AND campaign=? AND enabled=0)
    AND (SELECT count(*) FROM tracking_events WHERE mail=? AND kind=? AND at>=?)<60`);
  let minute=0, budget=0;
  return (req,res,path) => {
    const match = /^\/t\/([ocsp])\/([a-f0-9]{48})$/.exec(path);
    const kind = match?.[1];
    const isImage = path.startsWith('/t/o/');
    res.setHeader('Referrer-Policy','no-referrer');
    if (!['GET','HEAD'].includes(req.method) && !(kind==='p' && req.method==='POST')) {
      res.statusCode=405;
      return res.end();
    }
    if (isImage) {
      res.setHeader('Content-Type','image/gif');
      res.setHeader('Content-Length',pixel.length);
      res.end(req.method==='HEAD'?undefined:pixel);
    }
    const record = row => {
      const now = Date.now();
      const window = Math.floor(now/60000);
      if (window !== minute) { minute=window; budget=0; }
      if (budget++ >= 1200) return;
      const {project,campaign,mail,owner} = row;
      insert.run(project,campaign,mail,kind,new Date(now).toISOString(),classify(req.headers),requestLocation(req,trusted),
        project,owner,project,owner,project,campaign,mail,kind,new Date(window*60000).toISOString());
    };
    if (isImage) {
      if (match && req.method==='GET') setImmediate(() => {
        try { const row=lookup.get(hash(match[2]),kind); if (row) record(row); } catch { /* best effort */ }
      });
      return;
    }
    let row;
    try { if (match) row=lookup.get(hash(match[2]),kind); } catch { /* generic response */ }
    if (!row || (kind==='c' && !allowedDestination(row.payload))) {
      res.statusCode=404;
      return res.end('Page not found');
    }
    if (kind==='c') {
      res.writeHead(302,{Location:row.payload});
      res.end();
    } else {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      let body = '<h1>Shared email</h1><pre style="white-space:pre-wrap">'+escapeHtml(row.payload)+'</pre>';
      if (kind==='p') {
        res.setHeader('Referrer-Policy','same-origin');
        if (req.method==='POST') {
          if (req.headers.origin!==origin) { res.statusCode=403; return res.end('Invalid form origin'); }
          db.prepare('INSERT OR IGNORE INTO tracking_preferences VALUES(?,?)').run(row.project,row.owner);
          body='<p>Email activity tracking has been disabled for this contact.</p>';
        } else body='<h1>Email tracking preferences</h1><form method="post"><button>Disable email activity tracking</button></form>';
      }
      res.end(req.method==='HEAD'?undefined:'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main>'+body+'</main></html>');
    }
    if (req.method==='GET' && ['c','s'].includes(kind)) setImmediate(() => {
      try { record(row); } catch { /* best effort */ }
    });
  };
}
