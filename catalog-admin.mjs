import { query, transaction } from './db.mjs';
import { escape } from './views.mjs';
import { csrf, hidden } from './user-admin.mjs';
import { canViewParts } from './permissions.mjs';

const field = (label, max, type = 'text') => ({label,max,type});
const brand = field('Brand',0,'brands');
const series = field('Series',0,'series');
export const definitions = {
  brands: {name:field('Brand name',120),description:field('Description (optional)',4000,'textarea'),website:field('Website (optional)',700,'url'),manufacturer:field('Manufacturer (optional)',160,'optional'),logo_url:field('Logo URL (optional)',700,'url')},
  series: {brand_id:brand,category_id:field('Equipment category',0,'categories'),name:field('Series name',120),
    description:field('Description (optional)',4000,'textarea'),website:field('Website (optional)',700,'url'),picture_url:field('Picture URL (optional)',700,'url')},
  models: {series_id:series,slug:field('Page slug',140),model_number:field('Model number',120),name:field('Model name',160),
    summary:field('Description',5000,'textarea'),attributes:field('Specifications (JSON object with text values)',8000,'json'),published:field('Published',0,'boolean')},
  parts: {brand_id:brand,part_number:field('Part number',120),name:field('Part name',160),description:field('Description',5000,'textarea'),
    part_type:field('Part type',80),published:field('Published',0,'boolean'),is_kit:field('Kit',0,'boolean')},
};
const labels = {brands:'Brands',series:'Series',models:'Models',parts:'Parts and kits'};
const adminOnly = (req,res,next) => req.user?.is_admin ? next() : res.sendStatus(403);
const id = value => /^[1-9]\d{0,9}$/.test(String(value ?? '')) ? Number(value) : null;
const checkbox = (name, value) => `<input type="checkbox" name="${name}" value="1" ${value ? 'checked' : ''}>`;
const esc = escape;
const urlInput = (name, label, value='', required=false) => `<label>${label}<input type="url" name="${name}" maxlength="700" value="${esc(value)}" ${required?'required':''}></label>`;
const sourceInput = (value='',required=false) => urlInput('source', 'HTTPS source URL',value,required);
const safeUrl = value => {
  const url = typeof value === 'string' && value.length <= 700 ? URL.parse(value.trim()) : null;
  return url?.protocol === 'https:' && !url.username && !url.password && url.href.length <= 700 ? url.href : null;
};
const href = (url,label) => safeUrl(url) ? `<a href="${esc(safeUrl(url))}" rel="noopener noreferrer">${esc(label)}</a>` : '';
const partLink = (partId,label) => `<a href="/catalog/parts/${partId}">${esc(label)}</a>`;
const cms = () => {
  const base = safeUrl(process.env.CMS_URL || 'https://cms.4dfw.biz');
  return base ? ' · '+href(new URL('/p/laundrocat/centers',base).href,'Laundry Center CRM') : '';
};
const menu = () => `<p><a href="/catalog">Catalog</a> · <a href="/catalog/repair-kits">Repair Kit Builder</a> · <a href="/catalog/vendors">Kit vendors</a> · <a href="/catalog/group-purchases">Group purchasing</a> · <a href="/catalog/financing">Financing partners</a> · <a href="/catalog/equipment-financing">Financing pipeline</a> · <a href="/catalog/mcp-access">MCP access</a> · ${Object.entries(labels).map(([key,label]) =>
  `<a href="/catalog/admin/${key}">${label}</a>`).join(' · ')}${cms()}</p>`;
