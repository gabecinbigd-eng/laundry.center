import { migrateSendPolicy } from './send-policy.mjs';
import { migrateTracking } from './tracking.mjs';
import { migrateSocialProfile } from './social-profile.mjs';
import { migrateContactResearch } from './contact-research.mjs';
import { migrateMarketing } from './marketing-schema.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const token = () => randomBytes(32).toString('hex');
export function hashPassword(value, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(value,salt,64).toString('hex');
}
export function checkPassword(value, saved) {
  if (!saved || typeof value !== 'string' || value.length > 256) return false;
  return timingSafeEqual(Buffer.from(hashPassword(value,saved.split(':')[0])),Buffer.from(saved));
}
const abbreviations = { street:'st', avenue:'ave', road:'rd', boulevard:'blvd', drive:'dr', highway:'hwy',
  lane:'ln', court:'ct', place:'pl', suite:'unit', ste:'unit', apt:'unit', apartment:'unit',
  north:'n', south:'s', east:'e', west:'w', parkway:'pkwy', circle:'cir', terrace:'ter' };
export function addressKey({street,city,region,postal,country='US'}) {
  const clean = value => String(value??'').normalize('NFKC').toLowerCase().trim();
  const words = clean(street).replaceAll('#',' unit ').replace(/[.,]/g,'').split(/\s+/).map(word=>abbreviations[word]||word).join(' ');
  const state = clean(region).replace(/^us-/,'');
  const zip = clean(postal).slice(0,5);
  if (clean(country)!=='us' || !/^\d+[a-z]?\s/.test(words) || !/^[a-z]{2}$/.test(state) || !/^\d{5}$/.test(zip) || !clean(city)) return null;
  return [words,state,zip].join('|');
}
export function openStore(file = process.env.CMS_DATABASE) {
  if (!file || !isAbsolute(file)) throw new Error('Set CMS_DATABASE to an absolute private file path.');
  process.umask(0o077);
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS projects(slug TEXT PRIMARY KEY, name TEXT NOT NULL, sender TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accounts(email TEXT PRIMARY KEY, password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memberships(project TEXT REFERENCES projects(slug), email TEXT REFERENCES accounts(email), PRIMARY KEY(project,email));
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, email TEXT REFERENCES accounts(email), csrf TEXT NOT NULL, expiry INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS centers(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),name TEXT NOT NULL,
      street TEXT NOT NULL,city TEXT NOT NULL,region TEXT NOT NULL,postal TEXT NOT NULL,country TEXT NOT NULL,
      address_key TEXT NOT NULL,phone TEXT,website TEXT, UNIQUE(project,address_key),UNIQUE(project,id));
    CREATE INDEX IF NOT EXISTS centers_area ON centers(project,region,city);
    CREATE TABLE IF NOT EXISTS sources(project TEXT NOT NULL,center INTEGER NOT NULL,source TEXT NOT NULL,source_id TEXT NOT NULL,
      source_url TEXT NOT NULL,observed TEXT NOT NULL,details TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY(project,source,source_id),FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS services(project TEXT NOT NULL,center INTEGER NOT NULL,service TEXT NOT NULL,
      PRIMARY KEY(project,center,service),FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS owners(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug), name TEXT NOT NULL,
      email TEXT,phone TEXT,source TEXT NOT NULL, verified_at TEXT, opted_in INTEGER NOT NULL DEFAULT 0,
      suppressed INTEGER NOT NULL DEFAULT 0,UNIQUE(project,id));
    CREATE TABLE IF NOT EXISTS center_owners(project TEXT NOT NULL,center INTEGER NOT NULL,owner INTEGER NOT NULL,role TEXT NOT NULL,
      PRIMARY KEY(project,center,owner),FOREIGN KEY(project,center) REFERENCES centers(project,id),
      FOREIGN KEY(project,owner) REFERENCES owners(project,id));
    CREATE TABLE IF NOT EXISTS opportunities(id INTEGER PRIMARY KEY,project TEXT NOT NULL,center INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('pitch','acquisition')),stage TEXT NOT NULL,notes TEXT NOT NULL,
      UNIQUE(project,center,kind),FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS activities(id INTEGER PRIMARY KEY,project TEXT NOT NULL,center INTEGER NOT NULL, owner INTEGER,
      channel TEXT NOT NULL, direction TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(project,center) REFERENCES centers(project,id),FOREIGN KEY(project,owner) REFERENCES owners(project,id));
    CREATE TABLE IF NOT EXISTS claims(id INTEGER PRIMARY KEY,project TEXT NOT NULL,center INTEGER NOT NULL,
      claimant TEXT NOT NULL,email TEXT NOT NULL,owner_name TEXT NOT NULL,evidence TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending', created_at TEXT DEFAULT CURRENT_TIMESTAMP,reviewed_by TEXT, reviewed_at TEXT,
      UNIQUE(project,center,email), FOREIGN KEY(project,center) REFERENCES centers(project,id));
    CREATE TABLE IF NOT EXISTS opt_out(token_hash TEXT PRIMARY KEY,project TEXT NOT NULL,owner INTEGER NOT NULL,
      FOREIGN KEY(project,owner) REFERENCES owners(project,id));
    CREATE TABLE IF NOT EXISTS workflows(id INTEGER PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(slug),name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0, UNIQUE(project,id));
    CREATE TABLE IF NOT EXISTS steps(id INTEGER PRIMARY KEY,project TEXT NOT NULL,workflow INTEGER NOT NULL,
      delay_hours INTEGER NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,
      FOREIGN KEY(project,workflow) REFERENCES workflows(project,id), UNIQUE(project,id));
    CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY,project TEXT NOT NULL,center INTEGER NOT NULL,owner INTEGER NOT NULL,
      step INTEGER NOT NULL,due_at TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'scheduled',message_id TEXT,
      UNIQUE(project,center,owner,step),FOREIGN KEY(project,center) REFERENCES centers(project,id),
      FOREIGN KEY(project,owner) REFERENCES owners(project,id),FOREIGN KEY(project,step) REFERENCES steps(project,id));
  `);
  migrateMarketing(db);
  migrateContactResearch(db);
  migrateSocialProfile(db);
  migrateTracking(db);
  migrateSendPolicy(db);
  return db;
}

export function addCenter(db,project,row) {
  const key = addressKey(row);
  if (!key || !row.name || !row.source_id) return null;
  db.exec('SAVEPOINT center_import');
  try {
    const previous = db.prepare('SELECT center FROM sources WHERE project=? AND source=? AND source_id=?')
      .get(project,row.source,row.source_id);
    let id = previous?.center;
    if (!id) {
      const center = db.prepare(`INSERT INTO centers(project,name,street,city,region,postal,country,address_key,phone,website)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(project,address_key) DO UPDATE SET
        phone=coalesce(centers.phone,excluded.phone),website=coalesce(centers.website,excluded.website)
        RETURNING id`).get(project,row.name,row.street,row.city,row.region.replace(/^US-/i,''),row.postal,row.country||'US',key,row.phone||null,row.website||null);
      id = center.id;
    }
    db.prepare(`INSERT INTO sources(project,center,source,source_id,source_url,observed,details) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(project,source,source_id) DO UPDATE SET observed=excluded.observed,source_url=excluded.source_url,details=excluded.details`)
      .run(project,id,row.source,row.source_id,row.source_url,row.observed,JSON.stringify({name:row.name,address:row.street,region:row.region,postal:row.postal,licenses:row.licenses||[]}));
    for (const service of row.services) db.prepare('INSERT OR IGNORE INTO services VALUES(?,?,?)').run(project,id,service);
    db.exec('RELEASE center_import');
    return id;
  } catch (error) {
    db.exec('ROLLBACK TO center_import; RELEASE center_import');
    throw error;
  }
}
