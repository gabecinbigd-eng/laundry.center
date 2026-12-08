import { query, transaction } from './db.mjs';
import { model } from './catalog.mjs';
import { definitions, saveCatalogRecord, updateRelated } from './catalog-admin.mjs';
import { saveKitVendor, vendorPath, vendorTypes } from './repair-kits.mjs';

const integer = (max=2147483647) => ({type:'integer',minimum:1,maximum:max});
const text = (max=700) => ({type:'string',maxLength:max});
const bool = {type:'boolean'};
const object = (properties, required=[]) => ({type:'object',properties,required,additionalProperties:false});
const array = (items,maxItems) => ({type:'array',items,minItems:1,maxItems});
const image = object({image:text(),source:text(),label:text(160)},['image','label']);
const document = object({key:integer(),kind:text(80),source:text()},['kind','source']);
const risk = object({key:integer(),title:text(140),details:text(5000),source:text()},['title','details','source']);
const maintenance = object({previous:text(140),task:text(140),cadence:text(100),guidance:text(500),source:text()},['task','cadence','guidance','source']);
const fitment = object({key:integer(),system:text(100),quantity:integer(65535),
  serial_from:text(64),serial_to:text(64),note:text(255),source:text(),diagram:text(),verified:bool,kit_eligible:bool},[]);
const brandFields = object({id:integer(),name:text(120),description:text(4000),website:text(),manufacturer:text(160),logo_url:text()});
const seriesFields = object({id:integer(),category_id:integer(),name:text(120),description:text(4000),website:text(),picture_url:text(),documents:array(document,30)});
const modelFields = object({id:integer(),slug:text(140),model_number:text(120),name:text(160),summary:text(5000),
  attributes:{type:'object',additionalProperties:text(1000)},source:text(),published:bool,picture:image,
  documents:array(document,30),risks:array(risk,20),maintenance:array(maintenance,20)});
const partFields = object({id:integer(),brand_id:integer(),part_number:text(120),name:text(160),description:text(5000),
  part_type:text(80),source:text(),published:bool,picture:image,fitment});
const page = {after_id:integer(),limit:integer(100)};
const tool = (name,description,inputSchema,handler,write=false)=>({
  definition:{name,description,inputSchema,annotations:{readOnlyHint:!write,destructiveHint:write,openWorldHint:false}},handler,write,
});
const invalid = message => Object.assign(new Error(message),{validation:true});
const paginate = (rows,limit) => ({items:rows.slice(0,limit),next_after_id:rows.length>limit?rows[limit-1].id:null});

export const catalogInstructions = 'Use catalog_brands, catalog_series and catalog_models to resolve stable IDs. '+
  'Use catalog_model_parts to find part_id and fitment id. The add_edit tools create when id is omitted and patch when id is supplied. '+
  'For a new model supply series_id, slug, model_number, name and HTTPS source, and set published true only with verified evidence. '+
  'For a new part supply model_id, part_number, name, part_type and HTTPS source, with a fitment specifying system and its exact HTTPS reference. '+
  'Use bulk_submit_models (25 max) or bulk_submit_parts (100 max) for atomic editions. dry_run validates and rolls back. '+
  'Use add_kit_vendor to add a manufacturer, assembler, or supplier to the private kit vendor directory. Confirm the name and capabilities, omit unknown contact details, and use dry_run to validate a draft. '+
  'Use HTTPS manufacturer sources and retain serial, voltage and option distinctions. Do not mark fitment verified without exact evidence.';

