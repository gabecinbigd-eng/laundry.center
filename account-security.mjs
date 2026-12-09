import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { digest, random, safeEqual } from './auth.mjs';
import { query } from './db.mjs';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(bytes) {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map(chunk => alphabet[parseInt(chunk.padEnd(5, '0'), 2)]).join('');
}
export const newTotpSecret = () => base32(randomBytes(20));

export function totp(secret, counter) {
  const bits = [...secret].map(char => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(message).digest();
  return String((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
export function totpMatch(secret, code, last, time = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const now = Math.floor(time / 30000);
  return [now, now - 1, now + 1].find(slot => slot >= 0 && slot > Number(last ?? -1) && safeEqual(code, totp(secret, slot))) ?? null;
}
function encryptionKey() {
  const value = process.env.ACCOUNT_TOTP_KEY;
  if (!/^[a-f0-9]{64}$/i.test(value || '')) throw new Error('TOTP encryption key unavailable');
  return Buffer.from(value,'hex');
}
export const totpConfigured = () => /^[a-f0-9]{64}$/i.test(process.env.ACCOUNT_TOTP_KEY || '');
export function seal(secret, userId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),ciphertext]).toString('base64url');
}
export function unseal(value, userId) {
  const bytes = Buffer.from(value,'base64url');
  const cipher = createDecipheriv('aes-256-gcm', encryptionKey(), bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(String(userId)));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8');
}

export async function issueAccountToken(user, purpose, seconds, context = null, db) {
  const code = random();
  await query('INSERT INTO account_tokens VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND),?)',
    [digest(code),user,purpose,seconds,context],db);
  return code;
}
export const validCode = code => typeof code === 'string' && /^[a-f0-9]{64}$/.test(code);
export async function accountToken(code, purpose, db) {
  if (!validCode(code)) return null;
  const [row] = await query('SELECT * FROM account_tokens WHERE token_hash=? AND purpose=? AND expires_at>UTC_TIMESTAMP()'+(db?' FOR UPDATE':''),
    [digest(code),purpose],db);
  return row;
}
export const validPassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 512;
export const validEmail = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
export const mailConfigured = () => Boolean(process.env.ACCOUNT_MAIL_FROM && process.env.RESEND_API_KEY);
export async function sendAccountMail(to, subject, message, idempotencyKey) {
  if (!mailConfigured()) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method:'POST', signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json',...(idempotencyKey?{'Idempotency-Key':idempotencyKey}:{})},
      body:JSON.stringify({from:process.env.ACCOUNT_MAIL_FROM,to:Array.isArray(to)?to:[to],subject,text:message}),
    });
    return response.ok;
  } catch {
    return false;
  }
}
