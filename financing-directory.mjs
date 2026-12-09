import { dateOnly } from './fleet.mjs';
import { query } from './db.mjs';

export const financingOptions = {
  partner_type:{manufacturer:'Manufacturer financing',reseller:'Reseller financing desk',lender:'Lender or lessor',marketplace:'Marketplace or platform'},
  intake:{unknown:'To confirm',distributor:'Distributor introduction',hosted:'Provider-hosted application',
    referral:'Tracked referral link',portal:'Partner portal',api:'Partner API'},
  api_status:{unverified:'API unverified',advertised:'Partner API advertised',documented:'Public API docs',sandbox:'Sandbox access confirmed',
    production:'Production access confirmed'},
  relationship:{research:'Research',contacted:'Contacted',onboarding:'Onboarding',approved:'Approved partner',inactive:'Inactive'},
  compensation:{unknown:'To confirm',referral:'Referral fee',revenue_share:'Revenue share',broker:'Broker commission',none:'None'},
  compensation_status:{unconfirmed:'Unconfirmed',published:'Provider-published program',discussing:'In discussion',agreed:'Agreed with LaundroCat'},
};

export const financingFields = [
  {key:'name',label:'Company or program name',max:160,required:true},
  {key:'products',label:'Equipment and project types',max:450},
  {key:'program_url',label:'Official program or evidence link',max:700,url:true},
  {key:'application_url',label:'Hosted application or referral URL',max:700,url:true},
  {key:'partner_url',label:'Partner onboarding URL',max:700,url:true},
  {key:'api_docs_url',label:'API documentation URL',max:700,url:true},
  {key:'research_notes',label:'Research and open questions',max:1400},
  {key:'relationship_notes',label:'Partner and compensation notes',max:1400},
];

export const emptyFinancingPartner = {
  partner_type:'lender', intake:'unknown', api_status:'unverified', relationship:'research',
  compensation:'unknown', compensation_status:'unconfirmed',
};

export function financeLink(value) {
  if (typeof value!=='string' || !/^https:\/\//i.test(value) || value.length>700) return null;
  const parsed = URL.parse(value);
  if (!parsed || parsed.protocol!=='https:' || parsed.username || parsed.password || parsed.href.length>700) return null;
  return parsed.href;
}

export function readFinancingPartner(input={}) {
  const record = {};
  const errors = [];
  for (const {key,label,max,required,url} of financingFields) {
    const value = typeof input[key]==='string' ? input[key].trim() : '';
    const normalized = url && value ? financeLink(value) : value;
    if ((input[key]!=null && typeof input[key]!=='string') || value.length>max || (required && !value) ||
      (url && value && !normalized)) errors.push(url?label+' must use HTTPS.':'Check '+label.toLowerCase()+'.');
    record[key] = url ? normalized || null : value;
  }
  for (const [key,values] of Object.entries(financingOptions)) {
    const value = input[key];
    if (typeof value!=='string' || !Object.hasOwn(values,value)) errors.push('Choose a valid '+key.replaceAll('_',' ')+'.');
    record[key] = value;
  }
  record.verified_on = input.verified_on ? dateOnly(input.verified_on) : null;
  if (input.verified_on && !record.verified_on) errors.push('Enter a valid source verification date.');
  if (record.verified_on && !record.program_url) errors.push('Add an official source for the verification date.');
  if (record.api_status==='documented' && !record.api_docs_url) errors.push('Add the public API documentation URL.');
  return {record,errors};
}

const columns = [...financingFields.map(field=>field.key),...Object.keys(financingOptions),'verified_on'];

export async function saveFinancingPartner(id,record,db) {
  const values = columns.map(key=>record[key]);
  if (id) {
    const result = await query('UPDATE financing_partners SET '+columns.map(key=>key+'=?').join(',')+' WHERE id=?',
      [...values,id],db);
    return result.affectedRows ? id : null;
  }
  const result = await query(`INSERT INTO financing_partners(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`,values,db);
  return result.insertId;
}

export async function seedFinancingPartners(entries,db) {
  let added = 0;
  for (const {seed_key,...entry} of entries) {
    const {record,errors} = readFinancingPartner({...emptyFinancingPartner,...entry});
    if (errors.length) throw new Error('Invalid financing seed '+seed_key+': '+errors.join(' '));
    const result = await query(`INSERT IGNORE INTO financing_partners(seed_key,${columns.join(',')})
      VALUES (${Array(columns.length+1).fill('?').join(',')})`,[seed_key,...columns.map(key=>record[key])],db);
    added += result.affectedRows;
  }
  return added;
}
