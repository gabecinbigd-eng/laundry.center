import { workspaceWide } from './location-access.mjs';
import { query,transaction } from './db.mjs';
import { canViewParts, canOperate } from './permissions.mjs';
import { categories,compare,destination,fixtureAdapter,https,idOf,orderStore,sandboxFixture,submitSandboxOrder,text,validation } from './dropship.mjs';
import { ingestSupplier,saveFreight,saveOffer,saveWarehouse } from './supplier-import.mjs';
import * as view from './supplier-views.mjs';

const root='/catalog/suppliers';
const partOffers=id=>'/catalog/parts/'+id+'/offers';
const admin=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
const buyerWrite=(req,res,next)=>canOperate(req.user) && workspaceWide(req.user)?next():res.sendStatus(403);
const buyer=(req,res,next)=>canViewParts(req.user)?next():res.sendStatus(403);
const sample={postal:'75860',service:'pallet',quantity:'1'};
const sandbox=fixtureAdapter();
const handled=(error,res,back)=>{
  const message=error.validation?error.message:error.code==='ER_DUP_ENTRY'?'This SKU or identifier already exists.':
    error.code==='ER_NO_REFERENCED_ROW_2'?'A selected catalog or supplier record no longer exists.':null;
  if(!message) throw error;
  return res.status(422).page('Check supplier information',view.errorPage(message,back));
};
const partRecord=async(id,preview=false)=>{
  const [record]=await query(`SELECT p.id,p.part_number,p.marketing_sku,p.name,p.published,d.enabled,d.category,b.name AS brand
    FROM parts p JOIN brands b ON b.id=p.brand_id LEFT JOIN dropship_products d ON d.part_id=p.id
    WHERE p.id=? AND (? OR (p.published=1 AND d.enabled=1))`,[id,preview]);
  return record;
};
const modelChoices=id=>query(`SELECT DISTINCT m.id,m.model_number,b.name AS brand
  FROM fitments f JOIN models m ON m.id=f.model_id JOIN series s ON s.id=m.series_id JOIN brands b ON b.id=s.brand_id
  WHERE f.part_id=? AND f.verified=1 AND m.published=1 ORDER BY b.name,m.model_number`,[id]);

