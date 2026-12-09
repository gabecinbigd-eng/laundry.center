import { query } from './db.mjs';
import { idOf } from './dropship.mjs';
import { canManageGroupPurchases } from './permissions.mjs';
import { escape as e } from './views.mjs';
import { campaignOpen, campaignProgress, canRelease, changePledge, closeCampaign, createCampaign } from './group-purchases.mjs';

const root='/workspace/group-purchases';
const adminPath='/catalog/group-purchases';
const csrf=user=>`<input type="hidden" name="csrf" value="${e(user.csrf)}">`;
const option=(value,label)=>`<option value="${e(value)}">${e(label)}</option>`;
const money=value=>value==null?'Pending':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value);
const form=(path,user,fields,label)=>`<form class="panel stack" method="post" action="${path}">${csrf(user)}${fields}<button>${label}</button></form>`;
const details=(title,body)=>`<details><summary>${e(title)}</summary>${body}</details>`;

function progress(row) {
  const status=row.status==='released'?'Supplier quote requests created':row.status==='canceled'?'Canceled':campaignOpen(row)?'Open for pledges':'Pledges closed';
  return `<p>${status} · Deadline ${e(row.closes_on)} (UTC)</p>
    <p>${e(row.pledged)} of ${e(row.minimum_units)} units pledged <meter min="0" max="100"
      value="${campaignProgress(row.minimum_units,row.pledged)}" aria-label="Pledge progress"></meter></p>
    <p>Target unit price ${money(row.target_unit_price)}${row.confirmed_unit_price==null?'':' · Supplier-confirmed '+money(row.confirmed_unit_price)}
    · Freight and delivered total depend on the destination.</p>`;
}

function buyerView(user,rows,sites,assets,mine) {
  return `<section class="section"><p><a href="/workspace/supplier-cart">Supplier cart and quotes</a>
    ${user.is_admin?' · <a href="'+adminPath+'">Manage group purchases</a>':''}</p>
    <h1>Supplies and parts group purchasing</h1>
    <p>Pledge quantities to reach the supplier minimum. If the operator releases the group buy, each location gets its own supplier quote request.</p>
    ${rows.map(row=>`<article class="panel"><h2>${e(row.title)}</h2><p>${e(row.part_number)} · ${e(row.name)}</p>${progress(row)}
      <p><a href="/catalog/parts/${row.part_id}">Catalog item</a> · <a href="/catalog/parts/${row.part_id}/offers">Individual supplier quote</a></p>
      ${mine.filter(pledge=>pledge.campaign_id===row.id).map(pledge=>`<p>${e(pledge.location)} · ${e(pledge.quantity)} pledged
        ${pledge.quote_id?' · <a href="/workspace/supplier-cart">Quote #'+pledge.quote_id+'</a>':''}</p>`+
        (campaignOpen(row)?form(root+'/'+row.id,user,`<input type="hidden" name="action" value="withdraw">
        <input type="hidden" name="location" value="${pledge.location_id}">`,'Withdraw pledge'):'')).join('')}
      ${campaignOpen(row) && row.enabled && row.product_enabled && sites.length?details('Add or update location pledge',
        form(root+'/'+row.id,user,`<input type="hidden" name="action" value="pledge">
          <label>Location<select name="location" required>${sites.map(site=>option(site.id,site.name+' · '+site.postal_code)).join('')}</select></label>
          <label>Quantity<input name="quantity" type="number" min="1" max="999" required></label>
          ${row.category==='supply'?'':`<label>Registered machine<select name="asset" required><option value="">Select a machine</option>
            ${assets.map(asset=>option(asset.id,asset.location+' · '+asset.name+' · '+asset.serial_number)).join('')}</select></label>`}
          <label>Shipping<select name="service">${option('parcel','Parcel')}${option('pallet','Pallet')}</select></label>
          <label class="check-row"><input name="liftgate" type="checkbox" value="1"> Liftgate</label>
          <label class="check-row"><input name="appointment" type="checkbox" value="1"> Delivery appointment</label>
          <label class="check-row"><input name="dock" type="checkbox" value="1"> Receiving dock</label>`,'Save pledge')):''}
    </article>`).join('')||'<p>No published group purchases.</p>'}</section>`;
}

