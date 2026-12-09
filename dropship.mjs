import { createHash } from 'node:crypto';
import { query, transaction } from './db.mjs';
import { appliesToSerial } from './catalog.mjs';

export const categories={drum:'Drums',motor:'Motors',heating_element:'Heating elements',blower_assembly:'Blower assemblies',supply:'Supplies',replacement_part:'Other replacement parts'};
export const maxStockAge=6*60*60*1000;
export const idOf=value=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value)&&Number(value)<=2147483647?Number(value):null;
export const validation=message=>Object.assign(new Error(message),{validation:true});
export const vendorProfilePath='/catalog/suppliers';
const iso=value=>typeof value==='string'?Date.parse(value.includes('T')?value:value.replace(' ','T')+'Z'):NaN;
export const fresh=(value,age,now=Date.now())=>Number.isFinite(iso(value))&&iso(value)<=now&&now-iso(value)<=age;
const digest=value=>createHash('sha256').update(value).digest('hex');
export const cents=value=>value===null||value===undefined?null:Math.round(Number(value)*100);
export function straightLineMiles(origin,destination){
  if ([origin?.latitude,origin?.longitude,destination?.latitude,destination?.longitude].some(value=>value==null||value===''||!Number.isFinite(Number(value)))) return null;
  const rad=x=>Number(x)*Math.PI/180;
  const a=rad(origin.latitude),b=rad(destination.latitude);
  const d=Math.sin((b-a)/2)**2+Math.cos(a)*Math.cos(b)*Math.sin((rad(destination.longitude)-rad(origin.longitude))/2)**2;
  return Math.round(3958.76*2*Math.asin(Math.sqrt(Math.min(1,d))));
}
export function text(body,key,max,required=false){
  const value=typeof body[key]==='string'?body[key].trim():'';
  if((required&&!value)||value.length>max) throw validation('Check '+key.replaceAll('_',' ')+'.');
  return value||null;
}
export function integer(body,key,min,max,required=false){
  const value=text(body,key,12,required);
  if(value===null) return null;
  if(!/^\d+$/.test(value)||Number(value)<min||Number(value)>max) throw validation('Check '+key.replaceAll('_',' ')+'.');
  return Number(value);
}
export function money(body,key){
  const value=text(body,key,15);
  if(value!==null&&!/^\d{1,11}(?:\.\d{1,2})?$/.test(value)) throw validation('Check '+key.replaceAll('_',' ')+'.');
  return value;
}
export function https(body,key,required=false,max=700){
  const value=text(body,key,max,required);
  if(!value) return null;
  const parsed=URL.parse(value);
  if(!parsed||parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.href.length>max) throw validation('Use a valid HTTPS reference.');
  return parsed.href;
}
export function destination(body){
  const postal=text(body,'postal',5,true),quantity=integer(body,'quantity',1,999,true);
  const service=body.service;
  const accessorials=['liftgate','appointment','dock'].map(name=>body[name]==='1'?'1':'0').join('');
  if(!/^\d{5}$/.test(postal)||!['parcel','pallet'].includes(service)) throw validation('Enter a US ZIP and select parcel or pallet freight.');
  if ((service==='parcel'&&accessorials!=='000') || (accessorials[0]==='1'&&accessorials[2]==='1')) {
    throw validation('Freight options apply to pallet shipments. Select either liftgate or a receiving dock.');
  }
  const modelId=idOf(body.model);
  const serial=text(body,'serial',64);
  if(serial&&!/^[A-Za-z0-9 .\/-]+$/.test(serial)) throw validation('Check the serial number.');
  return {postal,quantity,service,accessorials,modelId,serial};
}
export async function checkFitment(partId,dest,db){
  if(!dest.modelId) return {confirmed:false,note:'Select a catalog model to check fitment.'};
  const rows=await query(`SELECT f.serial_from,f.serial_to,f.application_note FROM fitments f JOIN models m ON m.id=f.model_id
    WHERE f.part_id=? AND f.model_id=? AND f.verified=1 AND m.published=1`,[partId,dest.modelId],db);
  const match=rows.filter(row=>appliesToSerial(row,dest.serial));
  if(match.some(row=>!row.application_note)) return {confirmed:true,note:'Verified model and serial fitment'};
  if(match.length) return {confirmed:false,note:match[0].application_note};
  return {confirmed:false,note:rows.length?'Enter a matching serial number or request a fitment quote.':'No verified fitment for this catalog model.'};
}
export function comparisonRow(row,dest,freight,location,fitment,admin=false,now=Date.now()){
  const validStock=fresh(row.checked_at,maxStockAge,now);
  const stock=!validStock||row.stock_qty==null?'Unknown':row.stock_qty>=dest.quantity?'In stock':row.stock_qty===0?'Out of stock':'Insufficient quantity';
  const warehouseMatches=row.warehouse_id!=null&&freight?.warehouse_id===row.warehouse_id;
  const quoteValid=warehouseMatches && iso(freight.expires_at)>now && fresh(freight.checked_at,maxStockAge,now) &&
    row.service===dest.service && freight.service===dest.service && freight.postal_code===dest.postal &&
    freight.quantity===dest.quantity && freight.accessorials===dest.accessorials;
  const price=validStock?cents(row.customer_price):null;
  const shipping=quoteValid?cents(freight.freight):null;
  const arrival=quoteValid&&freight.arrival_from&&freight.arrival_to&&Date.parse(freight.arrival_to+'T23:59:59Z')>=now
    ? [freight.arrival_from,freight.arrival_to] : null;
  const delivered=price===null||shipping===null?null:price*dest.quantity+shipping;
  const total=Number.isSafeInteger(delivered)?delivered:null;
  const handling=validStock&&row.handling_days!=null?row.handling_days:null;
  const canCart=Boolean(row.enabled&&row.product_enabled&&row.part_published&&row.customer_name&&fitment.confirmed&&
    stock==='In stock'&&total!==null&&arrival&&handling!==null);
  const item={id:row.id,label:row.customer_name||(admin?row.vendor_name:'Supplier offer'),stock,handling,arrival,price,shipping,total,canCart,
    checked:row.checked_at,stale:Boolean(row.checked_at&&!validStock),distance:validStock&&row.warehouse_id?straightLineMiles(row,location):null,
    service:row.service};
  if(admin) Object.assign(item,{reference:cents(row.reference_price),referenceUrl:row.reference_url,referenceChecked:row.reference_checked_on,sku:row.supplier_sku,dealer:cents(row.dealer_cost)});
  return item;
}
export async function compare(partId,dest,admin=false,db){
  const [rows,freight,locations,fitment]=await Promise.all([
    query(`SELECT o.*,p.published AS part_published,d.enabled AS product_enabled,v.name AS vendor_name,c.customer_name,
      w.latitude,w.longitude FROM supplier_offers o JOIN dropship_products d ON d.part_id=o.part_id
      JOIN parts p ON p.id=d.part_id JOIN supplier_connections c ON c.vendor_id=o.vendor_id
      JOIN catalog_vendors v ON v.id=o.vendor_id LEFT JOIN supplier_warehouses w ON w.id=o.warehouse_id AND w.vendor_id=o.vendor_id
      WHERE o.part_id=? AND (? OR (o.enabled=1 AND d.enabled=1 AND p.published=1 AND c.customer_name IS NOT NULL AND v.active=1))
      ORDER BY o.id`,[partId,admin],db),
    query(`SELECT f.* FROM supplier_freight_quotes f JOIN supplier_offers o ON o.id=f.offer_id AND o.warehouse_id=f.warehouse_id
      WHERE o.part_id=? AND f.postal_code=? AND f.quantity=? AND f.service=? AND f.accessorials=?
      ORDER BY f.checked_at DESC,f.id DESC`,[partId,dest.postal,dest.quantity,dest.service,dest.accessorials],db),
    query('SELECT * FROM dropship_zip_centroids WHERE postal_code=?',[dest.postal],db),
    checkFitment(partId,dest,db),
  ]);
  const latest=new Map();
  for(const quote of freight) if(!latest.has(quote.offer_id)) latest.set(quote.offer_id,quote);
  const offers=rows.map(row=>comparisonRow(row,dest,latest.get(row.id),locations[0],fitment,admin));
  offers.sort((a,b)=>(a.total??Infinity)-(b.total??Infinity) || a.id-b.id);
  return {fitment,offers};
}

