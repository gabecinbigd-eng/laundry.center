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
  if (!event||!['delivered','bounced','clicked'].includes(event.kind)||typeof event.id!=='string'||!event.id||
    event.id.length>240||typeof event.messageId!=='string'||event.messageId.length>254) return false;
  const message=db.prepare("SELECT project,id FROM marketing_mail WHERE message_id=? AND state IN ('accepted','sending')").get(event.messageId);
  if (!message) return false;
  transact(db,()=>recordMailEvent(db,message.project,message.id,event.kind,'provider adapter',event.id));
  return true;
}