function operatorView(user,rows,offers) {
  return `<section class="section"><p><a href="/catalog/suppliers">Supplier drop-ship</a> · <a href="${root}">Buyer catalog</a></p>
    <h1>Manage group purchases</h1>
    ${offers.length?details('Open group buy',form(adminPath,user,`<label>Supplier offer<select name="offer" required>
      ${offers.map(row=>option(row.id,row.part_number+' · '+row.name+' · '+row.vendor+' · '+row.supplier_sku)).join('')}</select></label>
      <label>Campaign title<input name="title" maxlength="160" required></label>
      <label>Minimum pooled units<input name="minimum" type="number" min="1" max="1000000" required></label>
      <label>Close date (UTC)<input name="closes" type="date" required></label>
      <label>Target unit price (USD)<input name="target" type="number" min="0.01" step="0.01"></label>`,'Open group buy')):
      '<p>Add an enabled supplier offer for a published dropship item first.</p>'}
    ${rows.map(row=>`<article class="panel"><h2>${e(row.title)}</h2>${progress(row)}
      ${row.supplier_reference?`<p>Supplier confirmation · ${e(row.supplier_reference)}</p>`:''}
      ${canRelease(row,row.pledged)?form(adminPath+'/'+row.id,user,`<input type="hidden" name="action" value="release">
        <label>Confirmed unit price (USD)<input name="price" type="number" min="0.01" step="0.01" required></label>
        <label>Supplier approval or quote reference<input name="reference" maxlength="150" required></label>`,'Create location quote requests'):''}
      ${row.status==='open'?details('Cancel group buy',form(adminPath+'/'+row.id,user,'<input type="hidden" name="action" value="cancel">','Cancel group buy')):''}
    </article>`).join('')}</section>`;
}

const campaigns = all=>query(`SELECT g.*,o.part_id,o.enabled,d.category,d.enabled AS product_enabled,p.published,p.name,p.part_number,
  COALESCE((SELECT SUM(gp.quantity) FROM group_purchase_pledges gp WHERE gp.campaign_id=g.id),0) AS pledged
  FROM group_purchase_campaigns g JOIN supplier_offers o ON o.id=g.offer_id JOIN dropship_products d ON d.part_id=o.part_id
  JOIN parts p ON p.id=o.part_id WHERE (?=1 OR p.published=1)
  ORDER BY g.id DESC LIMIT 100`,[all?1:0]);

export function registerGroupPurchases(app,{origin,privatePage,protectedWrite}) {
  const owner=(req,res,next)=>canManageGroupPurchases(req.user)?next():res.sendStatus(403);
  const admin=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
  const sameOrigin=(req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const execute=(path,callback)=>async(req,res)=>{
    try { await callback(req); res.redirect(303,path); } catch(error) {
      if (!error.validation) throw error;
      res.status(422).page('Check group purchase',`<section class="section narrow"><h1>Check group purchase</h1>
        <p role="alert">${e(error.message)}</p><a href="${path}">Return to group purchases</a></section>`);
    }
  };
  app.get(root,privatePage,owner,async(req,res)=>{
    const [rows,sites,assets,mine]=await Promise.all([
      campaigns(false),query('SELECT id,name,postal_code FROM locations WHERE org_id=? ORDER BY name',[req.user.org_id]),
      query(`SELECT a.id,a.name,a.serial_number,l.name AS location FROM assets a JOIN locations l ON l.id=a.location_id
        WHERE a.org_id=? AND l.org_id=a.org_id AND a.model_id IS NOT NULL ORDER BY l.name,a.name`,[req.user.org_id]),
      query(`SELECT g.*,l.name AS location FROM group_purchase_pledges g JOIN locations l ON l.id=g.location_id
        WHERE g.org_id=? ORDER BY l.name`,[req.user.org_id]),
    ]);
    res.page('Group purchasing',buyerView(req.user,rows,sites,assets,mine));
  });
  app.post(root+'/:campaign',protectedWrite,owner,sameOrigin,execute(root,
    req=>changePledge(req.user,idOf(req.params.campaign),req.body)));
  app.get(adminPath,privatePage,admin,async(req,res)=>{
    const [rows,offers]=await Promise.all([campaigns(true),query(`SELECT o.id,o.supplier_sku,p.part_number,p.name,v.name AS vendor
      FROM supplier_offers o JOIN dropship_products d ON d.part_id=o.part_id JOIN parts p ON p.id=o.part_id
      JOIN catalog_vendors v ON v.id=o.vendor_id WHERE o.enabled=1 AND d.enabled=1 AND p.published=1 ORDER BY p.name,v.name`)]);
    res.page('Manage group purchases',operatorView(req.user,rows,offers));
  });
  app.post(adminPath,protectedWrite,admin,sameOrigin,execute(adminPath,req=>createCampaign(req.user.id,req.body)));
  app.post(adminPath+'/:campaign',protectedWrite,admin,sameOrigin,execute(adminPath,req=>closeCampaign(idOf(req.params.campaign),req.body)));
}