export const supplierCapabilities={
  manual:['quote','tracking','returns'],
  feed:['catalog','fitment_claims','price_stock','freight'],
  edi:['catalog','fitment_claims','price_stock','freight','acknowledgments','tracking','returns'],
  api:[],
};
function signature(snapshot){
  return digest(JSON.stringify([snapshot.offerId,snapshot.postal,snapshot.quantity,snapshot.service,snapshot.accessorials,
    snapshot.price,snapshot.freight,snapshot.arrivalFrom,snapshot.arrivalTo,snapshot.warehouse,snapshot.stock]));
}
export const sandboxFixture={offerId:0,postal:'75860',quantity:1,service:'pallet',accessorials:'100',
  price:10000,freight:2500,warehouse:'SIMULATED',arrivalFrom:'2099-01-05',arrivalTo:'2099-01-07',stock:2};
export function fixtureAdapter(availability=()=>({...sandboxFixture})){
  const acknowledgments=new Map();
  return {
    environment:'sandbox',
    revalidate:async ()=>availability(),
    submit:async(key)=>{
      if(!acknowledgments.has(key)) acknowledgments.set(key,{reference:'SIM-'+key.slice(0,12),status:'acknowledged'});
      return acknowledgments.get(key);
    },
    acknowledge:async key=>acknowledgments.get(key)||null,
    tracking:async reference=>({tracking:'SIMTRACK-'+reference.slice(4),status:'shipped'}),
    returns:async reference=>({returnReference:'SIMRETURN-'+reference.slice(4),status:'return_requested'}),
  };
}

