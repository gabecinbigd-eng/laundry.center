export const scoreCategories = [
  ['cleanliness','Cleanliness',20],
  ['lighting','Lighting',10],
  ['signage','Signage',10],
  ['safety','Safety',20],
  ['uptime','Machine uptime',20],
  ['coverage','Attendant coverage',10],
  ['amenities','Amenities',10],
];
export const shifts = ['opening','closing'];
export const roundScore = value => Math.round(value*100)/100;
export const photoLimit = 2*1024*1024;
export const photoCount = 3;

const integer = (value,max) => typeof value==='string' && /^\d{1,5}$/.test(value) &&
  Number(value)<=max ? Number(value) : null;
const note = value => typeof value==='string' && value.length<=1200 ? value.trim() : null;

export const asJson = value => typeof value==='string' ? JSON.parse(value) : value;
const available = ratings => scoreCategories.filter(([key])=>Number.isFinite(ratings[key]));
export function score(ratings) {
  const categories = available(ratings);
  const totalWeight = categories.reduce((total,[,,weight])=>total+weight,0);
  return categories.length ? roundScore(categories.reduce((total,[key,,weight])=>total+ratings[key]*weight,0)/totalWeight) : null;
}

export function readAssessment(body) {
  const online = integer(body.machines_online,65535);
  const total = integer(body.machines_total,65535);
  const notes = note(body.notes);
  if (online===null || total===null || online>total || notes===null) return null;
  const ratings = Object.fromEntries(scoreCategories.filter(([key])=>key!=='uptime')
    .map(([key])=>[key,integer(body[key],100)]));
  if (Object.values(ratings).includes(null)) return null;
  ratings.uptime = total ? roundScore(online/total*100) : null;
  return {ratings,score:score(ratings),online,total,notes};
}

export function readImprovement(body) {
  const title = typeof body.title==='string' ? body.title.trim() : '';
  const gain = integer(body.rating_gain,100);
  const cost = body.estimated_cost;
  if (!title || title.length>180 || !scoreCategories.some(([key])=>key===body.category) ||
    !gain || typeof cost!=='string' || !/^\d{1,9}(?:\.\d{1,2})?$/.test(cost)) return null;
  return {title,category:body.category,gain,cost};
}

export function rankImprovements(rows,ratings) {
  const baseline = ratings && score(ratings);
  return rows.map(row=>{
    const rating = ratings?.[row.category];
    const improved = Number.isFinite(rating) ?
      score({...ratings,[row.category]:Math.min(100,rating+Number(row.rating_gain))}) : null;
    return {...row,impact:improved===null ? null : roundScore(improved-baseline)};
  }).sort((a,b)=>(b.impact??-1)-(a.impact??-1) || Number(a.estimated_cost)-Number(b.estimated_cost) || a.id-b.id);
}

export function checklistItems(value) {
  if (typeof value!=='string' || value.length>5000) return null;
  const items = value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean);
  return items.length && items.length<=25 && items.every(item=>item.length<=180) ? items : null;
}

export function readCompletion(fields,items) {
  const checked = fields.getAll('done');
  const notes = note(fields.get('notes'));
  const selected = new Set(checked);
  return notes!==null && checked.length===items.length &&
    items.every((_,index)=>selected.has(String(index))) ? {notes} : null;
}

export function photoMime(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length<16 || bytes.length>photoLimit) return null;
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255])) && bytes.readUInt16BE(bytes.length-2)===0xffd9) return 'image/jpeg';
  if (bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
      bytes.subarray(12,16).toString('ascii')==='IHDR' &&
      bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex'))) return 'image/png';
  if (bytes.subarray(0,4).toString('ascii')==='RIFF' && bytes.readUInt32LE(4)===bytes.length-8 &&
      bytes.subarray(8,12).toString('ascii')==='WEBP' &&
      ['VP8 ','VP8L','VP8X'].includes(bytes.subarray(12,16).toString('ascii'))) return 'image/webp';
  return null;
}
