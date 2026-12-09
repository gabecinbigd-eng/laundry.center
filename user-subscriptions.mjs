import { query, transaction } from './db.mjs';

export const accountStatuses={demo:'Demo',inactive:'Inactive',active:'Active'};
const planLabels={legacy:'Legacy workspace access',unsubscribed:'No subscription',active:'Active',trialing:'Trial',
  past_due:'Past due',unpaid:'Unpaid',canceled:'Canceled',incomplete:'Incomplete',incomplete_expired:'Checkout expired',
  paused:'Paused',invalid_plan:'Plan configuration invalid'};

export const userMaySignIn = user=>Boolean(user && user.account_status!=='inactive');
export const activeAccount = user=>user?.account_status===undefined || user.account_status==='active';

export function subscriptionInfo(row) {
  if (row.plan_status==='legacy') return {plan:'Legacy workspace access',status:'Legacy',seats:null};
  if (!row.stripe_subscription && !row.stripe_customer && (!row.plan_status || row.plan_status==='unsubscribed')) {
    return {plan:'None',status:'No subscription',seats:null};
  }
  return {plan:'LaundroCat Workspace',status:planLabels[row.plan_status] || 'Unknown',
    seats:row.staff_seats==null?null:Number(row.staff_seats)};
}

export function setAccountStatus(actor,target,status,run=transaction) {
  if (!actor?.is_admin || actor.id===target || !target || typeof status!=='string' || !Object.hasOwn(accountStatuses,status)) return false;
  return run(async db=>{
    // Use the same lock order as platform role changes.
    const admins=await query("SELECT id FROM users WHERE is_admin=1 AND account_status='active' ORDER BY id FOR UPDATE",[],db);
    if (!admins.some(row=>row.id===actor.id)) return false;
    const [user]=await query('SELECT account_status,is_admin FROM users WHERE id=? FOR UPDATE',[target],db);
    if (!user || user.is_admin) return false;
    if (user.account_status===status) return true;
    await query('UPDATE users SET account_status=? WHERE id=?',[status,target],db);
    await query(`INSERT INTO user_account_status_events(user_id,changed_by,previous_status,next_status,changed_at)
      VALUES (?,?,?,?,UTC_TIMESTAMP())`,[target,actor.id,user.account_status,status],db);
    await query('DELETE FROM sessions WHERE user_id=?',[target],db);
    await query("DELETE FROM account_tokens WHERE user_id=? AND purpose='mfa'",[target],db);
    if (status==='inactive') await query('DELETE FROM catalog_mcp_tokens WHERE user_id=?',[target],db);
    return true;
  });
}