async function listBrands({after_id=0,limit=75}){
  return paginate(await query(`SELECT b.id,b.name,b.description,b.manufacturer,b.logo_url,COALESCE(b.website,CASE WHEN bp.coverage='manufacturer' THEN src.url END) AS website,src.url AS reference_url,
    bp.coverage,COALESCE(s.series_count,0) AS series_count,COALESCE(m.model_count,0) AS model_count
    FROM brands b LEFT JOIN brand_profiles bp ON bp.brand_id=b.id LEFT JOIN sources src ON src.id=bp.source_id
    LEFT JOIN (SELECT brand_id,COUNT(DISTINCT name) AS series_count FROM series GROUP BY brand_id) s ON s.brand_id=b.id
    LEFT JOIN (SELECT se.brand_id,COUNT(*) AS model_count FROM models m JOIN series se ON se.id=m.series_id
      WHERE m.published=1 GROUP BY se.brand_id) m ON m.brand_id=b.id WHERE b.id>? ORDER BY b.id LIMIT ?`,[after_id,limit+1]),limit);
}

async function listSeries({brand_id,after_id=0,limit=75}){
  return paginate(await query(`SELECT se.id,se.brand_id,se.name,se.description,se.website,se.picture_url,c.id AS category_id,
    c.name AS category,src.url AS reference_url,COUNT(m.id) AS model_count FROM series se JOIN categories c ON c.id=se.category_id
    LEFT JOIN series_sources ss ON ss.series_id=se.id LEFT JOIN sources src ON src.id=ss.source_id
    LEFT JOIN models m ON m.series_id=se.id AND m.published=1
    WHERE se.brand_id=? AND se.id>? GROUP BY se.id,se.brand_id,se.name,se.description,se.website,se.picture_url,c.id,c.name,src.url
    ORDER BY se.id LIMIT ?`,[brand_id,after_id,limit+1]),limit);
}

async function listModels({brand_id,series_id=null,after_id=0,limit=20}){
  const page=paginate(await query(`SELECT m.id,m.slug FROM models m JOIN series se ON se.id=m.series_id
    WHERE se.brand_id=? AND (? IS NULL OR m.series_id=?) AND m.id>? AND m.published=1 ORDER BY m.id LIMIT ?`,
    [brand_id,series_id,series_id,after_id,limit+1]),limit);
  page.items=(await Promise.all(page.items.map(row=>model(row.slug,{includeParts:false})))).filter(Boolean)
    .map(({parts,...details})=>({...details,attributes:typeof details.attributes==='string'?JSON.parse(details.attributes):details.attributes}));
  return page;
}

async function listParts({model_id,after_id=0,limit=75}){
  const [record]=await query('SELECT id,slug,model_number FROM models WHERE id=? AND published=1',[model_id]);
  if (!record) throw invalid('Published model not found.');
  const rows=await query(`SELECT f.id,f.part_id,p.part_number,p.name,p.description,p.part_type,p.is_kit,
    f.part_system,f.quantity,f.serial_from,f.serial_to,f.application_note,f.kit_eligible,
    b.name AS brand,b.id AS brand_id,s.url AS source_url,s.verified_on,ds.url AS diagram_url,pm.preview_url,pm.asset_path,ms.url AS image_source
    FROM fitments f JOIN parts p ON p.id=f.part_id JOIN brands b ON b.id=p.brand_id JOIN sources s ON s.id=f.source_id
    LEFT JOIN sources ds ON ds.id=f.diagram_source_id LEFT JOIN part_media pm ON pm.part_id=p.id
    LEFT JOIN sources ms ON ms.id=pm.source_id WHERE f.model_id=? AND f.id>? AND f.verified=1 AND p.published=1
    ORDER BY f.id LIMIT ?`,[model_id,after_id,limit+1]);
  return {model:record,...paginate(rows,limit)};
}

function formValues(values) {
  return Object.fromEntries(Object.entries(values).filter(([,value])=>value!==null && value!==undefined)
    .map(([name,value])=>[name,typeof value==='boolean'?(value?'1':'0'):typeof value==='object'?JSON.stringify(value):String(value)]));
}