const helpers = {
  brands: 'SELECT id,name FROM brands ORDER BY name',
  series: 'SELECT s.id,CONCAT(b.name,\' · \',s.name,\' · \',c.name) AS name FROM series s JOIN brands b ON b.id=s.brand_id JOIN categories c ON c.id=s.category_id ORDER BY name',
  categories: 'SELECT id,name FROM categories ORDER BY name',
};
const read = (body,key,max) => typeof body[key] === 'string' && body[key].trim().length <= max ? body[key].trim() : '';
const reject = (message) => Object.assign(new Error(message),{validation:true});
async function sourceId(value, db, required = true) {
  if (!value && !required) return null;
  const url = safeUrl(value);
  if (!url) throw reject('Enter a valid HTTPS reference URL.');
  const result = await query(`INSERT INTO sources(url,title,verified_on) VALUES (?,'Catalog reference',UTC_DATE())
    ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,[url],db);
  return result.insertId;
}
function select(name, options, selected) {
  return `<select name="${name}" required><option value="">Choose</option>${options.map(item =>
    `<option value="${item.id}" ${item.id===selected?'selected':''}>${esc(item.name)}</option>`).join('')}</select>`;
}
function renderField(name, config, value, options) {
  const {label,max,type} = config;
  const control = helpers[type] ? select(name,options[type],value)
    : type==='boolean' ? checkbox(name,value)
    : type==='url' ? `<input name="${name}" type="url" maxlength="${max}" value="${esc(value)}">`
    : ['textarea','json'].includes(type) ? `<textarea name="${name}" maxlength="${max}">${esc(type==='json' && typeof value==='object' ? JSON.stringify(value,null,2) : value)}</textarea>`
    : `<input name="${name}" maxlength="${max}" value="${esc(value)}" ${type==='optional'?'':'required'}>`;
  return `<label>${label}${control}</label>`;
}
function fieldValue(body,name,config) {
  if (helpers[config.type]) {
    const value = id(body[name]);
    if (!value) throw reject('Choose a valid '+config.label.toLowerCase()+'.');
    return value;
  }
  if (config.type==='boolean') return body[name]==='1';
  if (typeof body[name]==='string' && body[name].trim().length>config.max) throw reject(config.label+' exceeds the maximum length.');
  const value = read(body,name,config.max);
  if (config.type==='url') {
    if (value && !safeUrl(value)) throw reject('Use an HTTPS website URL.');
    return safeUrl(value);
  }
  if (config.type==='json') {
    let parsed;
    try { parsed=JSON.parse(value || '{}'); } catch { throw reject('Specifications must be a JSON object.'); }
    if (!parsed || Array.isArray(parsed) || typeof parsed!=='object' || !Object.values(parsed).every(v=>typeof v==='string')) {
      throw reject('Use text values for all specifications.');
    }
    return JSON.stringify(parsed);
  }
  if (config.type==='text' && !value) throw reject('Enter '+config.label.toLowerCase()+'.');
  if (name==='slug' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) throw reject('Use lowercase letters, numbers, and hyphens for the slug.');
  return value;
}
function actionForm(context, action, fields, key = null, submit = 'Save') {
  return `<form class="stack" method="post" action="${context.path}/related">${csrf(context.user)}
    ${hidden('action',action)}${key ? hidden('key',key) : ''}${fields}<button>${submit}</button></form>`;
}
const disclosure = (title,content) => `<details class="part-system"><summary><strong>${esc(title)}</strong></summary><div class="panel">${content}</div></details>`;
const formText = (name,label,value='',max=150,required=true) => `<label>${label}<input name="${name}" value="${esc(value)}" maxlength="${max}" ${required?'required':''}></label>`;
const area = (name,label,value='') => `<label>${label}<textarea name="${name}" maxlength="5000">${esc(value)}</textarea></label>`;
const list = (rows, render) => rows.length ? '<ul>'+rows.map(row=>'<li>'+render(row)+'</li>').join('')+'</ul>' : '<p>No entries yet.</p>';
const editItem = (label,form) => `<details><summary>${esc(label)}</summary>${form}</details>`;
const numeric = (name,label,min,max,value='',required=true) => `<label>${label}<input name="${name}" type="number" min="${min}" max="${max}" value="${esc(value)}" ${required?'required':''}></label>`;

async function fitments(type,key) {
  return query(`SELECT f.*,p.part_number,p.name,m.model_number,m.slug,s.url,ds.url AS diagram
    FROM fitments f JOIN parts p ON p.id=f.part_id JOIN models m ON m.id=f.model_id
    JOIN sources s ON s.id=f.source_id LEFT JOIN sources ds ON ds.id=f.diagram_source_id
    WHERE f.${type==='models'?'model_id':'part_id'}=? ORDER BY f.part_system,p.name,m.model_number`,[key]);
}
const fitmentFields = (type,row={}) => numeric('counterpart',type==='models'?'Part ID (from the parts list)':'Model ID (from the models list)',1,2147483647,type==='models'?row.part_id:row.model_id)
  +formText('system','Part system',row.part_system,100)+numeric('quantity','Quantity (optional)',1,65535,row.quantity,false)
  +formText('serial_from','Serial from (optional)',row.serial_from,64,false)+formText('serial_to','Serial to (optional)',row.serial_to,64,false)
  +formText('note','Fitment note (optional)',row.application_note,255,false)+sourceInput(row.url,true)
  +urlInput('diagram','Assembly diagram URL (optional)',row.diagram)+`<label>Verified ${checkbox('verified',row.verified)}</label>
    <label>Eligible for workspace rebuild kits ${checkbox('kit_eligible',row.kit_eligible)}</label>`;

async function editorRelated(context) {
  const {type,key} = context;
  const isModel=type==='models';
  if (!isModel && type!=='parts' && type!=='series') return '';
  let sections='';
  if (type!=='series') {
    const mediaTable=isModel?'model_media':'part_media';
    const mediaKey=isModel?'model_id':'part_id';
    const [media]=await query(`SELECT m.*,s.url FROM ${mediaTable} m JOIN sources s ON s.id=m.source_id WHERE m.${mediaKey}=?`,[key]);
    sections+=disclosure('Picture',actionForm(context,'picture',urlInput('image','Direct HTTPS picture URL',media?.preview_url,true)
      +urlInput('source','Picture source page (optional)',media?.url)+formText('label','Picture caption',media?.label,160)));
    const rows=await fitments(type,key);
    sections+=disclosure('Model and part fitment',actionForm(context,'fitment',fitmentFields(type),null,'Add fitment')
      + list(rows,row=>editItem(type==='models' ? row.name+' · '+row.part_number : row.model_number,
        actionForm(context,'fitment',fitmentFields(type,row),row.id))));
  }
  if (isModel || type==='series') {
    const junction=isModel?'model_documents':'series_documents';
    const foreign=isModel?'model_id':'series_id';
    const rows=await query(`SELECT d.id,d.kind,s.url FROM ${junction} j JOIN documents d ON d.id=j.document_id
      JOIN sources s ON s.id=d.source_id WHERE j.${foreign}=? ORDER BY d.kind,s.title`,[key]);
    const fields=(row={})=>formText('kind','Document type',row.kind,80)+sourceInput(row.url,true);
    sections+=disclosure('Documents',actionForm(context,'document',fields(),null,'Add document')
      +list(rows,row=>editItem(row.kind+' · '+row.url,actionForm(context,'document',fields(row),row.id))));
  }
  if (isModel) {
    const ranges=await query(`SELECT r.*,s.url FROM model_serial_ranges r LEFT JOIN sources s ON s.id=r.source_id
      WHERE r.model_id=? ORDER BY r.is_demo,r.serial_from`,[key]);
    const rangeFields=(row={})=>formText('start','Serial from',row.serial_from,64)+formText('end','Serial to',row.serial_to,64)
      +sourceInput(row.url)+`<label>Demo range ${checkbox('demo',row.is_demo)}</label>`;
    sections+=disclosure('Serial ranges',actionForm(context,'serial',rangeFields(),null,'Add range')
      +list(ranges,row=>editItem(row.serial_from+' – '+row.serial_to,actionForm(context,'serial',
        hidden('previous_start',row.serial_from)+hidden('previous_end',row.serial_to)+hidden('previous_demo',Number(row.is_demo))+rangeFields(row)))));
    const risks=await query('SELECT r.*,s.url FROM catalog_risks r JOIN sources s ON s.id=r.source_id WHERE model_id=? ORDER BY r.id',[key]);
    const riskFields=(row={})=>formText('title','Risk or issue',row.title,140)+area('details','Details',row.details)+sourceInput(row.url,true);
    sections+=disclosure('Risks and known issues',actionForm(context,'risk',riskFields(),null,'Add risk')
      +list(risks,row=>editItem(row.title,actionForm(context,'risk',riskFields(row),row.id))));
    const maintenance=await query(`SELECT m.*,s.url FROM model_maintenance m JOIN sources s ON s.id=m.source_id
      WHERE m.model_id=? ORDER BY m.sort_order,m.task`,[key]);
    const maintFields=(row={})=>formText('task','Task',row.task,140)+formText('cadence','Interval',row.cadence,100)
      +formText('guidance','Guidance',row.guidance,500)+sourceInput(row.url,true);
    sections+=disclosure('Maintenance intervals',actionForm(context,'maintenance',maintFields(),null,'Add interval')
      +list(maintenance,row=>editItem(row.task,actionForm(context,'maintenance',hidden('previous',row.task)+maintFields(row)))));
  }
  if (type==='parts') {
    const {manufacturers,prices,components}=await partRelations(key);
    const brands=await query(helpers.brands);
    const manufacturerFields=(row={})=>`<label>Manufacturer${select('brand',brands,row.brand_id)}</label>`+formText('number','Manufacturer part number',row.manufacturer_number,120);
    sections+=disclosure('Manufacturers', actionForm(context,'manufacturer',manufacturerFields(),null,'Add manufacturer')
      +list(manufacturers,row=>editItem(row.name+' · '+row.manufacturer_number,actionForm(context,'manufacturer',manufacturerFields(row),row.brand_id))));
    const priceFields=(row={})=>formText('supplier','Supplier',row.supplier,150)+formText('amount','Amount (for example 19.95)',row.amount,14)
      +formText('currency','Three-letter currency',row.currency || 'USD',3)+formText('date','Date observed (YYYY-MM-DD)',row.observed_on,10)+sourceInput(row.url);
    sections+=disclosure('Pricing and price history',actionForm(context,'price',priceFields(),null,'Record price')
      +list(prices,row=>editItem(row.observed_on+' · '+row.currency+' '+row.amount+' · '+row.supplier,actionForm(context,'price',priceFields(row),row.id))));
    if (context.record.is_kit) {
      const componentFields=(row={})=>numeric('part','Component part ID',1,2147483647,row.part_id)+numeric('quantity','Quantity',1,65535,row.quantity);
      sections+=disclosure('Kit components',actionForm(context,'component',componentFields(),null,'Add component')
        +list(components,row=>editItem(row.name+' · '+row.part_number,actionForm(context,'component',componentFields(row),row.part_id)+actionForm(context,'remove_component','',row.part_id,'Remove component'))));
    }
  }
  return '<h2>Related catalog details</h2>'+sections;
}

async function partRelations(key, publishedOnly=false) {
  const [manufacturers,prices,components,kits]=await Promise.all([
    query(`SELECT b.id AS brand_id,b.name,pm.manufacturer_number,b.website FROM part_manufacturers pm JOIN brands b ON b.id=pm.brand_id WHERE pm.part_id=? ORDER BY b.name`,[key]),
    query(`SELECT p.*,s.url FROM part_prices p LEFT JOIN sources s ON s.id=p.source_id WHERE p.part_id=? ORDER BY p.observed_on DESC,p.id DESC`,[key]),
    query(`SELECT k.part_id,k.quantity,p.name,p.part_number,p.published FROM catalog_kit_components k JOIN parts p ON p.id=k.part_id WHERE k.kit_id=? ${publishedOnly?'AND p.published=1':''} ORDER BY p.name`,[key]),
    query(`SELECT p.id,p.name,p.part_number FROM catalog_kit_components k JOIN parts p ON p.id=k.kit_id WHERE k.part_id=? ${publishedOnly?'AND p.published=1':''} ORDER BY p.name`,[key]),
  ]);
  return {manufacturers,prices,components,kits};
}

export async function updateRelated(type,key,body,db) {
  const item=id(body.key);
  const model=type==='models';
  const part=type==='parts';
  const required=(name,max)=>{
    const value=read(body,name,max);
    if (!value) throw reject('Complete all required fields.');
    return value;
  };
  const positive=(name,max=2147483647)=>{
    const value=id(body[name]);
    if (!value || value>max) throw reject('Enter a valid positive number.');
    return value;
  };
  const updateForParent=async (sql,params)=>{
    const result=await query(sql,params,db);
    if (!result.affectedRows) throw reject('This entry was not found on the current record.');
  };
  if (body.action==='picture' && (model || part)) {
    const url=safeUrl(body.image);
    if (!url) throw reject('Enter a direct HTTPS picture URL.');
    const ref=await sourceId(body.source || url,db);
    const table=model?'model_media':'part_media';
    const foreign=model?'model_id':'part_id';
    await query(`INSERT INTO ${table} (${foreign},source_id,label,preview_url) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),label=VALUES(label),preview_url=VALUES(preview_url),asset_path=NULL`,
      [key,ref,required('label',160),url],db);
  } else if (body.action==='fitment' && (model || part)) {
    const counterpart=positive('counterpart');
    const quantity=body.quantity?positive('quantity',65535):null;
    const start=read(body,'serial_from',64)||null;
    const end=read(body,'serial_to',64)||null;
    if (Boolean(start)!==Boolean(end)) throw reject('Enter both serial bounds or leave both blank.');
    const ref=await sourceId(body.source,db);
    const diagram=await sourceId(body.diagram,db,false);
    const values=[model?key:counterpart,model?counterpart:key,quantity,start,end,required('system',100),read(body,'note',255),
      ref,diagram,body.verified==='1',Boolean(quantity && body.kit_eligible==='1')];
    const [duplicate]=await query(`SELECT id FROM fitments WHERE model_id=? AND part_id=?
      AND serial_from <=> ? AND serial_to <=> ? AND part_system=? AND (? IS NULL OR id<>?)`,
      [values[0],values[1],start,end,values[5],item,item],db);
    if (duplicate) throw reject('This fitment already exists. Open the existing entry to edit it.');
    if (item) {
      const [existing]=await query('SELECT model_id,part_id FROM fitments WHERE id=? FOR UPDATE',[item],db);
      if (!existing || existing.model_id!==values[0] || existing.part_id!==values[1]) {
        throw reject('Create a new fitment to link a different part or model.');
      }
      await updateForParent(`UPDATE fitments SET model_id=?,part_id=?,quantity=?,serial_from=?,serial_to=?,part_system=?,
        application_note=?,source_id=?,diagram_source_id=?,verified=?,kit_eligible=? WHERE id=? AND ${model?'model_id':'part_id'}=?`,[...values,item,key]);
    } else {
      await query(`INSERT INTO fitments (model_id,part_id,quantity,serial_from,serial_to,part_system,application_note,
        source_id,diagram_source_id,verified,kit_eligible) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,values,db);
    }
  } else if (body.action==='document' && (model || type==='series')) {
    const ref=await sourceId(body.source,db);
    const result=await query(`INSERT INTO documents(kind,source_id) VALUES (?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`,
      [required('kind',80),ref],db);
    const table=model?'model_documents':'series_documents';
    const foreign=model?'model_id':'series_id';
    if (item && item!==result.insertId) await updateForParent(`DELETE FROM ${table} WHERE ${foreign}=? AND document_id=?`,[key,item]);
    await query(`INSERT IGNORE INTO ${table} (${foreign},document_id) VALUES (?,?)`,[key,result.insertId],db);
  } else if (body.action==='serial' && model) {
    const start=required('start',64), end=required('end',64);
    const demo=body.demo==='1';
    const ref=await sourceId(body.source,db,!demo);
    const values=[start,end,demo,ref,key];
    if (body.previous_start) await updateForParent(`UPDATE model_serial_ranges SET serial_from=?,serial_to=?,is_demo=?,source_id=?
      WHERE model_id=? AND serial_from=? AND serial_to=? AND is_demo=?`,
      [...values,required('previous_start',64),required('previous_end',64),body.previous_demo==='1']);
    else await query(`INSERT INTO model_serial_ranges(serial_from,serial_to,is_demo,source_id,model_id)
      VALUES (?,?,?,?,?)`,values,db);
  } else if (body.action==='risk' && model) {
    const values=[required('title',140),required('details',5000),await sourceId(body.source,db)];
    if (item) await updateForParent('UPDATE catalog_risks SET title=?,details=?,source_id=? WHERE id=? AND model_id=?',[...values,item,key]);
    else await query('INSERT INTO catalog_risks(title,details,source_id,model_id) VALUES (?,?,?,?)',[...values,key],db);
  } else if (body.action==='maintenance' && model) {
    const values=[required('task',140),required('cadence',100),required('guidance',500),await sourceId(body.source,db)];
    const previous=read(body,'previous',140);
    if (previous) await updateForParent('UPDATE model_maintenance SET task=?,cadence=?,guidance=?,source_id=? WHERE model_id=? AND task=?',[...values,key,previous]);
    else await query(`INSERT INTO model_maintenance(task,cadence,guidance,source_id,model_id,sort_order)
      VALUES (?,?,?,?,?,999)`,[...values,key],db);
  } else if (body.action==='manufacturer' && part) {
    const manufacturer=positive('brand');
    if (item && item!==manufacturer) await updateForParent('DELETE FROM part_manufacturers WHERE part_id=? AND brand_id=?',[key,item]);
    await query(`INSERT INTO part_manufacturers(part_id,brand_id,manufacturer_number) VALUES (?,?,?)
      ON DUPLICATE KEY UPDATE manufacturer_number=VALUES(manufacturer_number)`,[key,manufacturer,required('number',120)],db);
  } else if (body.action==='price' && part) {
    const amount=required('amount',14);
    const currency=required('currency',3).toUpperCase();
    const date=required('date',10);
    const parsed=new Date(date+'T00:00:00Z');
    if (!/^\d{1,11}(?:\.\d{1,2})?$/.test(amount) || !/^[A-Z]{3}$/.test(currency) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0,10)!==date) {
      throw reject('Enter a valid amount, currency, and date.');
    }
    const values=[required('supplier',150),amount,currency,date,await sourceId(body.source,db,false)];
    if (item) await updateForParent(`UPDATE part_prices SET supplier=?,amount=?,currency=?,observed_on=?,source_id=? WHERE part_id=? AND id=?`,[...values,key,item]);
    else await query('INSERT INTO part_prices(supplier,amount,currency,observed_on,source_id,part_id) VALUES (?,?,?,?,?,?)',[...values,key],db);
  } else if (body.action==='remove_component' && part && item) {
    await updateForParent('DELETE FROM catalog_kit_components WHERE kit_id=? AND part_id=?',[key,item]);
  } else if (body.action==='component' && part) {
    const component=positive('part');
    if (component===key) throw reject('A kit cannot include itself.');
    const rows=await query('SELECT id,is_kit FROM parts WHERE id IN (?,?) ORDER BY id FOR UPDATE',[key,component],db);
    if (!rows.find(row=>row.id===key)?.is_kit || !rows.some(row=>row.id===component && !row.is_kit)) {
      throw reject('Select a regular catalog part as the component of a kit.');
    }
    const quantity=positive('quantity',65535);
    if (item && item!==component) await updateForParent('DELETE FROM catalog_kit_components WHERE kit_id=? AND part_id=?',[key,item]);
    await query(`INSERT INTO catalog_kit_components(kit_id,part_id,quantity) VALUES (?,?,?)
      ON DUPLICATE KEY UPDATE quantity=VALUES(quantity)`,[key,component,quantity],db);
  } else throw reject('This action is unavailable on the selected record.');
}

