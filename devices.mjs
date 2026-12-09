import { random } from './auth.mjs';
import { query, transaction } from './db.mjs';

export function addDevice(orgId, record) {
  return transaction(async db => {
    const [org] = await query('SELECT id FROM organizations WHERE id=? FOR UPDATE', [orgId], db);
    if (!org) return 'invalid';
    const [location] = await query('SELECT id,name FROM locations WHERE org_id=? AND id=?', [orgId,record.location], db);
    if (!location) return 'invalid';

    let brandId = record.brandId;
    let modelNumber = record.modelNumber;
    if (record.modelId) {
      const [model] = await query(`SELECT m.model_number,se.brand_id FROM models m
        JOIN series se ON se.id=m.series_id WHERE m.id=? AND m.published=1`, [record.modelId], db);
      if (!model) return 'invalid';
      brandId = model.brand_id;
      modelNumber = model.model_number;
    } else {
      const [brand] = await query('SELECT id FROM brands WHERE id=?', [brandId], db);
      if (!brand || !modelNumber) return 'invalid';
    }
    const [duplicate] = await query(`SELECT a.id FROM assets a LEFT JOIN models m ON m.id=a.model_id
      LEFT JOIN series se ON se.id=m.series_id WHERE a.org_id=? AND a.serial_number=?
      AND COALESCE(se.brand_id,a.nameplate_brand_id)=? AND COALESCE(m.model_number,a.nameplate_model)=?
      LIMIT 1`, [orgId,record.serial,brandId,modelNumber], db);
    if (duplicate) return 'duplicate';

    await query(`INSERT INTO assets (org_id,model_id,name,location,serial_number,location_id,
      nameplate_brand_id,nameplate_series,nameplate_model,equipment_notes,price_paid,tax_paid,purchased_on,purchase_currency,maintenance_start,support_code,uptime_started_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_DATE(),?,UTC_TIMESTAMP())`,
    [orgId,record.modelId,record.name,location.name,record.serial,location.id,
      record.modelId ? null : brandId,record.modelId ? null : record.seriesName,record.modelId ? null : modelNumber,
      record.notes || null,record.purchase?.price_paid ?? null,record.purchase?.tax_paid ?? null,
      record.purchase?.purchased_on ?? null,record.purchase?.purchase_currency ?? 'USD',random()], db);
    return 'saved';
  });
}
