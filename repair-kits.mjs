import { query, transaction } from './db.mjs';
import { dateOnly, todayDate } from './fleet.mjs';
import { saveCatalogRecord } from './catalog-admin.mjs';
import * as view from './repair-kit-views.mjs';

export const kitPath='/catalog/repair-kits';
export const vendorPath='/catalog/vendors';
export const salesPath='/catalog/model-sales';
export const vendorTypes={
  manufactures_parts:'Manufactures parts',assembles_kits:'Assembles kits',sells_parts:'Sells parts',sells_kits:'Sells kits',
};
const allowed=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
const id=value=>typeof value==='string'&&/^[1-9]\d{0,9}$/.test(value)&&Number(value)<=2147483647?Number(value):null;
const invalid=message=>Object.assign(new Error(message),{validation:true});
function string(body,key,max,required=false){
  const value=typeof body[key]==='string'?body[key].trim():'';
  if ((required&&!value)||value.length>max) throw invalid('Check '+key.replaceAll('_',' ')+'.');
  return value||null;
}
function number(body,key,max,{min=0,required=false,decimal=false}={}){
  const value=body[key];
  if (value==='' || value===undefined) {
    if (required) throw invalid('Enter '+key.replaceAll('_',' ')+'.');
    return null;
  }
  if(typeof value!=='string'||!(decimal?/^\d+(?:\.\d{1,2})?$/:/^\d+$/).test(value) || Number(value)<min || Number(value)>max){
    throw invalid('Check '+key.replaceAll('_',' ')+'.');
  }
  return decimal?value:Number(value);
}
function date(body,key,required=false){
  const value=string(body,key,10,required);
  if(value && (!dateOnly(value)||value>todayDate())) throw invalid('Use a valid date on or before today for '+key.replaceAll('_',' ')+'.');
  return value;
}
function url(body,key,required=false){
  const value=string(body,key,700,required);
  if(!value) return null;
  const parsed=URL.parse(value);
  if(!parsed || parsed.protocol!=='https:' || parsed.username || parsed.password || parsed.href.length>700) throw invalid('Enter a valid HTTPS link.');
  return parsed.href;
}
async function modelRecord(key,db){
  const [record]=await query(`SELECT m.id,m.slug,m.model_number,m.name,b.name AS brand FROM models m
    JOIN series s ON s.id=m.series_id JOIN brands b ON b.id=s.brand_id WHERE m.id=?`,[key],db);
  return record;
}
const vendorList=()=>query('SELECT * FROM catalog_vendors ORDER BY active DESC,name,id');
const modelList=()=>query(`SELECT m.id,m.model_number,b.name AS brand FROM models m JOIN series s ON s.id=m.series_id
  JOIN brands b ON b.id=s.brand_id WHERE m.published=1 ORDER BY b.name,m.model_number,m.id`);
const verifiedComponent=async(model,part,db)=>(await query(`SELECT f.id FROM fitments f JOIN parts p ON p.id=f.part_id
  WHERE f.model_id=? AND f.part_id=? AND f.verified=1 AND p.published=1 AND p.is_kit=0 LIMIT 1`,[model,part],db)).length>0;
