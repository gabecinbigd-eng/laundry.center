import { query } from './db.mjs';

export const businessTypes = [
  ['self_service','Self-service laundromat'],
  ['full_service','Full-service laundry'],
  ['hybrid','Self-service and full-service'],
  ['commercial','Commercial laundry facility'],
  ['other','Other laundry business'],
];

export const services = [
  ['self_service','Self-service laundry'],
  ['wash_dry_fold','Wash, dry & fold / drop-off'],
  ['pickup','Pickup'],
  ['delivery','Delivery'],
  ['commercial','Commercial washing'],
  ['dry_cleaning','Dry cleaning'],
];

export const amenities = [
  ['bar','Bar'],
  ['cafe','Café or refreshments'],
  ['entertainment','Live entertainment'],
  ['retail','Retail or vending'],
];

export const locationFields = [
  ['name','Location name',150,true,'organization'],
  ['address_line_1','Street address',180,true,'address-line1'],
  ['address_line_2','Suite or unit',100,false,'address-line2'],
  ['city','City',100,true,'address-level2'],
  ['region','State, province or region',100,false,'address-level1'],
  ['postal_code','Postal code',24,false,'postal-code'],
  ['country','Country',100,true,'country-name'],
  ['office_phone','Office phone',40,false,'tel'],
  ['other_offerings','Other services or amenities',400,false,'off'],
];

function chosen(options, supplied) {
  const selections = Array.isArray(supplied) ? supplied : [supplied];
  return options.filter(([key]) => selections.includes(key)).map(([key]) => key);
}

export function readLocation(body = {}) {
  const record = {};
  const errors = [];
  for (const [field, label, maxLength, required] of locationFields) {
    const value = typeof body[field] === 'string' ? body[field].trim() : '';
    if ((required && !value) || value.length > maxLength || Array.isArray(body[field])) errors.push(label);
    record[field] = value.slice(0, maxLength);
  }
  record.business_type = chosen(businessTypes, body.business_type)[0] || '';
  if (!record.business_type) errors.push('Laundromat type');
  record.services = chosen(services, body.services);
  record.amenities = chosen(amenities, body.amenities);
  return { record, errors };
}

function decode(row) {
  return {
    ...row,
    services: typeof row.services === 'string' ? JSON.parse(row.services) : row.services,
    amenities: typeof row.amenities === 'string' ? JSON.parse(row.amenities) : row.amenities,
  };
}

export async function listLocations(orgId) {
  const rows = await query('SELECT * FROM locations WHERE org_id=? ORDER BY name,id', [orgId]);
  return rows.map(decode);
}

export async function findLocation(orgId, id) {
  const [row] = await query('SELECT * FROM locations WHERE org_id=? AND id=?', [orgId,id]);
  return row ? decode(row) : null;
}

const columns = [...locationFields.map(([key]) => key), 'business_type', 'services', 'amenities'];

export async function saveLocation(orgId,id,record,db) {
  const values = columns.map(key => Array.isArray(record[key]) ? JSON.stringify(record[key]) : record[key]);
  if (id) {
    await query(`UPDATE locations SET ${columns.map(key => key + '=?').join(', ')} WHERE org_id=? AND id=?`,
      [...values,orgId,id],db);
    return id;
  }
  const result = await query(`INSERT INTO locations (org_id,${columns.join(',')})
    VALUES (?,${columns.map(() => '?').join(',')})`, [orgId,...values],db);
  return result.insertId;
}
