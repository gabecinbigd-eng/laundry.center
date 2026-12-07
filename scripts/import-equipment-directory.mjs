import { readFile } from 'node:fs/promises';
import { query, pool, transaction } from '../db.mjs';

const read = async name => JSON.parse(await readFile(new URL('../data/' + name, import.meta.url), 'utf8'));
const checked = '2026-12-06';

try {
  const directory = await read('commercial-brands.json');
  const demo = await read('demo-serial-ranges.json');
  await transaction(async db => {
    for (const group of directory) {
      const url = new URL(group.url);
      if (url.protocol !== 'https:') throw new Error('Brand reference must use HTTPS.');
      const source = await query(`INSERT INTO sources (url,title,verified_on) VALUES (?,?,?)
        ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [url.href,group.title,checked], db);
      for (const name of group.brands) {
        const brand = await query(`INSERT INTO brands(name) VALUES (?)
          ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)`, [name], db);
        await query(`INSERT INTO brand_profiles (brand_id,source_id,coverage) VALUES (?,?,?)
          ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),coverage=VALUES(coverage)`,
        [brand.insertId,source.insertId,group.coverage], db);
      }
    }
    for (const slug of demo.models) {
      const [record] = await query('SELECT id FROM models WHERE slug=?', [slug], db);
      if (!record) throw new Error('Import starter models before serial fixtures: ' + slug);
      await query(`INSERT INTO model_serial_ranges(model_id,serial_from,serial_to,is_demo)
        VALUES (?,?,?,1) ON DUPLICATE KEY UPDATE is_demo=1`, [record.id,demo.from,demo.to], db);
    }
  });
  console.log('Imported %d sourced brands and %d labeled serial fixtures.',
    directory.reduce((sum, group) => sum + group.brands.length, 0), demo.models.length);
} finally {
  await pool.end();
}
