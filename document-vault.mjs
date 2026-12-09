import { scopedSql } from './location-access.mjs';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { query } from './db.mjs';
import { dateOnly } from './fleet.mjs';
import { photoMime } from './store-scorecard.mjs';

export const documentTypes={lease:'Lease',permit:'Permit',inspection:'Inspection',warranty:'Warranty',insurance:'Insurance'};
export const maxDocumentBytes=5*1024*1024;
export const vaultError=message=>Object.assign(new Error(message),{code:'VAULT_INPUT'});
export const vaultConfigured=()=>/^[a-f0-9]{64}$/i.test(process.env.DOCUMENT_VAULT_KEY||'');
const key=()=>{
  if (!vaultConfigured()) throw vaultError('The document vault encryption key is unavailable.');
  return Buffer.from(process.env.DOCUMENT_VAULT_KEY,'hex');
};
const context=(location,filename)=>Buffer.from(location+'\n'+filename);

export function documentFormat(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>maxDocumentBytes) return null;
  if (/^%PDF-\d\.\d/.test(bytes.subarray(0,8).toString('ascii')) &&
      /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))) return ['application/pdf','pdf'];
  const type=photoMime(bytes);
  return { 'image/jpeg':['image/jpeg','jpg'],'image/png':['image/png','png'],'image/webp':['image/webp','webp'] }[type] || null;
}

export function documentFilename(file,ext) {
  const basename=String(file||'').split(/[\\/]/).at(-1).replace(/\.[^.]*$/,'')
    .replace(/[^a-zA-Z0-9 _.-]/g,'_').replace(/^[ .]+|[ .]+$/g,'').slice(0,155);
  return (basename||'document')+'.'+ext;
}

export function encryptDocument(bytes,location,filename) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(context(location,filename));
  const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return {encrypted,iv,tag:cipher.getAuthTag()};
}
export function decryptDocument(row) {
  const cipher=createDecipheriv('aes-256-gcm',key(),row.iv);
  cipher.setAAD(context(row.location_id,row.filename));
  cipher.setAuthTag(row.tag);
  return Buffer.concat([cipher.update(row.encrypted_file),cipher.final()]);
}

export function documentRenewal(body) {
  const date=body.renewal_on===''?null:dateOnly(body.renewal_on);
  const days=typeof body.reminder_days==='string' && /^\d{1,3}$/.test(body.reminder_days)?Number(body.reminder_days):null;
  if ((body.renewal_on!=='' && !date) || days===null || days>365) throw vaultError('Enter a valid renewal date or leave it blank, and choose 0 to 365 days of notice.');
  return {date,days};
}

export function readDocument(body) {
  const title=typeof body.title==='string'?body.title.trim():'';
  const category=body.category;
  if (!title || title.length>180 || typeof category!=='string' || !Object.hasOwn(documentTypes,category)) {
    throw vaultError('Enter a document title and category.');
  }
  return {title,category,...documentRenewal(body)};
}

export function renewalState(date,days,today=new Date().toISOString().slice(0,10)) {
  if (!date) return '';
  const remaining=(Date.parse(date+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000;
  return remaining<0?'Overdue':remaining===0?'Due today':remaining<=days?'Renewal due in '+remaining+(remaining===1?' day':' days'):'Scheduled';
}

export async function renewalCount(org,db,user) {
  const scope=user?scopedSql(user,'l.id'):{sql:'',values:[]};
  const [row]=await query(`SELECT COUNT(*) AS due FROM location_documents d JOIN locations l ON l.id=d.location_id
    WHERE l.org_id=? AND d.archived_at IS NULL AND d.renewal_on<=DATE_ADD(UTC_DATE(),INTERVAL d.reminder_days DAY)${scope.sql}`,[org,...scope.values],db);
  return Number(row?.due||0);
}
