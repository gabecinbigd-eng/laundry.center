import { query } from './db.mjs';

export const positiveId = value => typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) &&
  Number(value)<=2147483647?Number(value):null;

export function selectedIds(value) {
  if (value===undefined) return [];
  const items=Array.isArray(value)?value:[value];
  const ids=items.map(positiveId);
  return ids.includes(null)?null:[...new Set(ids)];
}
export const workspaceWide = user=>Boolean(user && (user.is_admin || !Array.isArray(user.location_ids)));
export const locationAllowed = (user,id)=>workspaceWide(user) || Boolean(id && user?.location_ids?.includes(Number(id)));
export const canGrantLocationAccess = user=>Boolean(user?.is_admin || user?.role==='owner' && user.paid_workspace!==0 && (user.account_status===undefined || user.account_status==='active'));
export const teamLocationRoles=['staff','accounting','accountant','manager','technician','engineer','catalog_manager'];
export const permittedLocations=(user,rows)=>rows.filter(row=>locationAllowed(user,row.id));

export async function memberAccess(org,id,db) {
  const [row]=await query(`SELECT u.is_admin,m.role,m.location_scope,u.account_status FROM users u
    LEFT JOIN memberships m ON m.user_id=u.id AND m.org_id=? WHERE u.id=?`,[org,id],db);
  if (!row) return null;
  if (row.is_admin || row.location_scope==='all') return {...row,location_ids:null};
  const locations=await query('SELECT location_id FROM membership_locations WHERE org_id=? AND user_id=?',[org,id],db);
  return {...row,location_ids:locations.map(item=>item.location_id)};
}

export async function grantableLocations(actor,org,ids,db) {
  if (!ids || !ids.every(id=>locationAllowed(actor,id))) return false;
  if (!ids.length) return true;
  const result=await query('SELECT id FROM locations WHERE org_id=? AND id IN ('+ids.map(()=>'?').join(',')+')',
    [org,...ids],db);
  return result.length===ids.length;
}

export async function replaceLocationGrants(user,org,ids,previous,db) {
  const scope=workspaceWide(user)?null:user.location_ids;
  const {target,existing}=previous;
  if (scope===null) {
    await query('DELETE FROM membership_locations WHERE user_id=? AND org_id=?',[target,org],db);
  } else {
    for (const location of existing.filter(id=>scope.includes(id) && !ids.includes(id))) {
      await query('DELETE FROM membership_locations WHERE user_id=? AND org_id=? AND location_id=?',[target,org,location],db);
    }
  }
  for (const location of ids) {
    await query('INSERT IGNORE INTO membership_locations(user_id,org_id,location_id) VALUES (?,?,?)',[target,org,location],db);
  }
}

export const displayName = value=>typeof value==='string' && value.length<=150 ? value.trim() : null;

export function newLocationTeam(org,db,actor) {
  const restricted=actor && !workspaceWide(actor);
  const shared=restricted?` AND EXISTS (SELECT 1 FROM membership_locations member_site
    JOIN membership_locations actor_site ON actor_site.org_id=member_site.org_id AND actor_site.location_id=member_site.location_id
    WHERE member_site.org_id=m.org_id AND member_site.user_id=m.user_id AND actor_site.user_id=?)`:'';
  return query(`SELECT u.id,u.email,u.display_name,m.role FROM memberships m JOIN users u ON u.id=m.user_id
    WHERE m.org_id=? AND m.location_scope='selected' AND m.role IN ('staff','accounting','accountant','manager') AND u.is_admin=0${shared}
    ORDER BY COALESCE(u.display_name,u.email),u.email`,restricted?[org,actor.id]:[org],db);
}

export const newLocationGrants = (creator,selected) =>
  [...new Set([...selected,...(workspaceWide(creator)?[]:[creator.id])])];

export function scopedSql(user,column) {
  if (workspaceWide(user)) return {sql:'',values:[]};
  return {sql:` AND EXISTS (SELECT 1 FROM membership_locations mla
    WHERE mla.user_id=? AND mla.org_id=? AND mla.location_id=${column})`,values:[user.id,user.org_id]};
}
