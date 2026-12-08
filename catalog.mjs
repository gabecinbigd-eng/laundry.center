import { query, transaction } from './db.mjs';
import { canSuggestSerial, serialRangeMatch } from './serial-lookup.mjs';

const models = `FROM models m JOIN series se ON se.id=m.series_id
 JOIN brands b ON b.id=se.brand_id JOIN categories c ON c.id=se.category_id
 JOIN sources s ON s.id=m.source_id`;
const modelFields = `m.id,m.slug,m.name,m.model_number,m.summary,m.attributes,
 b.name AS brand,se.name AS series,c.name AS category,s.url,s.title,s.verified_on`;

export const categories = () => query('SELECT slug,name FROM categories ORDER BY name');

export function search(term = '', category = '', brandId = null, seriesId = null) {
  const pattern = '%' + term.trim().replace(/[!%_]/g, '!$&') + '%';
  return query(`SELECT ${modelFields} ${models} WHERE m.published=1
    AND (?='' OR c.slug=?) AND (? IS NULL OR b.id=?) AND (? IS NULL OR se.name=(SELECT selected.name FROM series selected WHERE selected.id=? AND selected.brand_id=se.brand_id)) AND (
    CONCAT_WS(' ',m.model_number,m.name,b.name,se.name,c.name,m.summary) LIKE ? ESCAPE '!'
    OR EXISTS (SELECT 1 FROM fitments f JOIN parts p ON p.id=f.part_id
      WHERE f.model_id=m.id AND f.verified=1 AND p.published=1
      AND CONCAT_WS(' ',p.part_number,p.name,p.part_type,f.part_system) LIKE ? ESCAPE '!'))
    ORDER BY (m.model_number=?) DESC, b.name,m.model_number LIMIT 40`,
  [category, category, brandId, brandId, seriesId, seriesId, pattern, pattern, term.trim()]);
}

export async function model(slug, {includeParts = true} = {}) {
  const [record] = await query(`SELECT ${modelFields},m.series_id ${models}
    WHERE m.slug=? AND m.published=1`, [slug]);
  if (!record) return null;
  const [parts, documents, serialRanges, photos, maintenance, risks] = await Promise.all([
    includeParts ? fitments(record.id) : [],
    query(`SELECT DISTINCT d.id,d.kind,s.title,s.url,s.verified_on FROM documents d
      JOIN sources s ON s.id=d.source_id
      WHERE EXISTS (SELECT 1 FROM model_documents x WHERE x.document_id=d.id AND x.model_id=?)
      OR EXISTS (SELECT 1 FROM series_documents x WHERE x.document_id=d.id AND x.series_id=?)
      ORDER BY d.kind,s.title`, [record.id, record.series_id]),
    query(`SELECT r.serial_from,r.serial_to,r.is_demo,s.title,s.url FROM model_serial_ranges r
      LEFT JOIN sources s ON s.id=r.source_id WHERE r.model_id=? ORDER BY r.is_demo,r.serial_from`, [record.id]),
    query(`SELECT media.asset_path,media.preview_url,s.url,COALESCE(media.label,s.title) AS title FROM model_media media
      JOIN sources s ON s.id=media.source_id WHERE media.model_id=?`, [record.id]),
    query(`SELECT x.task,x.cadence,x.guidance,s.url,s.title FROM model_maintenance x
      JOIN sources s ON s.id=x.source_id WHERE x.model_id=? ORDER BY x.sort_order,x.task`, [record.id]),
    query(`SELECT r.title,r.details,s.url FROM catalog_risks r JOIN sources s ON s.id=r.source_id
      WHERE r.model_id=? ORDER BY r.id`,[record.id]),
  ]);
  return { ...record, parts, documents, serialRanges, maintenance, risks, image: photos[0] || null };
}

function fitments(modelId, db) {
  return query(`SELECT f.id,f.part_id,p.part_number,p.name,p.description,p.part_type,
    f.quantity,f.serial_from,f.serial_to,f.part_system,f.application_note,f.kit_eligible,
    s.title,s.url,s.verified_on,COALESCE(pm.asset_path,pm.preview_url) AS image_asset,ms.url AS image_url,COALESCE(pm.label,ms.title) AS image_title,ds.url AS diagram_url FROM fitments f JOIN parts p ON p.id=f.part_id
    JOIN sources s ON s.id=f.source_id
    LEFT JOIN part_media pm ON pm.part_id=p.id LEFT JOIN sources ms ON ms.id=pm.source_id
    LEFT JOIN sources ds ON ds.id=f.diagram_source_id
    WHERE f.model_id=? AND f.verified=1 AND p.published=1 ORDER BY f.part_system,p.name,f.id`, [modelId], db);
}