async function patch(type,record,db) {
  const currentId=record.id ?? null;
  const sourced=type==='models'||type==='parts';
  const [current]=currentId?await query(`SELECT t.*${sourced?',s.url AS source':''} FROM ${type} t
    ${sourced?'JOIN sources s ON s.id=t.source_id':''} WHERE t.id=? FOR UPDATE`,[currentId],db):[{}];
  if (!current) throw invalid('Catalog record not found.');
  const values={...current,...record};
  for (const [name,config] of Object.entries(definitions[type])) {
    if (!(name in record) && config.type==='boolean') values[name]=Boolean(current[name]);
  }
  const id=await saveCatalogRecord(type,currentId,formValues(values),db);
  if (record.picture) await updateRelated(type,id,{...formValues(record.picture),action:'picture'},db);
  for (const [key,action] of [['documents','document'],['risks','risk'],['maintenance','maintenance']]) {
    for (const item of record[key] || []) await updateRelated(type,id,{...formValues(item),action},db);
  }
  return id;
}

async function modelPatch({brand_id,series_id,record},db) {
  const [series]=await query('SELECT id FROM series WHERE id=? AND brand_id=?',[series_id,brand_id],db);
  if (!series) throw invalid('The series does not belong to that brand.');
  if (record.id && !(await query('SELECT id FROM models WHERE id=? AND series_id=?',[record.id,series_id],db)).length) {
    throw invalid('The model ID does not belong to this series.');
  }
  return {id:await patch('models',{...record,series_id},db)};
}

async function partPatch({model_id,record},db) {
  const [equipment]=await query('SELECT m.id,se.brand_id FROM models m JOIN series se ON se.id=m.series_id WHERE m.id=? FOR UPDATE',[model_id],db);
  if (!equipment) throw invalid('Model not found.');
  if (!record.id && !record.fitment) throw invalid('A new model part requires fitment evidence.');
  if (record.id && !record.fitment && !(await query('SELECT id FROM fitments WHERE model_id=? AND part_id=?',[model_id,record.id],db)).length) {
    throw invalid('Supply fitment evidence to link the part to this model.');
  }
  let brand_id=record.brand_id;
  if (!record.id) brand_id??=equipment.brand_id;
  const id=await patch('parts',{...record,...(brand_id?{brand_id}:{})},db);
  if (record.fitment) {
    const [previous]=record.fitment.key?await query(`SELECT f.part_system AS system,f.quantity,f.serial_from,f.serial_to,
      f.application_note AS note,f.verified,f.kit_eligible,s.url AS source,ds.url AS diagram FROM fitments f
      JOIN sources s ON s.id=f.source_id LEFT JOIN sources ds ON ds.id=f.diagram_source_id
      WHERE f.id=? AND f.part_id=? AND f.model_id=? FOR UPDATE`,[record.fitment.key,id,model_id],db):[{}];
    if (!previous) throw invalid('The fitment ID does not belong to this model and part.');
    const fitment={...previous,verified:Boolean(previous.verified),kit_eligible:Boolean(previous.kit_eligible),...record.fitment};
    await updateRelated('models',model_id,{...formValues(fitment),action:'fitment',counterpart:String(id)},db);
  }
  return {id,model_id};
}

async function submit(items,dry_run,operation){
  try {
    return await transaction(async db=>{
      const results=[];
      for (const [index,item] of items.entries()) {
        try { results.push(await operation(item,db)); }
        catch(error){
          const message=error.validation?error.message
            : error.code==='ER_DUP_ENTRY'?'This record conflicts with an existing identifier. Supply its ID to edit it.'
            : error.code==='ER_NO_REFERENCED_ROW_2'?'A referenced brand, series, category or model does not exist.':null;
          if (!message) throw error;
          throw invalid('Item '+(index+1)+': '+message);
        }
      }
      const result={dry_run:Boolean(dry_run),count:results.length,...(dry_run?{}:{items:results})};
      if (dry_run) throw Object.assign(new Error('Dry run complete'),{result});
      return result;
    });
  } catch(error) {
    if (error.result) return error.result;
    throw error;
  }
}
const once = fn => ({dry_run,...args}) => submit([args],dry_run,fn);
const modelsInput={brand_id:integer(),series_id:integer(),record:modelFields};
const partsInput={model_id:integer(),record:partFields};

