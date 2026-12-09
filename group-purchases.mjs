import { query, transaction } from './db.mjs';
import { dateOnly } from './fleet.mjs';
import { checkFitment, destination, idOf, integer, money, text, validation } from './dropship.mjs';

const today = () => new Date().toISOString().slice(0,10);
export const campaignOpen = (campaign,date=today())=>campaign.status==='open' && date<=campaign.closes_on;
export const campaignProgress = (minimum,pledged)=>Math.min(100,Math.round(Number(pledged)*100/minimum));
export function readCampaign(body,date=today()) {
  const offer=idOf(body.offer), title=text(body,'title',160,true), closes=dateOnly(body.closes);
  const minimum=integer(body,'minimum',1,1000000,true), target=money(body,'target');
  if (!offer || !closes || closes<date || (target!==null && Number(target)<=0)) throw validation('Choose an offer, closing date and positive quantity and price.');
  return {offer,title,closes,minimum,target};
}
export function canRelease(campaign,total,date=today()) {
  return Boolean(campaign.status==='open' && date>campaign.closes_on && Number(total)>=campaign.minimum_units &&
    campaign.enabled && campaign.product_enabled && campaign.published);
}

export function createCampaign(actor,body,run=transaction) {
  const input=readCampaign(body);
  return run(async db=>{
    const [offer]=await query(`SELECT o.id FROM supplier_offers o JOIN dropship_products d ON d.part_id=o.part_id
      JOIN parts p ON p.id=o.part_id WHERE o.id=? AND o.enabled=1 AND d.enabled=1 AND p.published=1 FOR UPDATE`,[input.offer],db);
    if (!offer) throw validation('Choose an enabled offer for a published dropship product.');
    return query(`INSERT INTO group_purchase_campaigns(offer_id,title,minimum_units,closes_on,target_unit_price,created_by)
      VALUES (?,?,?,?,?,?)`,[input.offer,input.title,input.minimum,input.closes,input.target,actor],db);
  });
}

const lockedCampaign=(id,db)=>query(`SELECT g.*,o.enabled,o.part_id,d.category,d.enabled AS product_enabled,p.published FROM group_purchase_campaigns g
  JOIN supplier_offers o ON o.id=g.offer_id JOIN dropship_products d ON d.part_id=o.part_id JOIN parts p ON p.id=o.part_id
  WHERE g.id=? FOR UPDATE`,[id],db).then(([row])=>row);

export function changePledge(user,campaignId,body,run=transaction) {
  const location=idOf(body.location);
  if (!location) throw validation('Choose a workspace delivery location.');
  return run(async db=>{
    const campaign=await lockedCampaign(campaignId,db);
    if (!campaign || !campaignOpen(campaign)) throw validation('This group buy is closed to pledges.');
    const [site]=await query('SELECT id,postal_code,country FROM locations WHERE id=? AND org_id=? FOR UPDATE',[location,user.org_id],db);
    if (!site) throw validation('Choose a location in your workspace.');
    if (body.action==='withdraw') {
      await query('DELETE FROM group_purchase_pledges WHERE campaign_id=? AND location_id=? AND org_id=?',
        [campaignId,location,user.org_id],db);
      return;
    }
    if (body.action!=='pledge' || !campaign.enabled || !campaign.product_enabled || !campaign.published) {
      throw validation('This supplier offer is unavailable for pledges.');
    }
    if (!/^(US|USA|United States(?: of America)?)$/i.test(site.country)) throw validation('Group dropship quotes currently require a US location.');
    const postal=/^\d{5}(?:-\d{4})?$/.test(site.postal_code?.trim())?site.postal_code.trim().slice(0,5):'';
    let machine;
    if (campaign.category!=='supply') {
      const [asset]=await query('SELECT model_id,serial_number FROM assets WHERE id=? AND location_id=? AND org_id=? FOR UPDATE',
        [idOf(body.asset),location,user.org_id],db);
      if (!asset?.model_id) throw validation('Choose a catalog-matched machine at the selected delivery location.');
      machine=asset;
    }
    const dest=destination({...body,postal,model:machine?String(machine.model_id):'',serial:machine?.serial_number||''});
    if (machine) {
      const fit=await checkFitment(campaign.part_id,dest,db);
      if (!fit.confirmed) throw validation(fit.note+' For unverified fitment, request an individual supplier quote.');
    }
    await query(`INSERT INTO group_purchase_pledges(campaign_id,location_id,org_id,user_id,quantity,postal_code,service,accessorials,model_id,serial_number)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id),quantity=VALUES(quantity),
      postal_code=VALUES(postal_code),service=VALUES(service),accessorials=VALUES(accessorials),model_id=VALUES(model_id),serial_number=VALUES(serial_number)`,
    [campaignId,location,user.org_id,user.id,dest.quantity,dest.postal,dest.service,dest.accessorials,
      campaign.category==='supply'?null:dest.modelId,campaign.category==='supply'?null:dest.serial],db);
  });
}

export function closeCampaign(id,body,run=transaction) {
  return run(async db=>{
    const campaign=await lockedCampaign(id,db);
    if (!campaign) throw validation('Group buy unavailable.');
    if (campaign.status!=='open') {
      if (campaign.status==='released' && body.action==='release') return 0;
      throw validation('This group buy is already closed.');
    }
    if (body.action==='cancel') {
      await query("UPDATE group_purchase_campaigns SET status='canceled' WHERE id=?",[id],db);
      return 0;
    }
    if (body.action!=='release') throw validation('Choose release or cancel.');
    const price=money(body,'price'), reference=text(body,'reference',150,true);
    if (!price || Number(price)<=0) throw validation('Enter the unit price confirmed by the supplier.');
    const pledges=await query('SELECT * FROM group_purchase_pledges WHERE campaign_id=? FOR UPDATE',[id],db);
    if (!canRelease(campaign,pledges.reduce((sum,row)=>sum+row.quantity,0))) {
      throw validation('Release after the deadline when the minimum is met and the supplier offer remains enabled.');
    }
    for (const row of pledges) {
      const added=await query(`INSERT INTO supplier_quote_requests(org_id,user_id,part_id,offer_id,model_id,serial_number,postal_code,
        quantity,service,accessorials,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [row.org_id,row.user_id,campaign.part_id,campaign.offer_id,row.model_id,row.serial_number,row.postal_code,row.quantity,
        row.service,row.accessorials,'Group purchase #'+id+' · Supplier unit price USD '+price+
        ' · Confirm destination freight, availability, fitment and delivered total before ordering.'],db);
      await query('UPDATE group_purchase_pledges SET quote_id=? WHERE campaign_id=? AND location_id=?',[added.insertId,id,row.location_id],db);
    }
    await query(`UPDATE group_purchase_campaigns SET status='released',confirmed_unit_price=?,supplier_reference=?,
      released_at=UTC_TIMESTAMP() WHERE id=?`,[price,reference,id],db);
    return pledges.length;
  });
}