export async function saveCatalogRecord(type,key,body,db) {
  const columns=Object.keys(definitions[type]);
  const values=columns.map(name=>fieldValue(body,name,definitions[type][name]));
  if (key) {
    const [row]=await query(`SELECT id FROM ${type} WHERE id=? FOR UPDATE`,[key],db);
    if (!row) throw reject('Catalog record not found.');
  }
  if (type==='parts' && key) {
    const isKit=values[columns.indexOf('is_kit')];
    const [conflict]=await query(`SELECT kit_id FROM catalog_kit_components WHERE ${isKit?'part_id':'kit_id'}=? LIMIT 1`,[key],db);
    if (conflict) throw reject('This change conflicts with an existing kit component.');
  }
  if (['models','parts'].includes(type)) {
    columns.push('source_id');
    values.push(await sourceId(body.source,db));
  }
  if (key) {
    await query(`UPDATE ${type} SET ${columns.map(name=>name+'=?').join(',')} WHERE id=?`,[...values,key],db);
    return key;
  }
  const result=await query(`INSERT INTO ${type} (${columns.join(',')}) VALUES (${values.map(()=>'?').join(',')})`,values,db);
  return result.insertId;
}

const failure = (error,res,back) => {
  const message=error.validation?error.message
    : error.code==='ER_DUP_ENTRY'?'A record already uses that name or identifier.'
    : error.code==='ER_NO_REFERENCED_ROW_2'?'Choose an existing record for each linked ID.' : null;
  if (!message) throw error;
  return res.status(422).page('Check catalog details',`<section class="section"><h1>Check catalog details</h1>
    <p role="alert">${esc(message)}</p><a href="${esc(back)}">Return to editor</a></section>`);
};