const wearTypes=new Set(['belt','bearing','bearing kit','gasket','seal','shock absorber','idler pulley','roller','o-ring']);
export function assessFitment(components, rows){
  const groups=Map.groupBy(rows,row=>row.part_id);
  const missing=components.filter(part=>!groups.has(part.part_id));
  const restricted=components.filter(part=>groups.has(part.part_id) && groups.get(part.part_id)
    .every(fit=>fit.serial_from || fit.application_note));
  return {complete:components.length>0 && missing.length===0,missing,restricted};
}
export function impact(target,sales,fitment){
  if (!fitment.complete || target.coverage_low==null||target.coverage_high==null) return null;
  const low=target.basis==='sales'?sales?.units_sold:target.units_low;
  const high=target.basis==='sales'?sales?.units_sold:target.units_high;
  if (low==null || high==null) return null;
  const fits={low:Math.floor(low*Number(target.coverage_low)/100),high:Math.ceil(high*Number(target.coverage_high)/100)};
  const outOfWarranty=target.warranty_low==null || target.warranty_high==null?null:{
    low:Math.floor(fits.low*Number(target.warranty_low)/100),high:Math.ceil(fits.high*Number(target.warranty_high)/100),
  };
  return {...fits,outOfWarranty};
}
export function componentCosts(components,quotes,batchSize=1){
  const cents=value=>{const [whole,fraction='']=String(value).split('.');return BigInt(whole+fraction.padEnd(2,'0'));};
  const lines=components.map(part=>{
    const candidates=quotes.filter(row=>row.part_id===part.part_id && row.active);
    const newest=[...Map.groupBy(candidates,row=>row.vendor_id).values()].map(rows=>rows[0]);
    const eligible=newest.filter(row=>!row.min_order||row.min_order<=part.quantity*batchSize);
    const best=eligible.reduce((min,row)=>!min||Number(row.unit_cost)<Number(min.unit_cost)?row:min,null);
    return {...part,best};
  });
  const known=lines.reduce((sum,row)=>row.best?sum+cents(row.best.unit_cost)*BigInt(row.quantity):sum,0n);
  return {lines,known:Number(known)/100,missing:lines.filter(row=>!row.best).length};
}
async function kitDetails(key,selected){
  const [kit]=await query(`SELECT p.*,b.name AS brand FROM parts p JOIN brands b ON b.id=p.brand_id WHERE p.id=? AND p.is_kit=1`,[key]);
  if(!kit) return null;
  const [components,targets,quotes,competitors,vendors,models,plans]=await Promise.all([
    query(`SELECT k.part_id,k.quantity,p.part_number,p.name,b.name AS brand
      FROM catalog_kit_components k JOIN parts p ON p.id=k.part_id JOIN brands b ON b.id=p.brand_id WHERE k.kit_id=? ORDER BY p.name`,[key]),
    query(`SELECT t.*,m.model_number,b.name AS brand FROM repair_kit_targets t JOIN models m ON m.id=t.model_id
      JOIN series s ON s.id=m.series_id JOIN brands b ON b.id=s.brand_id WHERE kit_id=? ORDER BY b.name,m.model_number`,[key]),
    query(`SELECT q.*,v.name AS vendor,v.active,p.name AS part_name FROM repair_kit_quotes q JOIN catalog_vendors v ON v.id=q.vendor_id
      LEFT JOIN parts p ON p.id=q.part_id WHERE q.kit_id=? ORDER BY q.observed_on DESC,q.id DESC`,[key]),
    query('SELECT * FROM repair_kit_competitors WHERE kit_id=? ORDER BY observed_on DESC,id DESC',[key]),vendorList(),modelList(),query('SELECT batch_size FROM repair_kit_plans WHERE kit_id=?',[key]),
  ]);
  const current=selected??targets[0]?.model_id;
  const ids=[...new Set([...targets.map(row=>row.model_id),...(current?[current]:[])])];
  const [verified,sales]=ids.length?await Promise.all([
    query(`SELECT f.model_id,f.part_id,f.quantity,f.serial_from,f.serial_to,f.application_note,f.part_system,p.name,p.part_type,p.part_number,b.name AS brand
      FROM fitments f JOIN parts p ON p.id=f.part_id JOIN brands b ON b.id=p.brand_id
      WHERE f.model_id IN (${ids.map(()=>'?').join(',')}) AND f.verified=1 AND p.published=1 AND p.is_kit=0
      ORDER BY f.part_system,p.name,f.id`,ids),
    query(`SELECT * FROM model_sales_volume WHERE model_id IN (${ids.map(()=>'?').join(',')})`,ids),
  ]):[[],[]];
  const byModel=Map.groupBy(verified,row=>row.model_id);
  const selectedRows=byModel.get(current)||[];
  const candidates=[...Map.groupBy(selectedRows,row=>row.part_id).values()].map(rows=>{
    const first=rows[0];
    const quantities=new Set(rows.map(row=>row.quantity));
    return {...first,quantity:quantities.size===1?first.quantity:null,
      restricted:rows.every(row=>row.serial_from || row.application_note),suggested:wearTypes.has(first.part_type?.toLowerCase())};
  }).sort((a,b)=>Number(b.suggested)-Number(a.suggested)||a.name.localeCompare(b.name));
  const batchSize=plans[0]?.batch_size || 1;
  const costs=componentCosts(components,quotes,batchSize);
  const markets=targets.map(target=>{
    const fitment=assessFitment(components,byModel.get(target.model_id)||[]);
    const volume=sales.find(row=>row.model_id===target.model_id);
    return {target,fitment,volume,impact:impact(target,volume,fitment)};
  });
  return {kit,components,markets,quotes,competitors,vendors,models,current,candidates,costs,batchSize};
}

