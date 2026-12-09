import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { query } from './db.mjs';

export const random = () => randomBytes(32).toString('hex');
export const digest = value => createHash('sha256').update(value).digest('hex');

export function passwordHash(password, salt = random()) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function safeEqual(a, b) {
  return typeof a === 'string' && typeof b === 'string' &&
    Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export async function currentUser(req) {
  const token = req.headers.cookie?.match(/(?:^|;\s*)lc_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  if (!token) return null;
  const [user] = await query(`SELECT u.id,u.email,u.display_name,(u.is_admin=1 AND u.account_status='active') AS is_admin,u.email_verified_at,u.account_status,s.org_id,s.csrf,m.role,m.location_scope,o.name,(CASE WHEN u.account_status<>'active' THEN 0 WHEN o.plan_status='legacy' THEN EXISTS (SELECT 1 FROM memberships paid WHERE paid.org_id=s.org_id AND paid.role='owner') ELSE o.plan_status='active' AND o.setup_paid=1 AND (
      m.role NOT IN ('staff','manager','technician','engineer','catalog_manager') OR
      (SELECT COUNT(*) FROM memberships seat WHERE seat.org_id=o.id AND seat.user_id<=u.id
        AND seat.role IN ('staff','manager','technician','engineer','catalog_manager'))<=o.staff_seats
    ) END) AS paid_workspace
    FROM sessions s JOIN users u ON u.id=s.user_id JOIN organizations o ON o.id=s.org_id
    LEFT JOIN memberships m ON m.user_id=u.id AND m.org_id=s.org_id
    WHERE u.account_status<>'inactive' AND (m.user_id IS NOT NULL OR u.is_admin=1) AND s.token_hash=? AND s.expires_at>UTC_TIMESTAMP()`, [digest(token)]);
  if (!user) return null;
  const assignments = !user.is_admin && user.location_scope!=='all'
    ? await query('SELECT location_id FROM membership_locations WHERE user_id=? AND org_id=?',[user.id,user.org_id])
    : null;
  return {...user,tokenHash:digest(token),location_ids:assignments?.map(row=>row.location_id)??null};
}

export async function withinLimit(key, max, seconds) {
  const bucket = digest(key);
  const window = Math.floor(Date.now() / (seconds * 1000));
  await query(`INSERT INTO rate_limits(bucket,window_id,hits) VALUES (?,?,1)
    ON DUPLICATE KEY UPDATE hits=IF(window_id=VALUES(window_id),hits+1,1),
    window_id=VALUES(window_id)`, [bucket, window]);
  const [row] = await query('SELECT hits FROM rate_limits WHERE bucket=?', [bucket]);
  return row.hits <= max;
}
