import { readFile } from 'node:fs/promises';
import { pool, query, transaction } from '../db.mjs';

async function sourceId(source, db) {
  const url = new URL(source.url);
  if (url.protocol !== 'https:' || url.username || url.password || !source.title ||
      !/^\d{4}-\d{2}-\d{2}$/.test(source.verifiedOn)) throw new Error('A dated HTTPS manufacturer source is required.');
  const result = await query(`INSERT INTO sources (url,title,verified_on) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id), verified_on=GREATEST(verified_on,VALUES(verified_on))`,
  [source.url, source.title, source.verifiedOn], db);
  return result.insertId;
}

async function importImage(table, entityId, image, db) {
  if (!image) return;
  const asset = image.assetPath ?? null;
  if (asset && !/^\/catalog-images\/[a-z0-9][a-z0-9-]*\.(?:webp|png|jpe?g)$/.test(asset)) {
    throw new Error('An approved image asset must be a local catalog image.');
  }
  const source = await sourceId(image, db);
  const key = table === 'model_media' ? 'model_id' : 'part_id';
  await query(`INSERT INTO ${table} (${key},source_id,asset_path,label) VALUES (?,?,?,?)
    ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),asset_path=VALUES(asset_path),label=VALUES(label)`,
  [entityId,source,asset,image.title.slice(0,160)], db);
}

async function importRecord(record, db) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(record.slug) || !record.number || !record.brand ||
      !record.series || !record.name || !record.summary || !record.attributes ||
      typeof record.attributes !== 'object' || Array.isArray(record.attributes) ||
      !Object.values(record.attributes).every(value => typeof value === 'string')) throw new Error('Invalid model record.');
  const [category] = await query('SELECT id FROM categories WHERE slug=?', [record.category], db);
  if (!category) throw new Error('Unknown category: ' + record.category);
  const source = await sourceId(record.source, db);
  const brand = await query(`INSERT INTO brands(name) VALUES (?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [record.brand], db);
  const series = await query(`INSERT INTO series(brand_id,category_id,name) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [brand.insertId, category.id, record.series], db);
  const existing = await query('SELECT id,slug FROM models WHERE slug=? OR (series_id=? AND model_number=?) FOR UPDATE',
    [record.slug, series.insertId, record.number], db);
  if (existing.length > 1 || (existing.length && existing[0].slug !== record.slug)) throw new Error('Model identity conflicts with existing records.');
  let modelId = existing[0]?.id;
  if (!modelId) {
    const created = await query(`INSERT INTO models (series_id,slug,model_number,name,summary,attributes,source_id,published)
      VALUES (?,?,?,?,?,?,?,1)`, [series.insertId, record.slug, record.number, record.name, record.summary,
      JSON.stringify(record.attributes), source], db);
    modelId = created.insertId;
  } else {
    await query(`UPDATE models SET series_id=?,model_number=?,name=?,summary=?,attributes=?,source_id=?,published=1 WHERE id=?`,
      [series.insertId, record.number, record.name, record.summary, JSON.stringify(record.attributes), source, modelId], db);
  }
  await importImage('model_media', modelId, record.image, db);
  if (record.image && Object.hasOwn(record.image,'previewUrl')) {
    const preview = record.image.previewUrl ? new URL(record.image.previewUrl) : null;
    if (preview && (!['https://media.us.lg.com','https://images.thdstatic.com','https://continental-laundry.com'].includes(preview.origin) || preview.username || preview.password)) {
      throw new Error('Unsupported manufacturer image host.');
    }
    await query('UPDATE model_media SET preview_url=? WHERE model_id=?', [preview?.href ?? null, modelId], db);
  }
  for (const [index,item] of (record.maintenance || []).entries()) {
    if (!item.task || !item.cadence || !item.guidance) throw new Error('Incomplete maintenance guidance.');
    const id = await sourceId(item.source, db);
    await query(`INSERT INTO model_maintenance (model_id,task,cadence,guidance,source_id,sort_order) VALUES (?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE cadence=VALUES(cadence),guidance=VALUES(guidance),source_id=VALUES(source_id),
      sort_order=VALUES(sort_order)`, [modelId,item.task,item.cadence,item.guidance,id,index], db);
  }

  for (const doc of record.documents || []) {
    const id = await sourceId(doc, db);
    const result = await query(`INSERT INTO documents (kind,source_id) VALUES (?,?)
      ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [doc.kind, id], db);
    await query('INSERT IGNORE INTO model_documents VALUES (?,?)', [modelId, result.insertId], db);
  }
  for (const part of record.parts || []) {
    const id = await sourceId(part.source || record.partsSource, db);
    const start = part.serialFrom ?? null;
    const end = part.serialTo ?? null;
    const quantity = part.quantity ?? null;
    const kitEligible = quantity !== null && part.kitEligible !== false;
    if (!part.number || !part.name || (quantity !== null &&
        (!Number.isInteger(quantity) || quantity < 1 || quantity > 65535)) ||
        (start === null) !== (end === null) || (start !== null && (!start || !end))) throw new Error('Invalid fitment record.');
    const result = await query(`INSERT INTO parts(brand_id,part_number,name,description,source_id,published,part_type)
      VALUES (?,?,?,?,?,1,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),published=1,name=VALUES(name),
      description=COALESCE(NULLIF(VALUES(description),''),description),part_type=COALESCE(VALUES(part_type),part_type)`,
    [brand.insertId, part.number, part.name, part.description || '', id, part.type || null], db);
    await importImage('part_media', result.insertId, part.image, db);
    const diagram = part.diagram ? await sourceId(part.diagram, db) : null;
    const [fitment] = await query(`SELECT id FROM fitments WHERE model_id=? AND part_id=?
      AND serial_from <=> ? AND serial_to <=> ?
      AND (? IS NULL OR part_system <=> ? OR part_system IS NULL)
      ORDER BY (part_system <=> ?) DESC,id LIMIT 1 FOR UPDATE`,
    [modelId,result.insertId,start,end,part.system || null,part.system || null,part.system || null], db);
    if (fitment) {
      await query(`UPDATE fitments SET quantity=COALESCE(?,quantity),source_id=?,verified=1,
        part_system=COALESCE(?,part_system),application_note=COALESCE(?,application_note),kit_eligible=?,
        diagram_source_id=COALESCE(?,diagram_source_id)
        WHERE id=?`, [quantity,id,part.system || null,part.applicationNote || null,kitEligible,diagram,fitment.id], db);
    } else {
      await query(`INSERT INTO fitments (model_id,part_id,quantity,serial_from,serial_to,source_id,verified,
        part_system,application_note,kit_eligible,diagram_source_id) VALUES (?,?,?,?,?,?,1,?,?,?,?)`,
      [modelId,result.insertId,quantity,start,end,id,part.system || null,part.applicationNote || null,kitEligible,diagram], db);
    }
  }
}

try {
  if (!process.argv[2]) throw new Error('Provide a reviewed catalog JSON file.');
  const records = JSON.parse(await readFile(process.argv[2], 'utf8'));
  if (!Array.isArray(records) || !records.length) throw new Error('Expected a nonempty array of models.');
  await transaction(async db => {
    for (const record of records) await importRecord(record, db);
  });
  console.log('Published %d reviewed models.', records.length);
} finally {
  await pool.end();
}
