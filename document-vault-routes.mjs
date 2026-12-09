import { locationAllowed, permittedLocations, scopedSql } from './location-access.mjs';
import express from 'express';
import { safeEqual } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { idOf } from './dropship.mjs';
import { canManageDocumentVault } from './permissions.mjs';
import { escape as e } from './views.mjs';
import { decryptDocument, documentFilename, documentFormat, documentRenewal, documentTypes, encryptDocument,
  maxDocumentBytes, readDocument, renewalState, vaultConfigured, vaultError } from './document-vault.mjs';

const root='/workspace/document-vault';
const csrf=user=>`<input type="hidden" name="csrf" value="${e(user.csrf)}">`;
const option=(value,label,selected)=>`<option value="${e(value)}" ${value===selected?'selected':''}>${e(label)}</option>`;
const typeOptions=selected=>Object.entries(documentTypes).map(([key,value])=>option(key,value,selected)).join('');
const form=(path,user,fields,label)=>`<form class="panel stack" method="post" action="${path}">${csrf(user)}${fields}<button>${label}</button></form>`;
const schedule=(date,days)=>`<div class="grid two"><label>Renewal or expiration date<input type="date" name="renewal_on" value="${e(date)}"></label>
  <label>Notify this many days before<input type="number" name="reminder_days" min="0" max="365" value="${e(days)}" required></label></div>`;
const lookup=(id,user,db,includeFile=false)=>{
  const scope=scopedSql(user,'l.id');
  return query(`SELECT d.id,d.location_id,d.filename,d.content_type,d.title,d.category,
  d.renewal_on,d.reminder_days,d.uploaded_at,d.archived_at,l.name AS location${includeFile?',d.encrypted_file,d.iv,d.tag':''} FROM location_documents d JOIN locations l ON l.id=d.location_id
  WHERE d.id=? AND l.org_id=?${scope.sql}`+(db?' FOR UPDATE':''),[id,user.org_id,...scope.values],db).then(([row])=>row);
};

function vaultView(user,docs,locations,site,category,archive) {
  return `<section class="section"><p><a href="/workspace#locations">Locations</a></p><h1>Document vault</h1>
    <p>Lease, permit, inspection, warranty and insurance files, with renewal dates and reminders.</p>
    ${vaultConfigured() && locations.length?`<details><summary>Upload document</summary>
      <form class="panel stack" method="post" enctype="multipart/form-data" action="${root}/upload">${csrf(user)}
        <label>Location<select name="location" required>${locations.map(row=>option(row.id,row.name,site)).join('')}</select></label>
        <label>Title<input name="title" maxlength="180" required></label>
        <label>Category<select name="category" required>${typeOptions(category)}</select></label>${schedule('',30)}
        <label>File<input type="file" name="file" accept="application/pdf,image/jpeg,image/png,image/webp" required></label>
        <p>PDF up to 5 MB. JPEG, PNG or WebP up to 2 MB.</p><button>Upload document</button></form></details>`:
      !locations.length?'<p>Add a location before uploading documents.</p>':'<p>Configure the vault encryption key to upload or download files.</p>'}
    <form class="panel finance-period" action="${root}">
      <label>Location<select name="location"><option value="">All locations</option>${locations.map(row=>option(row.id,row.name,site)).join('')}</select></label>
      <label>Category<select name="category"><option value="">All categories</option>${typeOptions(category)}</select></label>
      <label class="check-row"><input type="checkbox" name="archived" value="1" ${archive?'checked':''}> Include archived</label><button>Filter</button></form>
    ${docs.length?`<div class="part-grid"><table><thead><tr><th scope="col">Document</th><th scope="col">Location</th>
      <th scope="col">Category</th><th scope="col">Renewal</th></tr></thead><tbody>
      ${docs.map(row=>`<tr><th scope="row"><a href="${root}/${row.id}">${e(row.title)}</a></th><td>${e(row.location)}</td>
        <td>${e(documentTypes[row.category])}</td><td>${row.archived_at?'Archived':e(row.renewal_on||'No date')}
        ${!row.archived_at && row.renewal_on?`<small>${e(renewalState(row.renewal_on,row.reminder_days))}</small>`:''}</td></tr>`).join('')}
      </tbody></table></div>`:'<p>No documents match this view.</p>'}</section>`;
}