// No production adapter can reach a vendor order endpoint in this release.
export async function submitSandboxOrder({vendorId,requestKey,snapshot},adapter,dbOps){
  if(!/^[a-f0-9]{64}$/.test(requestKey)||!Number.isInteger(vendorId)) throw validation('Invalid sandbox order reference.');
  if(adapter.environment!=='sandbox') throw validation('Only sandbox orders are enabled.');
  const hash=signature(snapshot);
  const reserved=await dbOps.reserve({vendorId,requestKey,hash,snapshot});
  if(reserved.request_hash!==hash||reserved.vendor_id!==vendorId) throw validation('This order reference already has different details.');
  if(!reserved.created) return reserved;
  let checked;
  try { checked=await adapter.revalidate(snapshot); }
  catch { return dbOps.state(reserved.id,'needs_reconcile',null); }
  if(!checked||signature(checked)!==hash||checked.stock<checked.quantity||
     !Number.isSafeInteger(checked.price)||!Number.isSafeInteger(checked.freight)||
     !checked.arrivalFrom||!checked.arrivalTo||!checked.warehouse) {
    return dbOps.state(reserved.id,'needs_reconcile',null);
  }
  try {
    const ack=await adapter.submit(requestKey,checked);
    if(!ack?.reference) return dbOps.state(reserved.id,'needs_reconcile',null);
    return dbOps.state(reserved.id,'acknowledged',ack.reference);
  } catch { return dbOps.state(reserved.id,'needs_reconcile',null); }
}
export const orderStore={
  reserve:({vendorId,requestKey,hash,snapshot})=>transaction(async db=>{
    const result=await query(`INSERT IGNORE INTO supplier_orders(vendor_id,request_key,request_hash,status,snapshot)
      VALUES (?,?,?,'submitting',?)`,[vendorId,requestKey,hash,JSON.stringify(snapshot)],db);
    const [row]=await query('SELECT id,vendor_id,request_hash,status,vendor_reference FROM supplier_orders WHERE request_key=? FOR UPDATE',[requestKey],db);
    return {...row,created:result.affectedRows===1};
  }),
  state:async(id,status,reference)=>{
    await query("UPDATE supplier_orders SET status=?,vendor_reference=? WHERE id=? AND status='submitting'",[status,reference,id]);
    const [row]=await query('SELECT id,status,vendor_reference FROM supplier_orders WHERE id=?',[id]);
    return row;
  },
};
