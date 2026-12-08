import { query, transaction } from './db.mjs';
import { validation, idOf, text, integer, money, https, destination, fresh } from './dropship.mjs';
import { dateOnly } from './fleet.mjs';

const timestamp=(value,label)=>{
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)||!Number.isFinite(Date.parse(value))||
     new Date(value).toISOString()!==value.replace('Z','.000Z')) throw validation('Enter '+label+' as an ISO UTC timestamp.');
  return value.replace('T',' ').slice(0,-1);
};
const fields=value=>Object.fromEntries(Object.entries(value||{}).map(([key,val])=>[key,val==null?'':String(val)]));
const coordinate=(body,key,limit)=>{
  const value=text(body,key,12);
  if(value!==null&&(!/^-?\d{1,3}(?:\.\d{1,6})?$/.test(value)||Math.abs(Number(value))>limit)) throw validation('Check warehouse coordinate.');
  return value;
};
export async function saveWarehouse(vendor,body,db){
  const lat=coordinate(body,'latitude',90),lon=coordinate(body,'longitude',180);
  if((lat===null)!==(lon===null)) throw validation('Provide both warehouse coordinates or leave them blank.');
  const zipcode=text(body,'postal_code',5);
  if(zipcode&&!/^\d{5}$/.test(zipcode)) throw validation('Enter a warehouse ZIP.');
  const result=await query(`INSERT INTO supplier_warehouses(vendor_id,warehouse_code,postal_code,latitude,longitude,evidence_url)
    VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),postal_code=VALUES(postal_code),latitude=VALUES(latitude),longitude=VALUES(longitude),evidence_url=VALUES(evidence_url)`,
    [vendor,text(body,'warehouse_code',100,true),zipcode,lat,lon,https(body,'evidence_url',true)],db);
  return result.insertId;
}
export async function saveOffer(vendor,part,raw,db){
  const body=fields(raw);
  const sku=text(body,'supplier_sku',120,true);
  const warehouse=idOf(body.warehouse_id);
  if(body.warehouse_id&&(!warehouse||!(await query('SELECT id FROM supplier_warehouses WHERE id=? AND vendor_id=?',[warehouse,vendor],db)).length)){
    throw validation('The selected fulfillment warehouse must belong to this supplier.');
  }
  const service=['parcel','pallet','unknown'].includes(body.service)?body.service:'unknown';
  const checked=body.checked_at?timestamp(body.checked_at,'last checked time'):null;
  if(checked&&!fresh(checked,Infinity)) throw validation('Stock observation cannot be in the future.');
  const stock=integer(body,'stock_qty',0,4294967295),handling=integer(body,'handling_days',0,365);
  if((stock!==null||handling!==null)&&!checked) throw validation('Provide the stock observation timestamp.');
  // Admin price and merchandising fields are maintained separately from supplier feeds.
  const [previous]=await query('SELECT * FROM supplier_offers WHERE part_id=? AND vendor_id=? AND supplier_sku=? FOR UPDATE',[part,vendor,sku],db);
  if(previous?.checked_at&&checked&&previous.checked_at>checked) throw validation('The supplier observation is older than the stored observation.');
  const values=[warehouse,money(body,'dealer_cost'),stock,handling,checked,service];
  if(body.imported==='1'){
    if(previous){
      await query(`UPDATE supplier_offers SET warehouse_id=?,dealer_cost=?,stock_qty=?,handling_days=?,checked_at=?,service=? WHERE id=?`,[...values,previous.id],db);
      return previous.id;
    }
    const created=await query(`INSERT INTO supplier_offers(part_id,vendor_id,supplier_sku,warehouse_id,dealer_cost,stock_qty,handling_days,checked_at,service)
      VALUES (?,?,?,?,?,?,?,?,?)`,[part,vendor,sku,...values],db);
    return created.insertId;
  }
  const publicFields=[money(body,'customer_price'),money(body,'reference_price'),https(body,'reference_url',false,1500),body.enabled==='1'];
  const saved=await query(`INSERT INTO supplier_offers(part_id,vendor_id,supplier_sku,warehouse_id,dealer_cost,stock_qty,handling_days,checked_at,service,
    customer_price,reference_price,reference_url,enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),warehouse_id=VALUES(warehouse_id),dealer_cost=VALUES(dealer_cost),stock_qty=VALUES(stock_qty),
    handling_days=VALUES(handling_days),checked_at=VALUES(checked_at),service=VALUES(service),customer_price=VALUES(customer_price),
    reference_price=VALUES(reference_price),reference_url=VALUES(reference_url),enabled=VALUES(enabled)`,[part,vendor,sku,...values,...publicFields],db);
  return saved.insertId;
}
export async function saveFreight(offer,raw,db){
  const body=fields(raw), dest=destination(body);
  const [record]=await query('SELECT warehouse_id,service FROM supplier_offers WHERE id=? FOR UPDATE',[offer],db);
  if(!record?.warehouse_id||record.service!==dest.service|| (body.warehouse_id&&idOf(body.warehouse_id)!==record.warehouse_id)) {
    throw validation('Freight must match the offer’s actual fulfillment warehouse and service.');
  }
  const checked=timestamp(body.checked_at,'quote checked time'), expires=timestamp(body.expires_at,'quote expiration');
  const from=body.arrival_from?dateOnly(body.arrival_from):null, to=body.arrival_to?dateOnly(body.arrival_to):null;
  if(!fresh(checked,Infinity)||expires<=checked||Boolean(from)!==Boolean(to)||from>to ||
    (body.arrival_from&&!from)||(body.arrival_to&&!to)) throw validation('Check the freight quote timestamps and arrival dates.');
  await query(`INSERT INTO supplier_freight_quotes(offer_id,warehouse_id,postal_code,quantity,service,accessorials,
    freight,arrival_from,arrival_to,checked_at,expires_at,quotation_ref) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [offer,record.warehouse_id,dest.postal,dest.quantity,dest.service,dest.accessorials,money(body,'freight'),from,to,checked,expires,text(body,'quotation_ref',150,true)],db);
}
export async function ingestSupplier(vendor,envelope){
  if(!envelope||!Array.isArray(envelope.offers)||envelope.offers.length>1000 || (envelope.events!==undefined && (!Array.isArray(envelope.events)||envelope.events.length>1000))) throw validation('Supply up to 1,000 normalized offers.');
  return transaction(async db=>{
    const [connection]=await query('SELECT transport FROM supplier_connections WHERE vendor_id=? FOR UPDATE',[vendor],db);
    if(!connection||!['feed','edi'].includes(connection.transport)) throw validation('Enable a feed or EDI intake for this supplier first.');
    for(const row of envelope.offers){
      const [part]=await query(`SELECT p.part_number FROM dropship_products d JOIN parts p ON p.id=d.part_id WHERE d.part_id=?`,[idOf(String(row?.part_id))],db);
      if(!part||part.part_number!==row.oem_number) throw validation('Each imported row must match the mapped catalog part and OEM number.');
      if((row.fitment_claims!==undefined && (!Array.isArray(row.fitment_claims)||row.fitment_claims.length>100)) ||
         (row.freight_quotes!==undefined && (!Array.isArray(row.freight_quotes)||row.freight_quotes.length>100))) throw validation('Check normalized fitment and freight entries.');
      const warehouse=row.warehouse?await saveWarehouse(vendor,fields(row.warehouse),db):null;
      const offerId=await saveOffer(vendor,row.part_id,{...row,warehouse_id:warehouse,imported:1},db);
      for(const fitment of row.fitment_claims||[]){
        await query(`INSERT INTO supplier_fitment_claims(offer_id,model_id,reference) VALUES (?,?,?)
          ON DUPLICATE KEY UPDATE reference=VALUES(reference),recorded_at=CURRENT_TIMESTAMP`,[offerId,idOf(String(fitment.model_id)),text(fitment,'reference',700,true)],db);
      }
      for(const quote of row.freight_quotes||[]) await saveFreight(offerId,quote,db);
    }
    // Import order events only against matching sandbox vendor references.
    for(const event of envelope.events||[]){
      const ref=text(event,'vendor_reference',150,true);
      const tracking=text(event,'tracking',150),returns=text(event,'return_reference',150);
      const key=text(event,'request_key',64);
      if(key&&!/^[a-f0-9]{64}$/.test(key)) throw validation('Invalid acknowledgment request key.');
      const status=event.status;
      const previous={acknowledged:['needs_reconcile','acknowledged'],shipped:['acknowledged','shipped'],
        return_requested:['shipped','return_requested'],returned:['return_requested','returned']}[status];
      if(!Array.isArray(previous)|| (status==='shipped'&&!tracking)||(status.startsWith('return')&&!returns)) throw validation('Unsupported order event.');
      const result=await query(`UPDATE supplier_orders SET status=?,tracking=COALESCE(?,tracking),return_reference=COALESCE(?,return_reference),
        vendor_reference=COALESCE(vendor_reference,?)
        WHERE vendor_id=? AND mode='sandbox' AND status IN (?,?) AND
        (vendor_reference=? OR (?='acknowledged' AND request_key=? AND vendor_reference IS NULL))`,
        [status,tracking,returns,ref,vendor,...previous,ref,status,key],db);
      if(!result.affectedRows) throw validation('A supplier event did not match a sandbox order.');
    }
    return envelope.offers.length;
  });
}
