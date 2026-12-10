import { publicOrigin } from '../public-origin.mjs';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { pool, query, transaction } from '../db.mjs';
import { acquisitionDay, businessDayAfter, classifyReply } from '../provider-acquisition.mjs';
import { campaign, mailbox, subject, targets } from './provider-outreach-data.mjs';

const root = join(homedir(), 'private', 'laundrocat-provider-outreach');
const observed = '2026-12-09';
const today = acquisitionDay();
const python = '/usr/bin/python3';
const script = name => fileURLToPath(new URL(name, import.meta.url));
const digest = data => createHash('sha256').update(data).digest('hex');
let encryptionKey;

async function seal(name, data) {
  if (!encryptionKey) {
    const keyFile = join(root, 'archive.key');
    await writeFile(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    encryptionKey = await readFile(keyFile);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  cipher.setAAD(Buffer.from(name));
  const payload = Buffer.concat([cipher.update(data), cipher.final()]);
  await writeFile(join(root, name), Buffer.concat([iv, cipher.getAuthTag(), payload]), { mode: 0o600 });
}

async function seed() {
  for (const [slug, name, priority, recipient, route, focus] of targets) {
    await transaction(async db => {
      await query(`INSERT IGNORE INTO payment_providers(slug,name,corporate_info,website,focus,priority)
        VALUES(?,?,?,?,?,?)`, [slug, name, 'Partnership route sourced from the provider’s published materials.', new URL(route).origin, focus, priority], db);
      const [{ id }] = await query('SELECT id FROM payment_providers WHERE slug=?', [slug], db);
      await query(`INSERT IGNORE INTO payment_research_sources(provider_id,source_key,title,url,observed_on)
        VALUES(?,'acquisition-contact','Published partnership contact',?,?)`, [id, route, observed], db);
      const [{ source_id }] = await query(`SELECT id AS source_id FROM payment_research_sources
        WHERE provider_id=? AND source_key='acquisition-contact'`,[id],db);
      await query(`UPDATE payment_research_sources SET url=? WHERE id=? AND url<>?`,[route,source_id,route],db);
      await query(`INSERT INTO payment_contacts(provider_id,source_id,role,email,contact_url)
        VALUES(?,?,'Acquisition campaign',?,?) ON DUPLICATE KEY UPDATE email=VALUES(email),contact_url=VALUES(contact_url)`,
      [id,source_id,recipient||null,route],db);
      await query(`INSERT IGNORE INTO payment_acquisition_pipeline(provider_id,campaign,priority,state,route,recipient,verified_on,blocked_reason)
        VALUES(?,?,?,?,?,?,?,?)`, [id, campaign, priority, 'contact_verified', route, recipient || null, observed,
        recipient ? null : 'Official inquiry form requires manual submission.'], db);
      if (recipient) await query(`UPDATE payment_acquisition_pipeline SET recipient=?, route=?,
        blocked_reason=IF(state='contact_verified',NULL,blocked_reason) WHERE provider_id=? AND recipient IS NULL`,
      [recipient,route,id],db);
    });
  }
}

async function importLedger() {
  const raw = await readFile(join(root, 'outreach.jsonl'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const records = new Map();
  for (const line of raw.split('\n').filter(Boolean)) {
    const event = JSON.parse(line);
    records.set(event.message_id, event);
  }
  for (const event of records.values()) {
    const [provider] = await query('SELECT id FROM payment_providers WHERE slug=?', [event.slug]);
    if (!provider || !event.campaign.startsWith(campaign) || event.campaign.includes(':notification')) continue;
    const date = event.at.slice(0, 19).replace('T', ' ');
    const accepted = event.status === 'accepted';
    await transaction(async db => {
      const result = await query(`INSERT IGNORE INTO payment_provider_correspondence
        (provider_id,direction,message_id,contact,subject,transport_status,received_at) VALUES(?,'outbound',?,?,?,?,?)`,
      [provider.id, event.message_id, event.recipient, event.subject, event.status, date], db);
      if (!result.affectedRows) return;
      if (event.campaign !== campaign) return;
      await query(`UPDATE payment_acquisition_pipeline SET state=?,blocked_reason=? WHERE provider_id=?
        AND state IN ('discovered','contact_verified','contacted','awaiting_response')`,
      [accepted ? 'awaiting_response' : 'contacted', accepted ? null : 'Transport outcome requires review.', provider.id], db);
      if (accepted) {
        for (const day of [3, 7, 14]) await query(`INSERT IGNORE INTO payment_provider_followups
          (provider_id,campaign,milestone,due_on) VALUES(?,?,?,?)`,
        [provider.id, campaign, day, businessDayAfter(acquisitionDay(new Date(event.at)), day)], db);
      }
    });
  }
}

async function saveReply(record) {
  const archive = digest(record.message_id) + '.mail';
  await seal(archive, Buffer.from(JSON.stringify({ raw: record.raw, text: record.text })));
  await transaction(async db => {
    const result = await query(`INSERT IGNORE INTO payment_provider_correspondence
      (provider_id,direction,message_id,in_reply_to,contact,subject,transport_status,secure_file,received_at)
      VALUES(?,?,?,?,?,?,?,?,?)`, [record.provider, record.bounced ? 'failure' : 'inbound', record.message_id,
      record.ancestry[0] || null, record.sender, record.subject,
      record.bounced ? 'bounced' : record.automatic ? 'automatic' : 'received', archive,
      new Date(record.date).toISOString().slice(0,19).replace('T',' ')], db);
    if (!result.affectedRows) return;
    const { findings, requirements } = classifyReply(record.text, record.attachments);
    for (const file of record.attachments) {
      const name = file.data ? digest(archive + file.digest) + '.attachment' : null;
      const bytes = file.data && Buffer.from(file.data, 'base64');
      if (bytes) await seal(name, bytes);
      await query(`INSERT IGNORE INTO payment_provider_documents
        (provider_id,correspondence_id,title,kind,sha256,scan_status,secure_file,observed_on) VALUES(?,?,?,?,?,?,?,?)`,
      [record.provider, result.insertId, file.name, classifyReply('', [file]).findings[0]?.kind || 'unclassified',
        file.digest, bytes ? 'quarantined_no_scanner' : 'quarantined_size', name, today], db);
    }
    const decline = findings.some(item => item.kind === 'decline');
    const state = record.bounced ? 'contacted' : record.automatic ? 'awaiting_response' : decline ? 'declined' :
      requirements.length ? 'owner_information_required' : 'responded';
    await query('UPDATE payment_acquisition_pipeline SET state=?,suppress_followup=1,blocked_reason=? WHERE provider_id=?',
      [state, record.bounced ? 'Delivery failure received. Review the original notice.' : null, record.provider], db);
    await query("UPDATE payment_provider_followups SET state='stopped' WHERE provider_id=? AND state='queued'", [record.provider], db);
    const events = record.bounced ? ['delivery_failure'] : record.automatic ? ['automatic_reply'] : ['provider_reply', ...findings.map(item => item.kind)];
    if (!record.bounced && !record.automatic) {
      for (const item of findings) await query(`INSERT IGNORE INTO payment_provider_review_items
        (provider_id,correspondence_id,kind,excerpt,observed_on) VALUES(?,?,?,?,?)`,
      [record.provider, result.insertId, item.kind, item.excerpt, today], db);
      for (const topic of requirements) await query(`INSERT IGNORE INTO payment_provider_requirements
        (provider_id,correspondence_id,topic,reason) VALUES(?,?,?,'Vendor response appears to request this information. Verify and use a secure channel.')`,
      [record.provider, result.insertId, topic], db);
      if (requirements.length) events.push('owner_information_required');
    }
    for (const event of events) await query(`INSERT IGNORE INTO payment_provider_notifications
      (provider_id,correspondence_id,event_type,summary) VALUES(?,?,?,?)`,
    [record.provider, result.insertId, event, 'Review the correspondence and extracted findings in the administrator portal.'], db);
  });
}

async function scan() {
  const messages = await query('SELECT provider_id,message_id,subject,direction FROM payment_provider_correspondence');
  const rows = await query('SELECT provider_id,recipient FROM payment_acquisition_pipeline WHERE recipient IS NOT NULL');
  const contacts = {};
  for (const row of rows) (contacts[row.recipient.toLowerCase()] ??= []).push(row.provider_id);
  const child = spawn(python, [script('./provider-maildir.py')], { stdio: ['pipe', 'pipe', 'ignore'] });
  const completion = new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', resolve);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({
    references: Object.fromEntries(messages.filter(row => row.direction === 'outbound').map(row => [row.message_id,row.provider_id])),
    subjects: [...new Set(messages.filter(row => row.direction === 'outbound').map(row => row.subject.toLowerCase()))],
    processed: messages.map(row => row.message_id),
    contacts, after: Date.parse(observed) / 1000, cap: 50,
  }));
  for await (const line of createInterface({ input: child.stdout })) await saveReply(JSON.parse(line));
  if (await completion !== 0) throw new Error('maildir scan failed');
}

function send(target) {
  const result = spawnSync(python, [script('./send-provider-inquiries.py')], {
    input: JSON.stringify([target]), encoding: 'utf8', timeout: 30000,
  });
  if (result.status !== 0 || !result.stdout.trim()) return null;
  return JSON.parse(result.stdout.trim());
}

async function notify() {
  const notices = await query(`SELECT n.correspondence_id,n.provider_id,p.name,p.slug,GROUP_CONCAT(n.event_type SEPARATOR ', ') AS events
    FROM payment_provider_notifications n JOIN payment_providers p ON p.id=n.provider_id WHERE n.notified_at IS NULL
    GROUP BY n.correspondence_id,n.provider_id,p.name,p.slug ORDER BY n.correspondence_id LIMIT 40`);
  for (const item of notices) {
    const outcome = send({ slug: item.slug, recipient: process.env.PROVIDER_NOTIFY_TO || mailbox,
      campaign: campaign + ':notification:' + item.correspondence_id, source: publicOrigin()+'/catalog/payments/acquisition',
      subject: 'LaundroCat partnership update: ' + item.name,
      body: `Review ${item.name}: ${item.events}.\n\nNext step: verify the correspondence and any terms or requests in the admin portal.\n${publicOrigin()}/catalog/payments/acquisition/${item.provider_id}` });
    if (outcome?.status === 'accepted') await query('UPDATE payment_provider_notifications SET notified_at=UTC_TIMESTAMP() WHERE correspondence_id=?', [item.correspondence_id]);
  }
}

export const followupBodies = {
  3: 'I’m checking that my previous partnership inquiry reached the right team. If there is a better contact for US laundry and vending partnerships, I would appreciate a referral.',
  7: 'Could you share an update on the appropriate US partnership program or the best contact for an initial evaluation?',
  14: 'I’m closing the loop on my partnership inquiry. If a discussion is appropriate in the future, I’d welcome a reply. This is my final follow-up.',
};

async function followup() {
  const rows = await query(`SELECT f.id,f.milestone,f.provider_id,f.due_on,p.slug,p.name,a.recipient,a.route,
    (SELECT c.message_id FROM payment_provider_correspondence c WHERE c.provider_id=f.provider_id AND c.direction='outbound' ORDER BY c.id LIMIT 1) AS original_id
    FROM payment_provider_followups f JOIN payment_acquisition_pipeline a ON a.provider_id=f.provider_id
    JOIN payment_providers p ON p.id=f.provider_id WHERE f.state='queued' AND f.due_on<=? AND a.suppress_followup=0
    AND a.state='awaiting_response' AND a.recipient IS NOT NULL ORDER BY f.due_on DESC LIMIT 100`, [today]);
  const handled = new Set();
  for (const row of rows) {
    if (handled.has(row.provider_id) || row.due_on !== today) {
      await query("UPDATE payment_provider_followups SET state='stopped' WHERE id=? AND state='queued'", [row.id]);
      continue;
    }
    handled.add(row.provider_id);
    const claim = await query("UPDATE payment_provider_followups SET state='sending' WHERE id=? AND state='queued'", [row.id]);
    if (!claim.affectedRows) continue;
    const outcome = send({ slug: row.slug, recipient: row.recipient, source: row.route,
      campaign: campaign + ':followup:' + row.milestone, subject: 'Re: ' + subject, reply_to: row.original_id,
      body: `Hello ${row.name} team,\n\n${followupBodies[row.milestone]}\n\nGabe Chambers\nLaundroCat` });
    await query("UPDATE payment_provider_followups SET state=?,message_id=? WHERE id=?",
      [outcome?.status === 'accepted' ? 'sent' : 'failed', outcome?.message_id || null, row.id]);
    if (outcome?.status !== 'accepted') await query('UPDATE payment_acquisition_pipeline SET suppress_followup=1,blocked_reason=? WHERE provider_id=?',
      ['Follow-up transport outcome requires review.', row.provider_id]);
  }
}

let run;
const lock = await pool.getConnection();
try {
  const [{ acquired }] = await query("SELECT GET_LOCK('laundrocat-provider-acquisition',0) AS acquired", [], lock);
  if (acquired) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await chmod(root, 0o700);
    run = await query("INSERT INTO payment_acquisition_runs(started_at,status) VALUES(UTC_TIMESTAMP(),'running')");
    await seed();
    await importLedger();
    await scan();
    await notify();
    await followup();
    await importLedger();
    await query("UPDATE payment_acquisition_runs SET status='success',completed_at=UTC_TIMESTAMP() WHERE id=?", [run.insertId]);
    console.log('Provider acquisition run completed.');
  }
} catch (error) {
  if (run) await query("UPDATE payment_acquisition_runs SET status='failed',completed_at=UTC_TIMESTAMP(),detail=? WHERE id=?",
    [String(error.code || error.name).slice(0,80), run.insertId]);
  console.error('Provider acquisition failed:', error.code || error.name);
  process.exitCode = 1;
} finally {
  await query("SELECT RELEASE_LOCK('laundrocat-provider-acquisition')", [], lock);
  lock.release();
  await pool.end();
}
