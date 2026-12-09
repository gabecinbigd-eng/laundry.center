import { defaultTopic, subscriptionStatus } from './send-policy.mjs';
export const emailAddress = value => typeof value==='string' && value.length<=254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
export const dbTime = time => new Date(time).toISOString();
export const transact = (db,fn) => {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=fn();
    db.exec('COMMIT');
    return result;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
};

export function readCsv(text) {
  const rows=[];
  let row=[], cell='', quoted=false, ended=false;
  for (let i=0;i<text.length;i++) {
    const ch=text[i];
    if (quoted) {
      if (ch!=='"') cell+=ch;
      else if (text[i+1]==='"') { cell+='"'; i++; }
      else { quoted=false; ended=true; }
      continue;
    }
    if (ch==='"'&&!cell&&!ended) { quoted=true; continue; }
    if (ch===','||ch==='\n'||ch==='\r') {
      row.push(cell.trim());
      cell=''; ended=false;
      if (ch===',') continue;
      if (ch==='\r'&&text[i+1]==='\n') i++;
      if (row.some(Boolean)) rows.push(row);
      row=[];
      continue;
    }
    if (ended||ch==='"') throw Error('Malformed CSV quoting.');
    cell+=ch;
  }
  if (quoted) throw Error('Unclosed CSV quote.');
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length<2||rows.length>501) throw Error('Provide a header and 1–500 contact rows.');
  return rows;
}

export function contactPreview(db,project,csv,mapping) {
  const [header,...rows]=readCsv(csv.replace(/^\uFEFF/,''));
  const fields=['name','email','phone'];
  const indexes=fields.map(field=>mapping[field]?header.indexOf(mapping[field]):-1);
  if (indexes[0]<0||indexes[1]<0||(mapping.phone&&indexes[2]<0)||new Set(header).size!==header.length)
    throw Error('Map name and email to distinct, unique CSV headers. Phone is optional.');
  if (new Set(indexes.filter(i=>i>=0)).size!==indexes.filter(i=>i>=0).length) throw Error('Map each field to a distinct column.');
  const seen=new Set();
  return rows.map((row,index)=>{
    const [name,email,phone]=indexes.map(i=>row[i]||'');
    const canonical=email.toLowerCase();
    const existing=db.prepare('SELECT id FROM owners WHERE project=? AND lower(email)=? ORDER BY id LIMIT 1').get(project,canonical);
    const error=row.length!==header.length?'Unexpected column count':!name||name.length>240?'Valid name required':
      !emailAddress(canonical)?'Valid email required':phone.length>80?'Phone is too long':seen.has(canonical)?'Repeated in file':'';
    if (!error) seen.add(canonical);
    return {line:index+2,name,email:canonical,phone,error,existing:existing?.id||null};
  });
}

export function upsertContact(db,project,{name,email,phone='',source},resolution='keep') {
  const existing=db.prepare('SELECT id FROM owners WHERE project=? AND lower(email)=? ORDER BY id LIMIT 1').get(project,email);
  if (existing) {
    if (resolution==='update') db.prepare('UPDATE owners SET name=?,phone=coalesce(?,phone) WHERE project=? AND id=?')
      .run(name,phone||null,project,existing.id);
    return existing.id;
  }
  return db.prepare('INSERT INTO owners(project,name,email,phone,source) VALUES(?,?,?,?,?)')
    .run(project,name,email,phone||null,source).lastInsertRowid;
}

export function audience(db,project,rules,topic=defaultTopic) {
  const clauses=['o.project=?'];
  const values=[project];
  const linked=(condition,value,join='')=>{
    clauses.push(`EXISTS(SELECT 1 FROM center_owners co JOIN centers c ON c.project=co.project AND c.id=co.center ${join}
      WHERE co.project=o.project AND co.owner=o.id AND ${condition})`);
    values.push(value);
  };
  if (rules.region) linked('upper(c.region)=upper(?)',rules.region);
  if (rules.service) linked('s.service=?',rules.service,'JOIN services s ON s.project=c.project AND s.center=c.id');
  if (rules.stage) linked('d.stage=?',rules.stage,'JOIN opportunities d ON d.project=c.project AND d.center=c.id');
  if (rules.before) {
    clauses.push(`coalesce((SELECT max(a.created_at) FROM activities a WHERE a.project=o.project AND a.owner=o.id),'')<?`);
    values.push(rules.before);
  }
  for (const kind of ['tag','list']) {
    if (!rules[kind]) continue;
    clauses.push('EXISTS(SELECT 1 FROM contact_properties p WHERE p.project=o.project AND p.owner=o.id AND p.kind=? AND p.name=?)');
    values.push(kind,rules[kind]);
  }
  const matches=db.prepare(`SELECT o.* FROM owners o WHERE ${clauses.join(' AND ')} ORDER BY o.id`).all(...values);
  return rules.consent?matches.filter(row=>(subscriptionStatus(db,project,row.email,topic)==='subscribed')===(rules.consent==='yes')):matches;
}