async function changeKit(key,body,db){
  const [kit]=await query('SELECT id FROM parts WHERE id=? AND is_kit=1 FOR UPDATE',[key],db);
  if(!kit) throw invalid('Repair kit not found.');
  const model=id(body.model);
  const part=id(body.part);
  switch(body.action){
    case 'batch': {
      const size=number(body,'batch_size',100000,{min:1,required:true});
      await query('INSERT INTO repair_kit_plans(kit_id,batch_size) VALUES (?,?) ON DUPLICATE KEY UPDATE batch_size=VALUES(batch_size)',[key,size],db);
      break;
    }
    case 'component': {
      const [existing]=await query('SELECT quantity FROM catalog_kit_components WHERE kit_id=? AND part_id=?',[key,part],db);
      if(!part || (!existing && (!model || !(await verifiedComponent(model,part,db))))) {
        throw invalid('Choose a verified component for the selected model.');
      }
      const [component]=await query('SELECT is_kit FROM parts WHERE id=? FOR UPDATE',[part],db);
      if(!component || component.is_kit || part===key) throw invalid('Choose an individual catalog part.');
      const quantity=number(body,'quantity',65535,{required:true,min:1});
      await query(`INSERT INTO catalog_kit_components(kit_id,part_id,quantity) VALUES (?,?,?)
        ON DUPLICATE KEY UPDATE quantity=VALUES(quantity)`,[key,part,quantity],db);
      if(model) await query('INSERT IGNORE INTO repair_kit_targets(kit_id,model_id) VALUES (?,?)',[key,model],db);
      break;
    }
    case 'remove':
      if(!part) throw invalid('Choose a component.');
      await query('DELETE FROM catalog_kit_components WHERE kit_id=? AND part_id=?',[key,part],db);
      break;
    case 'market': {
      if(!model || !(await modelRecord(model,db))) throw invalid('Choose a catalog model.');
      if(body.basis!=='installed' && body.basis!=='sales') throw invalid('Choose a market basis.');
      const usingSales=body.basis==='sales';
      const low=usingSales?null:number(body,'units_low',4294967295,{required:true});
      const high=usingSales?null:number(body,'units_high',4294967295,{required:true});
      const shareLow=number(body,'coverage_low',100,{required:true,decimal:true});
      const shareHigh=number(body,'coverage_high',100,{required:true,decimal:true});
      if((!usingSales&&high<low) || Number(shareHigh)<Number(shareLow)) throw invalid('Set high estimates at or above low estimates.');
      const warrantyLow=number(body,'warranty_low',100,{decimal:true}),warrantyHigh=number(body,'warranty_high',100,{decimal:true});
      if((warrantyLow===null)!==(warrantyHigh===null) || (warrantyLow!==null && Number(warrantyHigh)<Number(warrantyLow))){
        throw invalid('Enter both out-of-warranty percentages in low-to-high order, or leave both blank.');
      }
      const [sales]=usingSales?await query('SELECT * FROM model_sales_volume WHERE model_id=?',[model],db):[];
      if(usingSales && !sales) throw invalid('Record units sold for this model before using sales as the basis.');
      await query(`INSERT INTO repair_kit_targets(kit_id,model_id,market,as_of,units_low,units_high,coverage_low,coverage_high,basis,evidence,warranty_low,warranty_high)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE market=VALUES(market),as_of=VALUES(as_of),units_low=VALUES(units_low),
        units_high=VALUES(units_high),coverage_low=VALUES(coverage_low),coverage_high=VALUES(coverage_high),basis=VALUES(basis),evidence=VALUES(evidence),warranty_low=VALUES(warranty_low),warranty_high=VALUES(warranty_high)`,
        [key,model,usingSales?sales.region:string(body,'market',120,true),usingSales?sales.period_to:date(body,'as_of',true),
          low,high,shareLow,shareHigh,body.basis,string(body,'evidence',700,true),warrantyLow,warrantyHigh],db);
      break;
    }
    case 'quote': {
      const vendor=id(body.vendor);
      const [record]=await query('SELECT active FROM catalog_vendors WHERE id=?',[vendor],db);
      if(!record?.active) throw invalid('Choose an active vendor.');
      if(body.part && (!part || !(await query('SELECT part_id FROM catalog_kit_components WHERE kit_id=? AND part_id=?',[key,part],db)).length)){
        throw invalid('Choose an installed component or an assembled-kit quote.');
      }
      await query(`INSERT INTO repair_kit_quotes(kit_id,part_id,vendor_id,unit_cost,min_order,lead_days,observed_on,evidence)
        VALUES (?,?,?,?,?,?,?,?)`,[key,part,vendor,number(body,'unit_cost',99999999999.99,{decimal:true,required:true}),
        number(body,'min_order',4294967295,{min:1}),number(body,'lead_days',65535),date(body,'observed_on',true),string(body,'evidence',700)],db);
      break;
    }
    case 'competitor':
      await query(`INSERT INTO repair_kit_competitors(kit_id,seller,product,amount,observed_on,url) VALUES (?,?,?,?,?,?)`,
        [key,string(body,'seller',150,true),string(body,'product',150,true),number(body,'amount',99999999999.99,{decimal:true,required:true}),
          date(body,'observed_on',true),url(body,'url',true)],db);
      break;
    default: throw invalid('Choose a kit action.');
  }
}

