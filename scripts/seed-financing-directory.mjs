import { pool, transaction } from '../db.mjs';
import { seedFinancingPartners } from '../financing-directory.mjs';
import { initialFinancingPartners } from '../data/financing-partners.mjs';
try {
  const count = await transaction(db=>seedFinancingPartners(initialFinancingPartners,db));
  console.log('Financing partners added: '+count);
} finally {
  await pool.end();
}