export function appliesToSerial(fitment, serial) {
  const { serial_from: start, serial_to: end } = fitment;
  if (start === null && end === null) return true;
  if (!serial || !start || !end) return false;
  if (start === end) return serial === start;
  // Numeric ranges require a consistent width. Other formats require exact serial evidence.
  return [start, end, serial].every(value => /^\d+$/.test(value) && value.length === start.length)
    && serial >= start && serial <= end;
}

export async function saveKit(orgId, { modelId, name, serial, components }) {
  return transaction(async db => {
    const [equipment] = await query('SELECT id FROM models WHERE id=? AND published=1 FOR UPDATE', [modelId], db);
    if (!equipment) return null;
    const available = await fitments(modelId, db);
    const eligible = new Map(available.filter(part => part.kit_eligible && part.quantity && appliesToSerial(part, serial)).map(part => [part.id, part]));
    if (!components.every(id => eligible.has(id))) return null;
    const parts = new Set(components.map(id => eligible.get(id).part_id));
    if (parts.size !== components.length) return null;
    const kit = await query('INSERT INTO kits (org_id,model_id,name,serial_number) VALUES (?,?,?,?)',
      [orgId, modelId, name, serial || null], db);
    for (const id of components) {
      await query('INSERT INTO kit_items (kit_id,fitment_id,quantity) VALUES (?,?,?)',
        [kit.insertId, id, eligible.get(id).quantity], db);
    }
    return kit.insertId;
  });
}

export function allSlugs() {
  return query('SELECT slug FROM models WHERE published=1 ORDER BY slug');
}

export async function modelsInQuestion(question) {
  const tokens = question.match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu) || [];
  const identifiers = [...new Set(tokens.map(token => token.replace(/[.]+$/, ''))
    .filter(token => /[0-9]/.test(token)))].slice(0, 30);
  if (!identifiers.length) return [];
  const placeholders = identifiers.map(() => '?').join(',');
  return query(`SELECT slug FROM models WHERE published=1 AND model_number IN (${placeholders})
    ORDER BY slug LIMIT 4`, identifiers);
}

export function brands() {
  return query(`SELECT b.id,b.name,b.description,b.website,b.logo_url,b.manufacturer,p.coverage,s.url,s.title FROM brands b
    LEFT JOIN brand_profiles p ON p.brand_id=b.id LEFT JOIN sources s ON s.id=p.source_id
    ORDER BY b.name`);
}

export function seriesForBrand(brandId) {
  return query(`SELECT MIN(se.id) AS id,se.name,MAX(se.description) AS description,MAX(se.website) AS website,MAX(se.picture_url) AS picture_url,COUNT(DISTINCT m.id) AS model_count,
    MAX(s.url) AS source_url,MAX(ss.kind) AS source_kind
    FROM series se
    LEFT JOIN models m ON m.series_id=se.id AND m.published=1
    LEFT JOIN series_sources ss ON ss.series_id=se.id LEFT JOIN sources s ON s.id=ss.source_id
    WHERE se.brand_id=?
    GROUP BY se.name HAVING COUNT(DISTINCT m.id)>0 OR COUNT(ss.source_id)>0 OR MAX(se.website) IS NOT NULL OR MAX(se.description) IS NOT NULL
    ORDER BY se.name`, [brandId]);
}

export function modelChoices(brandId, seriesId) {
  return query(`SELECT m.slug,m.model_number FROM models m JOIN series se ON se.id=m.series_id
    WHERE se.brand_id=? AND se.name=(SELECT selected.name FROM series selected WHERE selected.id=? AND selected.brand_id=se.brand_id) AND m.published=1 ORDER BY m.model_number,m.slug`, [brandId,seriesId]);
}

export async function serialSuggestions(value, { brandId = null, seriesId = null } = {}) {
  if (!canSuggestSerial(value)) return [];
  const rows = await query(`SELECT m.slug,m.model_number,b.name AS brand,se.name AS series,
    r.serial_from,r.serial_to,r.is_demo FROM model_serial_ranges r
    JOIN models m ON m.id=r.model_id JOIN series se ON se.id=m.series_id JOIN brands b ON b.id=se.brand_id
    WHERE m.published=1 AND (? IS NULL OR b.id=?) AND (? IS NULL OR se.name=(SELECT selected.name FROM series selected WHERE selected.id=? AND selected.brand_id=se.brand_id))
    ORDER BY r.is_demo,b.name,se.name,m.model_number`, [brandId,brandId,seriesId,seriesId]);
  const matches = new Map();
  for (const row of rows) {
    const match = serialRangeMatch(value, row.serial_from, row.serial_to);
    if (!match.hit) continue;
    const key = row.slug + ':' + match.serial;
    if (!matches.has(key)) matches.set(key, { ...row, serial: match.serial, complete: match.complete });
    if (matches.size === 12) break;
  }
  return [...matches.values()];
}