export function registerSupplierRoutes(app,privatePage,protectedWrite){
  app.get(root,privatePage,admin,async(req,res)=>{
    const [vendors,products,requests,orders,claims]=await Promise.all([
      query(`SELECT v.id,v.name,c.* FROM catalog_vendors v LEFT JOIN supplier_connections c ON c.vendor_id=v.id ORDER BY v.name`),
      query(`SELECT p.id,p.name,p.part_number,p.marketing_sku,p.published,d.* FROM dropship_products d JOIN parts p ON p.id=d.part_id ORDER BY p.name`),
      query(`SELECT q.*,p.part_number,p.name AS part_name,o.name AS organization,u.email,loan.id AS financing_id,loan.stage AS financing_stage,loan.purchase_order AS financing_order,loan.delivery_reference AS financing_delivery FROM supplier_quote_requests q
        JOIN parts p ON p.id=q.part_id JOIN organizations o ON o.id=q.org_id JOIN users u ON u.id=q.user_id LEFT JOIN equipment_loans loan ON loan.supplier_quote_id=q.id AND loan.org_id=q.org_id ORDER BY q.id DESC LIMIT 100`),
      query(`SELECT o.*,v.name AS vendor FROM supplier_orders o JOIN catalog_vendors v ON v.id=o.vendor_id ORDER BY o.id DESC LIMIT 50`),
      query(`SELECT p.part_number,v.name AS vendor,m.model_number,c.reference,c.recorded_at FROM supplier_fitment_claims c
        JOIN supplier_offers o ON o.id=c.offer_id JOIN catalog_vendors v ON v.id=o.vendor_id JOIN parts p ON p.id=o.part_id
        JOIN models m ON m.id=c.model_id ORDER BY c.recorded_at DESC LIMIT 50`),
    ]);
    res.page('Supplier drop-ship',view.dashboard(req.user,{vendors,products,requests,orders,claims}));
  });
  app.post(root,protectedWrite,admin,async(req,res)=>{
    const body=req.body;
    try{
      const vendor=idOf(body.vendor);
      switch(body.action){
        case 'connection': {
          if(!vendor||!['manual','feed','edi','api'].includes(body.transport)) throw validation('Choose a supplier and intake method.');
          const secret=text(body,'secret_ref',120);
          if(secret&&!/^[A-Za-z0-9_-]+$/.test(secret)) throw validation('Enter a secret reference name without a path or credentials.');
          await query(`INSERT INTO supplier_connections(vendor_id,transport,customer_name,provisioning_status,docs_url,secret_ref)
            VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE transport=VALUES(transport),customer_name=VALUES(customer_name),
            provisioning_status=VALUES(provisioning_status),docs_url=VALUES(docs_url),secret_ref=VALUES(secret_ref)`,
            [vendor,body.transport,text(body,'customer_name',150),text(body,'provisioning_status',500,true),https(body,'docs_url'),secret]);
          break;
        }
        case 'warehouse':
          if(!vendor) throw validation('Choose the warehouse supplier.');
          await saveWarehouse(vendor,body);
          break;
        case 'ingest': {
          if(!vendor) throw validation('Choose a feed supplier.');
          let envelope;
          try { envelope=JSON.parse(body.envelope); } catch { throw validation('Enter valid normalized feed JSON.'); }
          await ingestSupplier(vendor,envelope);
          break;
        }
        case 'reply': {
          const request=idOf(body.request);
          if(!request||!['requested','reviewing','quoted','closed'].includes(body.status)) throw validation('Choose a quote request and valid status.');
          await query('UPDATE supplier_quote_requests SET status=?,response=? WHERE id=?',
            [body.status,text(body,'response',1500,body.status==='quoted'),request]);
          break;
        }
        case 'sandbox': {
          if(!vendor || !/^[a-f0-9]{64}$/.test(body.request_key||'')) throw validation('Choose a supplier and sandbox request key.');
          const requestKey=body.request_key;
          await submitSandboxOrder({vendorId:vendor,requestKey,snapshot:sandboxFixture},sandbox,orderStore);
          break;
        }
        case 'reconcile': {
          const [order]=await query("SELECT id,request_key FROM supplier_orders WHERE id=? AND mode='sandbox' AND status IN ('submitting','needs_reconcile')",[idOf(body.order)]);
          if(!order) throw validation('Choose a sandbox order awaiting reconciliation.');
          const ack=await sandbox.acknowledge(order.request_key);
          if(!ack?.reference) throw validation('No fixture acknowledgment is available. A reconciliation result is required before any retry.');
          await query("UPDATE supplier_orders SET status='acknowledged',vendor_reference=? WHERE id=? AND status IN ('submitting','needs_reconcile')",[ack.reference,order.id]);
          break;
        }
        case 'tracking':
        case 'returns': {
          const [order]=await query('SELECT * FROM supplier_orders WHERE id=? AND mode=\'sandbox\'',[idOf(body.order)]);
          if(!order?.vendor_reference?.startsWith('SIM-')) throw validation('Choose an acknowledged fixture order.');
          if(body.action==='tracking'){
            const result=await sandbox.tracking(order.vendor_reference);
            await query("UPDATE supplier_orders SET status='shipped',tracking=? WHERE id=? AND status IN ('acknowledged','shipped')",[result.tracking,order.id]);
          }else{
            const result=await sandbox.returns(order.vendor_reference);
            await query("UPDATE supplier_orders SET status='return_requested',return_reference=? WHERE id=? AND status IN ('shipped','return_requested')",[result.returnReference,order.id]);
          }
          break;
        }
        default: throw validation('Select a supplier action.');
      }
      res.redirect(303,root);
    }catch(error){handled(error,res,root);}
  });
  app.get(root+'/parts/:id',privatePage,admin,async(req,res)=>{
    const id=idOf(req.params.id);
    const part=await partRecord(id,true);
    if(!part) return res.sendStatus(404);
    const [vendors,warehouses,offers]=await Promise.all([
      query('SELECT v.id,v.name FROM catalog_vendors v JOIN supplier_connections c ON c.vendor_id=v.id ORDER BY v.name'),
      query(`SELECT w.id,w.warehouse_code,w.postal_code,w.vendor_id,v.name AS vendor FROM supplier_warehouses w
        JOIN catalog_vendors v ON v.id=w.vendor_id ORDER BY v.name,w.warehouse_code`),
      query('SELECT * FROM supplier_offers WHERE part_id=? ORDER BY id',[id]),
    ]);
    res.page('Supplier offers · '+part.part_number,view.partEditor(req.user,{part,vendors,warehouses,offers}));
  });
  app.post(root+'/parts/:id',protectedWrite,admin,async(req,res)=>{
    const id=idOf(req.params.id),body=req.body,back=root+'/parts/'+id;
    if(!id||!await partRecord(id,true)) return res.sendStatus(404);
    try{
      await transaction(async db=>{
        if(body.action==='part'){
          if(!Object.hasOwn(categories,body.category)) throw validation('Choose a drop-ship product type.');
          await query('UPDATE parts SET marketing_sku=? WHERE id=?',[text(body,'marketing_sku',120),id],db);
          await query(`INSERT INTO dropship_products(part_id,category,enabled) VALUES (?,?,?)
            ON DUPLICATE KEY UPDATE category=VALUES(category),enabled=VALUES(enabled)`,[id,body.category,body.enabled==='1'],db);
        }else if(body.action==='offer'){
          const vendor=idOf(body.vendor);
          if(!vendor) throw validation('Choose a supplier.');
          await saveOffer(vendor,id,body,db);
        }else if(body.action==='freight'){
          const offer=idOf(body.offer);
          if(!(await query('SELECT id FROM supplier_offers WHERE id=? AND part_id=?',[offer,id],db)).length) throw validation('Choose an offer for this part.');
          await saveFreight(offer,body,db);
        }else throw validation('Select an offer action.');
      });
      res.redirect(303,back);
    }catch(error){handled(error,res,back);}
  });
  app.get('/catalog/parts/:id/offers',privatePage,buyer,async(req,res)=>{
    const id=idOf(req.params.id), part=await partRecord(id,Boolean(req.user.is_admin));
    if(!part?.category) return res.sendStatus(404);
    const form={...sample,...req.query};
    try {
      const dest=destination(form);
      const [comparison,models]=await Promise.all([compare(id,dest,Boolean(req.user.is_admin)),modelChoices(id)]);
      res.page('Offer comparison · '+part.part_number,view.offerPage(req.user,part,form,models,comparison));
    } catch(error){handled(error,res,partOffers(id));}
  });
  app.post('/catalog/parts/:id/offers',protectedWrite,buyerWrite,async(req,res)=>{
    const id=idOf(req.params.id), part=await partRecord(id,Boolean(req.user.is_admin));
    if(!part?.category) return res.sendStatus(404);
    try {
      const dest=destination(req.body);
      const offer=idOf(req.body.offer);
      if(offer&&!(await query('SELECT id FROM supplier_offers WHERE id=? AND part_id=?',[offer,id])).length) throw validation('Choose an offer for this part.');
      if(req.body.action==='cart'){
        if(!offer) throw validation('Choose an offer for the cart.');
        const current=await compare(id,dest,false);
        if(!current.offers.find(row=>row.id===offer)?.canCart) throw validation('This offer needs a current verified fitment, price, stock and freight quote.');
        await query(`INSERT INTO dropship_cart_lines(org_id,offer_id,model_id,serial_number,postal_code,quantity,service,accessorials)
          VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE quantity=VALUES(quantity)`,
          [req.user.org_id,offer,dest.modelId,dest.serial||'',dest.postal,dest.quantity,dest.service,dest.accessorials]);
      }else if(req.body.action==='quote'){
        const [model]=dest.modelId?await query('SELECT id FROM models WHERE id=? AND published=1',[dest.modelId]):[];
        if(dest.modelId&&!model) throw validation('Choose a published model or leave the model blank for review.');
        if(offer&&!req.user.is_admin){
          const current=await compare(id,dest,false);
          if(!current.offers.some(row=>row.id===offer)) throw validation('This offer is no longer available. Request a quote for the part.');
        }
        await query(`INSERT INTO supplier_quote_requests(org_id,user_id,part_id,offer_id,model_id,serial_number,postal_code,quantity,service,accessorials,notes)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`,[req.user.org_id,req.user.id,id,offer,dest.modelId,dest.serial,dest.postal,dest.quantity,dest.service,
          dest.accessorials,text(req.body,'notes',1000)||'']);
      }else throw validation('Choose Add to cart or Request a Quote.');
      res.redirect(303,'/workspace/supplier-cart');
    }catch(error){handled(error,res,partOffers(id));}
  });
  app.get('/workspace/supplier-cart',privatePage,buyer,async(req,res)=>{
    if (!workspaceWide(req.user)) return res.sendStatus(403);
    const [items,requests]=await Promise.all([
      query(`SELECT c.*,o.part_id,p.part_number,p.name FROM dropship_cart_lines c JOIN supplier_offers o ON o.id=c.offer_id
        JOIN parts p ON p.id=o.part_id WHERE c.org_id=? ORDER BY c.id DESC LIMIT 100`,[req.user.org_id]),
      query(`SELECT q.id,q.status,q.response,q.postal_code,q.quantity,p.part_number,p.name,loan.id AS financing_id,loan.stage AS financing_stage FROM supplier_quote_requests q
        JOIN parts p ON p.id=q.part_id LEFT JOIN equipment_loans loan ON loan.supplier_quote_id=q.id AND loan.org_id=q.org_id WHERE q.org_id=? ORDER BY q.id DESC LIMIT 100`,[req.user.org_id]),
    ]);
    const cart=await Promise.all(items.map(async row=>{
      const dest={postal:row.postal_code,quantity:row.quantity,service:row.service,accessorials:row.accessorials,modelId:row.model_id,serial:row.serial_number};
      const result=await compare(row.part_id,dest,false);
      return {...row,offer:result.offers.find(offer=>offer.id===row.offer_id)};
    }));
    res.page('Supplier cart',view.cartPage(req.user,cart,requests));
  });
  app.post('/workspace/supplier-cart',protectedWrite,buyerWrite,async(req,res)=>{
    const line=idOf(req.body.line);
    if(!line) return res.sendStatus(422);
    await query('DELETE FROM dropship_cart_lines WHERE org_id=? AND id=?',[req.user.org_id,line]);
    res.redirect(303,'/workspace/supplier-cart');
  });
}