export function registerCatalogAdmin(app, privatePage, protectedWrite) {
  app.get('/catalog/parts', privatePage, async (req,res)=>{
    if (!canViewParts(req.user)) return res.status(403).page('Workspace access required','<h1>Workspace access required</h1><p>Part details are available to paid workspaces and their team members.</p>');
    const term=read(req.query,'q',160);
    const from=id(req.query.from)||0;
    const like='%'+term.replace(/[!%_]/g,character=>'!'+character)+'%';
    const rows=await query(`SELECT p.id,p.name,p.part_number,p.is_kit,b.name AS brand FROM parts p JOIN brands b ON b.id=p.brand_id
      WHERE p.published=1 AND p.id>? AND CONCAT_WS(' ',p.name,p.part_number,b.name) LIKE ? ESCAPE '!' ORDER BY p.id LIMIT 61`,[from,like]);
    res.page('Parts and kits',`<section class="section"><h1>Parts and kits</h1><p><a href="/catalog">Equipment catalog</a>${req.user.is_admin?' · <a href="/catalog/admin/parts">Manage parts and kits</a>':''}</p>
      <form class="search" action="/catalog/parts"><label>Part name, number or brand <input type="search" name="q" value="${esc(term)}" maxlength="160"></label><button>Search</button></form>
      ${list(rows.slice(0,60),row=>partLink(row.id,row.name)+' · '+esc(row.brand+' · '+row.part_number+(row.is_kit?' · Kit':'')))}
      ${rows.length===61?`<a href="/catalog/parts?from=${rows[59].id}&amp;q=${esc(encodeURIComponent(term))}">Next page</a>`:''}</section>`);
  });
  app.get('/catalog/parts/:id', (req,res,next)=>{
    const key=id(req.params.id);
    if (!key) return res.sendStatus(404);
    if (!req.user) return res.redirect(303,'/login?next='+encodeURIComponent('/catalog/parts/'+key));
    next();
  },privatePage,async (req,res)=>{
    if (!canViewParts(req.user)) return res.status(403).page('Workspace access required','<h1>Workspace access required</h1><p>Part details are available to paid workspaces and their team members.</p>');
    const key=id(req.params.id);
    if (!key) return res.sendStatus(404);
    const [part]=await query(`SELECT p.*,d.enabled AS dropship_enabled,b.name AS brand,b.website,s.url AS source,pm.preview_url,pm.asset_path,ms.url AS image_source,pm.label
      FROM parts p JOIN brands b ON b.id=p.brand_id JOIN sources s ON s.id=p.source_id LEFT JOIN dropship_products d ON d.part_id=p.id
      LEFT JOIN part_media pm ON pm.part_id=p.id LEFT JOIN sources ms ON ms.id=pm.source_id
      WHERE p.id=? AND (p.published=1 OR ?=1)`,[key,Boolean(req.user.is_admin)]);
    if (!part) return res.sendStatus(404);
    const [relations,devices]=await Promise.all([partRelations(key,!req.user.is_admin),query(`SELECT f.part_system,f.quantity,f.serial_from,f.serial_to,f.application_note,
      m.model_number,m.slug,b.name AS brand FROM fitments f JOIN models m ON m.id=f.model_id JOIN series se ON se.id=m.series_id JOIN brands b ON b.id=se.brand_id
      WHERE f.part_id=? AND ((f.verified=1 AND m.published=1) OR ?=1) ORDER BY b.name,m.model_number`,[key,Boolean(req.user.is_admin)])]);
    const img=part.asset_path || safeUrl(part.preview_url);
    res.page(part.name,`<section class="section"><p><a href="/catalog">Equipment catalog</a></p><h1>${esc(part.name)}</h1>
      <p class="intro">${esc(part.brand)} · ${esc(part.part_number)}${part.is_kit?' · Kit':''}</p><p>${esc(part.description)}</p>
      ${img ? `<figure class="catalog-image"><img src="${esc(img)}" alt="${esc(part.name)}" referrerpolicy="no-referrer"><figcaption>${esc(part.label)}</figcaption></figure>` : ''}
      <p>${href(part.image_source,'Part picture source')} ${href(part.source,'Part reference')}</p>
      ${part.dropship_enabled?`<p><a href="/catalog/parts/${key}/offers">Compare supplier offers by ZIP</a></p>`:''}
      ${req.user.is_admin?`<p><a class="button" href="/catalog/admin/parts/${key}">Edit part</a> · <a href="/catalog/suppliers/parts/${key}">Manage supplier offers</a></p>`:''}
      <div class="grid two"><section class="panel"><h2>Manufacturers</h2>
        <p>${href(part.website,part.brand)||esc(part.brand)} · ${esc(part.part_number)}</p>${list(relations.manufacturers,row=>`${href(row.website,row.name)||esc(row.name)} · ${esc(row.manufacturer_number)}`)}</section>
      <section class="panel"><h2>Price history</h2>${list(relations.prices,row=>`${esc(row.currency)} ${esc(row.amount)} · ${esc(row.supplier)} · ${esc(row.observed_on)} ${href(row.url,'Source')}`)}</section>
      <section class="panel"><h2>Compatible equipment</h2>${list(devices,row=>`<a href="/equipment/${esc(encodeURIComponent(row.slug))}">${esc(row.brand+' '+row.model_number)}</a>
        ${row.quantity ? ` · Qty ${row.quantity}` : ''}
        ${row.part_system?` · ${esc(row.part_system)}`:''}${row.serial_from?` · ${esc(row.serial_from)}–${esc(row.serial_to)}`:''}
        ${row.application_note?`<small>${esc(row.application_note)}</small>`:''}`)}</section>
      <section class="panel"><h2>Included in kits</h2>${list(relations.kits,row=>partLink(row.id,row.name+' · '+row.part_number))}
      ${part.is_kit?`<h2>Kit components</h2>${list(relations.components,row=>`${row.quantity} × ${partLink(row.part_id,row.name+' · '+row.part_number)}`)}`:''}
      </section></div></section>`);
  });
  app.get('/catalog/admin',privatePage,adminOnly,(req,res)=>res.page('Catalog administration',`<section class="section"><h1>Catalog administration</h1>${req.user.agentRole?'<p><a href="/admin/agents">Tickets</a></p>':''}${menu()}</section>`));
  app.get('/catalog/admin/:type',privatePage,adminOnly,async(req,res)=>{
    const type=req.params.type;
    if (!Object.hasOwn(definitions,type)) return res.sendStatus(404);
    const term=read(req.query,'q',160);
    const offset=id(req.query.from)||0;
    const extra=type==='models'?',model_number AS code':type==='parts'?',part_number AS code':'';
    const rows=await query(`SELECT id,name${extra} FROM ${type} WHERE id>? AND (name LIKE ?${extra?' OR '+(type==='models'?'model_number':'part_number')+' LIKE ?':''}) ORDER BY id LIMIT 101`,
      [offset,'%'+term+'%',...(extra?['%'+term+'%']:[])]);
    const path='/catalog/admin/'+type;
    res.page(labels[type],`<section class="section"><h1>${labels[type]}</h1>${menu()}
      <form class="search" action="${path}"><label>Search <input type="search" name="q" value="${esc(term)}" maxlength="160"></label><button>Search</button></form>
      <p><a class="button" href="${path}/new">Add ${{brands:'brand',series:'series',models:'model',parts:'part or kit'}[type]}</a></p>
      ${list(rows.slice(0,100),row=>`<a href="${path}/${row.id}">${esc(row.name)}</a> · ${row.code?esc(row.code)+' · ':''}ID ${row.id}`)}
      ${rows.length===101?`<a href="${path}?from=${rows[99].id}&amp;q=${esc(encodeURIComponent(term))}">Next page</a>`:''}</section>`);
  });
  app.get('/catalog/admin/:type/:entry',privatePage,adminOnly,async(req,res)=>{
    const {type,entry}=req.params;
    if (!Object.hasOwn(definitions,type)) return res.sendStatus(404);
    const key=id(entry);
    if (!key && entry!=='new') return res.sendStatus(404);
    const sourced=['models','parts'].includes(type);
    const [record]=key?await query(`SELECT t.*${sourced?',s.url':''} FROM ${type} t ${sourced?'JOIN sources s ON s.id=t.source_id':''} WHERE t.id=?`,[key]):[{brand_id:id(req.query.brand),series_id:id(req.query.series)}];
    if (!record) return res.sendStatus(404);
    const options=Object.fromEntries(await Promise.all([...new Set(Object.values(definitions[type]).map(item=>item.type).filter(value=>helpers[value]))]
      .map(async value=>[value,await query(helpers[value])])));
    const path='/catalog/admin/'+type+'/'+entry;
    const title=key?'Edit '+record.name:'Add '+{brands:'brand',series:'series',models:'model',parts:'part or kit'}[type];
    res.page(title,`<section class="section"><h1>${esc(title)}</h1>${menu()}
      ${key?`<p>ID ${key} ${type==='parts'?partLink(key,'View part')+` · <a href="/catalog/suppliers/parts/${key}">Manage supplier offers</a>`+(record.is_kit?` · <a href="/catalog/repair-kits/${key}">Repair Kit Builder</a>`:''):type==='models'?`<a href="/equipment/${esc(record.slug)}">View model</a> · <a href="/catalog/model-sales/${key}">Worldwide sales volume</a> · <a href="/catalog/repair-kits?model=${key}">Repair Kit Builder</a>`:''}</p>`:''}
      <form class="panel stack" method="post" action="${path}">${csrf(req.user)}
      ${Object.entries(definitions[type]).map(([name,config])=>renderField(name,config,record[name],options)).join('')}
      ${sourced?sourceInput(record.url,true):''}<button>Save</button></form>
      ${key?await editorRelated({type,key,path,record,user:req.user}):''}</section>`);
  });
  app.post('/catalog/admin/:type/:entry',protectedWrite,adminOnly,async(req,res)=>{
    const {type,entry}=req.params;
    if (!Object.hasOwn(definitions,type)) return res.sendStatus(404);
    const key=id(entry);
    if (!key && entry!=='new') return res.sendStatus(404);
    const path='/catalog/admin/'+type+'/';
    try {
      const saved=await transaction(db=>saveCatalogRecord(type,key,req.body,db));
      res.redirect(303,path+saved);
    } catch(error) { failure(error,res,path+entry); }
  });
  app.post('/catalog/admin/:type/:entry/related',protectedWrite,adminOnly,async(req,res)=>{
    const {type,entry}=req.params;
    const key=id(entry);
    if (!key || !['series','models','parts'].includes(type)) return res.sendStatus(404);
    const path='/catalog/admin/'+type+'/'+key;
    try {
      await transaction(async db=>{
        if (!(await query(`SELECT id FROM ${type} WHERE id=?${req.body.action==='component'?'':' FOR UPDATE'}`,[key],db)).length) throw reject('Catalog record not found.');
        await updateRelated(type,key,req.body,db);
      });
      res.redirect(303,path);
    } catch(error) { failure(error,res,path); }
  });
}
