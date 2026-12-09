import { providerBackoff, suppressAddress } from './send-policy.mjs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { transact } from './audiences.mjs';
import { recordMailEvent } from './marketing.mjs';

// Adapter contract. The provider must authenticate its own delivery event before signing the normalized payload.
export function receiveProviderEvent(db,raw,signature,secret,now=Date.now()) {
  if (!secret||Buffer.byteLength(secret)<32||!/^\d{13}\.[a-f0-9]{64}$/.test(signature||'')) return false;
  const [time,mac]=signature.split('.');
  if (Math.abs(now-Number(time))>300000) return false;
  const expected=createHmac('sha256',secret).update(time+'.').update(raw).digest();
  if (!timingSafeEqual(expected,Buffer.from(mac,'hex'))) return false;
  let event;
  try { event=JSON.parse(raw.toString()); } catch { return false; }
  if (!event||!['delivered','bounced','complaint','temporary_failure','throttled','clicked'].includes(event.kind)||typeof event.id!=='string'||!event.id||
    event.id.length>240||typeof event.messageId!=='string'||event.messageId.length>254) return false;
  const message=db.prepare("SELECT project,id FROM marketing_mail WHERE message_id=? AND state IN ('accepted','sending','needs_review')").get(event.messageId);
  const legacy=!message&&db.prepare(`SELECT q.id,q.project,q.center,q.owner,o.email FROM queue q
    JOIN owners o ON o.project=q.project AND o.id=q.owner WHERE q.message_id=? AND q.state IN ('accepted','sending','needs_review')`).get(event.messageId);
  if (!message&&!legacy) return false;
  if (event.kind==='throttled' && (!Number.isSafeInteger(event.retryAfterSeconds)||event.retryAfterSeconds<1||event.retryAfterSeconds>86400)) return false;
  transact(db,()=>{
    const inserted=message?recordMailEvent(db,message.project,message.id,event.kind,'provider adapter',event.id):
      db.prepare('INSERT OR IGNORE INTO legacy_provider_events VALUES(?,?,?,?)').run(legacy.id,event.id,event.kind,now).changes;
    if (inserted&&legacy&&['bounced','complaint'].includes(event.kind)) {
      const original=db.prepare('SELECT email FROM send_reservations WHERE delivery=?').get('legacy:'+legacy.id)?.email||legacy.email;
      if (original) suppressAddress(db,legacy.project,original,event.kind==='bounced'?'hard bounce':'spam complaint',now);
    }
    if (inserted&&event.kind==='throttled') {
      const reservation=db.prepare("SELECT provider FROM send_reservations WHERE delivery=?").get(message?'marketing:'+message.id:'legacy:'+legacy.id);
      if (reservation) providerBackoff(db,reservation.provider,now+event.retryAfterSeconds*1000);
    }
  });
  return true;
}
