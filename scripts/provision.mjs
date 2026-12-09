import { transaction, query, pool } from '../db.mjs';
import { passwordHash } from '../auth.mjs';

const [email, organization, role = 'owner'] = process.argv.slice(2);
const password = process.env.INITIAL_PASSWORD;
try {
  if (!email?.includes('@') || !organization || !password || password.length < 14 ||
      !['owner','technician','engineer','catalog_manager'].includes(role)) {
    throw new Error('Provide INITIAL_PASSWORD (14+ characters), email, organization name and optional role.');
  }
  await transaction(async db => {
    const org = await query('INSERT INTO organizations(name) VALUES (?)', [organization], db);
    const user = await query('INSERT INTO users(email,password_hash) VALUES (?,?)',
      [email.toLowerCase(), passwordHash(password)], db);
    await query('INSERT INTO memberships(user_id,org_id,role,location_scope) VALUES (?,?,?,?)',
      [user.insertId,org.insertId,role,role==='owner'?'all':'selected'], db);
  });
  console.log('Organization and first user created.');
} finally {
  await pool.end();
}
