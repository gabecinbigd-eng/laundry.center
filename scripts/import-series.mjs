import { readFile } from 'node:fs/promises';
import { pool, query, transaction } from '../db.mjs';

try {
  const directory = JSON.parse(await readFile(new URL('../data/commercial-series.json', import.meta.url), 'utf8'));
  const count = await transaction(async db => {
    let total = 0;
    for (const group of directory) {
      const [brand] = await query('SELECT id FROM brands WHERE name=?', [group.brand], db);
      if (!brand) throw new Error('Brand is missing from the catalog: ' + group.brand);
      for (const entry of group.entries) {
        const [category] = await query('SELECT id FROM categories WHERE slug=?', [entry.category], db);
        const url = new URL(entry.url);
        if (!category || !entry.name || !entry.title || url.protocol !== 'https:' ||
            !['series','product_line','legacy'].includes(entry.kind)) throw new Error('Invalid series for ' + group.brand);
        const source = await query(`INSERT INTO sources(url,title,verified_on) VALUES (?,?,?)
          ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),verified_on=GREATEST(verified_on,VALUES(verified_on))`,
        [url.href,entry.title,group.checked], db);
        const series = await query(`INSERT INTO series(brand_id,category_id,name) VALUES (?,?,?)
          ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [brand.id,category.id,entry.name], db);
        await query(`INSERT INTO series_sources(series_id,source_id,kind) VALUES (?,?,?)
          ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),kind=VALUES(kind)`, [series.insertId,source.insertId,entry.kind], db);
        total += 1;
      }
    }
    return total;
  });
  console.log('Imported %d sourced series and product lines across %d brands.', count,directory.length);
} finally {
  await pool.end();
}