function failure(error,res,back){
  const message=error.validation?error.message:
    error.code==='ER_DUP_ENTRY'?'This name or part number is already in use.':
    error.code==='ER_NO_REFERENCED_ROW_2'?'A selected catalog record no longer exists.':null;
  if(!message) throw error;
  return res.status(422).page('Check kit details',view.errorPage(message,back));
}
export async function saveKitVendor(body,key=null,db) {
  const capabilities=[...new Set([body.capability].flat())].filter(value=>Object.hasOwn(vendorTypes,value));
  if(!capabilities.length) throw invalid('Choose at least one supplier capability.');
  const email=string(body,'email',254);
  if(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('Enter a valid contact email.');
  const values=[string(body,'name',150,true),capabilities.join(','),url(body,'website'),
    string(body,'contact_name',150),email,string(body,'phone',50),string(body,'region',120),
    string(body,'notes',5000)||'',body.active==='1'];
  if(key){
    const result=await query(`UPDATE catalog_vendors SET name=?,capabilities=?,website=?,contact_name=?,email=?,phone=?,region=?,notes=?,active=? WHERE id=?`,[...values,key],db);
    if(!result.affectedRows) throw invalid('Vendor not found.');
    return key;
  }
  const result=await query(`INSERT INTO catalog_vendors(name,capabilities,website,contact_name,email,phone,region,notes,active) VALUES (?,?,?,?,?,?,?,?,?)`,values,db);
  return result.insertId;
}

export function registerRepairKits(app,privatePage,protectedWrite){
  app.get(kitPath,privatePage,allowed,async(req,res)=>{
    const [kits,brands]=await Promise.all([
      query(`SELECT p.id,p.name,p.part_number,p.published,b.name AS brand,COUNT(k.part_id) AS component_count
        FROM parts p JOIN brands b ON b.id=p.brand_id LEFT JOIN catalog_kit_components k ON k.kit_id=p.id
        WHERE p.is_kit=1 GROUP BY p.id,p.name,p.part_number,p.published,b.name ORDER BY p.name,p.id`),
      query('SELECT id,name FROM brands ORDER BY name'),
    ]);
    res.page('Repair Kit Builder',view.kitList(req.user,kits,brands,id(req.query.model)));
  });
  app.post(kitPath,protectedWrite,allowed,async(req,res)=>{
    const model=id(req.body.model);
    try{
      const key=await transaction(async db=>{
        if(model && !(await modelRecord(model,db))) throw invalid('Choose a catalog model.');
        const kitId=await saveCatalogRecord('parts',null,{brand_id:req.body.brand_id,part_number:req.body.part_number,
          name:req.body.name,description:req.body.description,source:req.body.source,is_kit:'1',part_type:'Repair kit'},db);
        if(model) await query('INSERT INTO repair_kit_targets(kit_id,model_id) VALUES (?,?)',[kitId,model],db);
        return kitId;
      });
      res.redirect(303,kitPath+'/'+key+(model?'?model='+model:''));
    }catch(error){failure(error,res,kitPath);}
  });
  app.get(kitPath+'/:id',privatePage,allowed,async(req,res)=>{
    const key=id(req.params.id);
    const data=key?await kitDetails(key,id(req.query.model)):null;
    if(!data) return res.sendStatus(404);
    res.page('Repair kit · '+data.kit.name,view.kitEditor(req.user,data,todayDate()));
  });
  app.post(kitPath+'/:id',protectedWrite,allowed,async(req,res)=>{
    const key=id(req.params.id);
    if(!key) return res.sendStatus(404);
    const model=id(req.body.model);
    const back=kitPath+'/'+key+(model?'?model='+model:'');
    try{
      await transaction(db=>changeKit(key,req.body,db));
      const section={batch:'components',market:'market',quote:'quotes',competitor:'competitors',component:'components',remove:'components'}[req.body.action];
      res.redirect(303,back+'#'+section);
    }catch(error){failure(error,res,back);}
  });
  app.get(vendorPath,privatePage,allowed,async(req,res)=>{
    res.page('Kit vendors',view.vendorDirectory(req.user,await vendorList(),null));
  });
  app.get(vendorPath+'/:id',privatePage,allowed,async(req,res)=>{
    const key=id(req.params.id);
    const rows=await vendorList(),vendor=rows.find(row=>row.id===key);
    if(!vendor) return res.sendStatus(404);
    res.page('Edit kit vendor',view.vendorDirectory(req.user,rows,vendor));
  });
  app.post(vendorPath,protectedWrite,allowed,async(req,res)=>{
    const key=id(req.body.id);
    const back=vendorPath+(key?'/'+key:'');
    try{
      await saveKitVendor(req.body,key);
      res.redirect(303,vendorPath);
    }catch(error){failure(error,res,back);}
  });
  app.get(salesPath+'/:id',privatePage,allowed,async(req,res)=>{
    const model=await modelRecord(id(req.params.id));
    if(!model) return res.sendStatus(404);
    const [volume]=await query('SELECT * FROM model_sales_volume WHERE model_id=?',[model.id]);
    res.page('Model sales volume',view.salesEditor(req.user,model,volume,id(req.query.kit)));
  });
  app.post(salesPath+'/:id',protectedWrite,allowed,async(req,res)=>{
    const model=await modelRecord(id(req.params.id));
    if(!model) return res.sendStatus(404);
    const back=salesPath+'/'+model.id;
    try{
      const start=date(req.body,'period_from',true),end=date(req.body,'period_to',true);
      if(end<start) throw invalid('The reporting period end must be on or after its start.');
      await query(`INSERT INTO model_sales_volume(model_id,units_sold,region,period_from,period_to,evidence,estimated)
        VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE units_sold=VALUES(units_sold),region=VALUES(region),period_from=VALUES(period_from),
        period_to=VALUES(period_to),evidence=VALUES(evidence),estimated=VALUES(estimated)`,
        [model.id,number(req.body,'units_sold',4294967295,{required:true}),'Worldwide',
          start,end,string(req.body,'evidence',700,true),req.body.estimated==='1']);
      const kit=id(req.body.kit);
      res.redirect(303,kit?kitPath+'/'+kit+'?model='+model.id+'#market':back);
    }catch(error){failure(error,res,back);}
  });
}