export function registerDocumentVault(app,{origin,privatePage,protectedWrite}) {
  const owner=(req,res,next)=>canManageDocumentVault(req.user)?next():res.sendStatus(403);
  const sameOrigin=(req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const wrapped=fn=>async(req,res)=>{
    try { return await fn(req,res); } catch(error) {
      if (error.code!=='VAULT_INPUT') throw error;
      return res.status(422).page('Check document details',`<section class="section narrow"><h1>Check document details</h1>
        <p role="alert">${e(error.message)}</p><a href="${root}">Document vault</a></section>`);
    }
  };
  app.use(root,privatePage,owner,(req,res,next)=>{
    res.set({'Referrer-Policy':'no-referrer','Cache-Control':'private, no-store','X-Robots-Tag':'noindex'});
    next();
  });

  app.get(root,async(req,res)=>{
    const site=idOf(req.query.location), archive=req.query.archived==='1';
    const category=typeof req.query.category==='string' && Object.hasOwn(documentTypes,req.query.category)?req.query.category:'';
    if (site && !locationAllowed(req.user,site)) return res.sendStatus(404);
    const scope=scopedSql(req.user,'l.id');
    const [docs,locations]=await Promise.all([
      query(`SELECT d.id,d.title,d.category,d.renewal_on,d.reminder_days,d.archived_at,l.name AS location
        FROM location_documents d JOIN locations l ON l.id=d.location_id
        WHERE l.org_id=? AND (? IS NULL OR l.id=?) AND (?='' OR d.category=?) AND (?=1 OR d.archived_at IS NULL)${scope.sql}
        ORDER BY d.archived_at IS NOT NULL,d.renewal_on IS NULL,d.renewal_on,d.id DESC`,
      [req.user.org_id,site,site,category,category,archive?1:0,...scope.values]),
      query('SELECT id,name FROM locations WHERE org_id=? ORDER BY name',[req.user.org_id]),
    ]);
    res.page('Document vault',vaultView(req.user,docs,permittedLocations(req.user,locations),site,category,archive));
  });

  app.post(root+'/upload',sameOrigin,express.raw({type:'multipart/form-data',limit:maxDocumentBytes+64*1024}),wrapped(async(req,res)=>{
    const type=req.get('content-type');
    if (!Buffer.isBuffer(req.body) || !/^multipart\/form-data;/i.test(type||'')) return res.sendStatus(415);
    let fields;
    try { fields=await new Response(req.body,{headers:{'Content-Type':type}}).formData(); } catch { return res.sendStatus(400); }
    if (!safeEqual(fields.get('csrf'),req.user.csrf)) return res.sendStatus(403);
    const body=Object.fromEntries(fields), site=idOf(body.location), file=body.file;
    if (!site || !(file instanceof File) || !file.size || file.size>maxDocumentBytes) throw vaultError('Choose a location and a supported file.');
    if (!locationAllowed(req.user,site)) return res.sendStatus(404);
    const [location]=await query('SELECT id FROM locations WHERE id=? AND org_id=?',[site,req.user.org_id]);
    if (!location) return res.sendStatus(404);
    const data=readDocument(body), bytes=Buffer.from(await file.arrayBuffer()), format=documentFormat(bytes);
    if (!format) throw vaultError('Choose a valid PDF up to 5 MB or a JPEG, PNG or WebP up to 2 MB.');
    const filename=documentFilename(file.name,format[1]), sealed=encryptDocument(bytes,site,filename);
    const result=await query(`INSERT INTO location_documents(location_id,uploaded_by,title,category,filename,content_type,bytes,
      encrypted_file,iv,tag,renewal_on,reminder_days,uploaded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
      [site,req.user.id,data.title,data.category,filename,format[0],bytes.length,sealed.encrypted,sealed.iv,sealed.tag,data.date,data.days]);
    res.redirect(303,root+'/'+result.insertId);
  }));

  app.get(root+'/:id',async(req,res)=>{
    const key=idOf(req.params.id), item=key && await lookup(key,req.user);
    if (!item) return res.sendStatus(404);
    res.page('Vault document',`<section class="section narrow"><p><a href="${root}">Document vault</a></p><h1>${e(item.title)}</h1>
      <p>${e(item.location)} · ${e(documentTypes[item.category])} · ${item.archived_at?'Archived':e(renewalState(item.renewal_on,item.reminder_days)||'No renewal date')}</p>
      <p>Uploaded ${e(item.uploaded_at)} UTC</p>
      ${vaultConfigured()?`<p><a class="button" href="${root}/${key}/download">Download document</a></p>`:''}
      ${item.archived_at?'':form(root+'/'+key+'/renewal',req.user,schedule(item.renewal_on,item.reminder_days),'Save renewal reminder')+
        `<details><summary>Archive document</summary>${form(root+'/'+key+'/archive',req.user,'','Archive document')}</details>`}</section>`);
  });

  app.get(root+'/:id/download',wrapped(async(req,res)=>{
    const key=idOf(req.params.id), item=key && await lookup(key,req.user,undefined,true);
    if (!item) return res.sendStatus(404);
    const bytes=decryptDocument(item);
    res.set({'Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin'});
    res.attachment(item.filename).type(item.content_type).send(bytes);
  }));

  app.post(root+'/:id/renewal',sameOrigin,protectedWrite,wrapped(async(req,res)=>{
    const key=idOf(req.params.id), decision=documentRenewal(req.body);
    const saved=key && await transaction(async db=>{
      const item=await lookup(key,req.user,db);
      if (!item || item.archived_at) return false;
      await query('UPDATE location_documents SET renewal_on=?,reminder_days=? WHERE id=?',[decision.date,decision.days,key],db);
      return true;
    });
    if (!saved) return res.sendStatus(404);
    res.redirect(303,root+'/'+key);
  }));

  app.post(root+'/:id/archive',sameOrigin,protectedWrite,async(req,res)=>{
    const key=idOf(req.params.id);
    if (!key) return res.sendStatus(404);
    const scope=scopedSql(req.user,'l.id');
    const result=await query(`UPDATE location_documents d JOIN locations l ON l.id=d.location_id
      SET d.archived_at=UTC_TIMESTAMP() WHERE d.id=? AND l.org_id=? AND d.archived_at IS NULL${scope.sql}`,[key,req.user.org_id,...scope.values]);
    if (!result.affectedRows) return res.sendStatus(404);
    res.redirect(303,root+'?archived=1');
  });
}