const kitVendorInput=object({
  name:text(150),capabilities:array({type:'string',enum:Object.keys(vendorTypes)},4),
  website:text(),contact_name:text(150),email:text(254),phone:text(50),region:text(120),notes:text(5000),active:bool,dry_run:bool,
},['name','capabilities']);

async function addKitVendor({capabilities,active=true,...record},db) {
  try {
    const id=await saveKitVendor({...formValues({...record,active}),capability:capabilities},null,db);
    return {id,path:vendorPath+'/'+id};
  } catch(error) {
    if (error.code==='ER_DUP_ENTRY') throw invalid('A kit vendor already has this name. Review the existing entry in Kit vendors.');
    throw error;
  }
}

export const catalogTools=[
  tool('add_kit_vendor','Add a private repair-kit vendor. Enter a name and known supplier capabilities. Optional fields record contact information and sourcing notes. Defaults to active. dry_run validates without adding a record.',kitVendorInput,once(addKitVendor),true),
  tool('catalog_usage','Read the catalog workflow, write requirements, and bulk limits.',object({}),async()=>({instructions:catalogInstructions,categories:await query('SELECT id,slug,name FROM categories ORDER BY name')})),
  tool('catalog_brands','List brands with manufacturer details, websites, logos, and published model counts. Follow next_after_id for every page.',object(page),listBrands),
  tool('catalog_series','List series for a brand ID with descriptions, photos, categories, and published model counts.',object({...page,brand_id:integer()},['brand_id']),listSeries),
  tool('catalog_models','List published models for a brand or an exact series, with specs, pictures, documents, risks and intervals.',object({...page,limit:integer(25),brand_id:integer(),series_id:integer()},['brand_id']),listModels),
  tool('catalog_model_parts','List all published, verified fitments for the model ID in pages, with SKUs, serial limits, images and references.',object({...page,model_id:integer()},['model_id']),listParts),
  tool('add_edit_brand','Create a brand using name or edit by record.id. Omitted fields are preserved.',object({record:brandFields,dry_run:bool},['record']),
    once(async({record},db)=>({id:await patch('brands',record,db)})),true),
  tool('add_edit_series','Create a series for brand_id using name and category_id, or edit by record.id. Look up categories with catalog_usage.',object({brand_id:integer(),record:seriesFields,dry_run:bool},['brand_id','record']),
    once(async({brand_id,record},db)=>{
      if (record.id && !(await query('SELECT id FROM series WHERE id=? AND brand_id=?',[record.id,brand_id],db)).length) throw invalid('The series does not belong to that brand.');
      return {id:await patch('series',{...record,brand_id},db)};
    }),true),
  tool('add_edit_model','Create or edit a model for the given brand and series. Supply documented specifications and source HTTPS URL. Create is a draft by default.',object({...modelsInput,dry_run:bool},Object.keys(modelsInput)),once(modelPatch),true),
  tool('add_edit_part','Create or edit a part in the context of a specific model. Include fitment evidence for a new link; use fitment.key to edit a fitment.',object({...partsInput,dry_run:bool},Object.keys(partsInput)),once(partPatch),true),
  tool('bulk_submit_models','Validate or apply up to 25 model edits in one transaction. A failure rolls back every item.',object({items:array(object(modelsInput,Object.keys(modelsInput)),25),dry_run:bool},['items']),
    ({items,dry_run})=>submit(items,dry_run,modelPatch),true),
  tool('bulk_submit_parts','Validate or apply up to 100 part and fitment edits in one transaction. A failure rolls back every item.',object({items:array(object(partsInput,Object.keys(partsInput)),100),dry_run:bool},['items']),
    ({items,dry_run})=>submit(items,dry_run,partPatch),true),
];
