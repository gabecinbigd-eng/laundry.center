import { readFile } from 'node:fs/promises';
import { pool, query, transaction } from '../db.mjs';

async function sourceId(source, db) {
  const url = new URL(source.url);
  if (url.protocol !== 'https:' || url.username || url.password || !source.title ||
      !/^\d{4}-\d{2}-\d{2}$/.test(source.verifiedOn)) throw new Error('A dated HTTPS manufacturer source is required.');
  const result = await query(`INSERT INTO sources (url,title,verified_on) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id), title=VALUES(title), verified_on=GREATEST(verified_on,VALUES(verified_on))`,
  [source.url, source.title, source.verifiedOn], db);
  return result.insertId;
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
    if (!part.number || !part.name || !Number.isInteger(part.quantity) || part.quantity < 1 ||
        (start === null) !== (end === null) || (start !== null && (!start || !end))) throw new Error('Invalid fitment record.');
    const result = await query(`INSERT INTO parts(brand_id,part_number,name,description,source_id,published)
      VALUES (?,?,?,?,?,1) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),published=1`,
    [brand.insertId, part.number, part.name, part.description || '', id], db);
    const [fitment] = await query(`SELECT id FROM fitments WHERE model_id=? AND part_id=?
      AND serial_from <=> ? AND serial_to <=> ? FOR UPDATE`, [modelId, result.insertId, start, end], db);
    if (fitment) {
      await query('UPDATE fitments SET quantity=?,source_id=?,verified=1 WHERE id=?', [part.quantity, id, fitment.id], db);
    } else {
      await query(`INSERT INTO fitments (model_id,part_id,quantity,serial_from,serial_to,source_id,verified)
        VALUES (?,?,?,?,?,?,1)`, [modelId, result.insertId, part.quantity, start, end, id], db);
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
