import { pool,query,transaction } from '../db.mjs';
import { saveKitVendor } from '../repair-kits.mjs';
import { saveCatalogRecord } from '../catalog-admin.mjs';

const date='2026-12-08';
const manual='https://parts.alliancelaundry.com/files/docs/alliance/ALPM-70501001.pdf#page=77';
const alliance='https://parts.alliancelaundry.com/i-7555453-alliance-70372702p-dryer-assy-cyl-ss-30-oval-mcp-pkg.html';
// WSD’s published product price report uses a repeated export selector on this page.
const wsd='https://westernstatedesign.com/product_stock_ddt.asp?downloadasfile='+Array.from({length:168},()=> '1').join('%2C+')+'&page=343';
const suppliers=[
  ['Alliance Laundry Systems Distribution','https://parts.alliancelaundry.com/',
    'Inquiry sent and Parts acknowledged receipt. Awaiting dealer/API contact, sandbox, credentials, online resale and freight terms.',manual],
  ['Western State Design','https://westernstatedesign.com/',
    'Inquiry sent. Awaiting SKU confirmation, dealer access, warehouse-level quote, and API, EDI or feed specifications.',null],
  ['Encompass','https://encompass.com/',
    'REST API and test endpoint documented. Awaiting net-terms account approval and separate sandbox API credentials. Commercial pallet freight scope unconfirmed.','https://encompass.com/rest/'],
  ['TECLAV','https://teclav.com.mx/',
    'Inquiry sent. Awaiting US resale, importer and delivery terms, returns, and API, EDI or feed availability.',null],
  ['ITEC Laundry Corp','https://iteclaundry.com/',
    'Official form identified. Awaiting contact submission confirmation and dealer/drop-ship terms.',null],
];
try {
  await transaction(async db=>{
    const vendorIds=[];
    for(const [name,website,status,docs] of suppliers){
      const [existing]=await query('SELECT id FROM catalog_vendors WHERE name=? OR website=? LIMIT 1',[name,website],db);
      const vendor=existing?.id??await saveKitVendor({name,website,capability:'sells_parts',active:'1'},null,db);
      vendorIds.push(vendor);
      await query(`INSERT IGNORE INTO supplier_connections(vendor_id,transport,provisioning_status,docs_url) VALUES (?,'manual',?,?)`,
        [vendor,status,docs],db);
    }
    const brand=await query("INSERT INTO brands(name) VALUES ('Alliance Laundry Systems') ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",[],db);
    const [existingPart]=await query('SELECT id FROM parts WHERE brand_id=? AND part_number=?',[brand.insertId,'70372702P'],db);
    const part=existingPart?.id??await saveCatalogRecord('parts',null,{
      brand_id:String(brand.insertId),part_number:'70372702P',part_type:'Dryer drum',
      name:'30-inch stainless-steel dryer cylinder assembly',
      description:'Alliance OEM cylinder assembly. The applicable OEM manual specifies stainless steel and non-moisture-sensing configurations, with model exceptions. Verify the complete model, configuration, and serial before quoting fitment.',
      source:manual,
    },db);
    await query("INSERT IGNORE INTO dropship_products(part_id,enabled,category) VALUES (?,0,'drum')",[part],db);
    for(const [index,reference] of [alliance,wsd].entries()){
      await query(`INSERT IGNORE INTO supplier_offers(part_id,vendor_id,supplier_sku,reference_price,reference_url,reference_checked_on,enabled)
        VALUES (?,?,?,?,?,?,0)`,[part,vendorIds[index],'AL-70372702P','2037.16',reference,date],db);
    }
    await query(`INSERT IGNORE INTO dropship_zip_centroids(postal_code,locality,latitude,longitude,evidence_url)
      VALUES ('75860','Teague, TX',31.622647,-96.245354,'https://greatdata.com/75860')`,[],db);
    console.log('Admin pilot part ID %d. Customer offers remain unpublished.',part);
  });
}finally{await pool.end()}
