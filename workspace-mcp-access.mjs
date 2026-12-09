import { digest, random, withinLimit } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { escape as e } from './views.mjs';
import { activeAccount } from './user-subscriptions.mjs';
import { workspaceWide } from './location-access.mjs';
import { canAccessFinance, canManageMerchantPayments, canOperateServices } from './permissions.mjs';
import { marketCode, requestByCode, publicOrderState, today } from './laundry-market.mjs';
import { merchantPaymentStore, paymentEnvironment } from './merchant-payments.mjs';

export const scopes={research:'Processor research and public listings',operations:'Laundry fulfillment',finance:'Merchant payments and accounting'};
const knownKind=value=>['quote','order','invoice'].includes(value);
export const mcpToolError=message=>Object.assign(new Error(message),{validation:true});
export const workspaceMcpPath='/workspace/mcp-tools';
const customerPath='/mcp/customer-key';
export const mayUseWorkspaceKey=(user,scope)=>{
  if (!user||!activeAccount(user)||Number(user.paid_workspace)!==1||!user.email_verified_at||!Object.hasOwn(scopes,scope)) return false;
  if (scope==='finance') return ['owner','accounting','accountant'].includes(user.role)&&canAccessFinance(user);
  if (scope==='operations') return ['owner','manager'].includes(user.role)&&canOperateServices(user);
  return ['owner','manager','accounting','accountant'].includes(user.role);
};
export const mayRequestMerchantQuote=user=>user?.role==='owner'&&workspaceWide(user)&&mayUseWorkspaceKey(user,'research');
export const mayCreateMerchantCheckout=user=>user?.role==='owner'&&canManageMerchantPayments(user)&&mayUseWorkspaceKey(user,'finance');

export async function scopedMcpAccess(token,read=query) {
  const hash=digest(token);
  const [row]=await read(`SELECT u.id,u.email,COALESCE(NULLIF(u.display_name,''),u.email) display_name,u.email_verified_at,
    u.account_status,o.id org_id,o.name business,m.role,m.location_scope,k.scope,
    (o.plan_status='legacy' OR (o.plan_status='active' AND o.setup_paid=1)) paid_workspace
    FROM workspace_mcp_keys k JOIN users u ON u.id=k.user_id JOIN organizations o ON o.id=k.org_id
    JOIN memberships m ON m.org_id=k.org_id AND m.user_id=k.user_id WHERE k.token_hash=? AND k.expires_at>UTC_TIMESTAMP()`,[hash]);
  if (row) {
    if (!mayUseWorkspaceKey(row,row.scope)) return null;
    const locations=row.location_scope==='all'?null:await read('SELECT location_id FROM membership_locations WHERE org_id=? AND user_id=?',[row.org_id,row.id]);
    return {workspace:{...row,location_ids:locations?.map(r=>Number(r.location_id))??null}};
  }
  const [customer]=await read(`SELECT resource_kind,resource_id,approved_minor FROM customer_mcp_keys
    WHERE token_hash=? AND expires_at>UTC_TIMESTAMP()`,[hash]);
  return customer?{customer}:null;
}

export function customerMcpForm(kind,code,{authorizeBooking=false}={}) {
  if (!knownKind(kind)||!marketCode(code)) return '';
  const caption=kind==='quote'?
    'A quote key can read this quote. To allow this exact one-time booking through MCP, authorize the displayed quote below.':
    kind==='invoice'?'An invoice key can check this invoice and prepare sandbox checkout links. Payment still requires the hosted checkout.':
      'An order key can read tracking for this order.';
  return `<details class="panel"><summary>Use this record with MCP</summary><p>${e(caption)}</p>
    <form method="post" action="${customerPath}/${kind}" class="stack">
      <input type="hidden" name="code" value="${e(code)}">
      ${authorizeBooking?`<label class="check-row"><input type="checkbox" name="book" value="yes">Authorize booking this exact quote at the displayed total.</label>`:''}
      <button>Create private MCP key</button>
    </form></details>`;
}

export function registerWorkspaceMcpAccess(app,{origin,privatePage,protectedWrite,limit=withinLimit,mutate=transaction,
  readQuote=requestByCode,readOrder=publicOrderState,readInvoice=merchantPaymentStore({origin}).publicOrder}){
  const headers=(req,res,next)=>{
    res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    next();
  };
  const sameOrigin=(req,res,next)=>req.get('Origin')===origin?next():res.sendStatus(403);
  const allowed=(req,res,next)=>Object.keys(scopes).some(scope=>mayUseWorkspaceKey(req.user,scope))?next():res.sendStatus(403);
  const keyPage=(res,token,caption)=>res.page('Private MCP key',`<section class="section narrow"><h1>Private MCP key</h1>
    <p>${e(caption)}</p><p>Use this as a Bearer token at <code>${e(origin+'/mcp')}</code>. Copy it now. It will not be shown again.</p>
    <label>MCP key<input value="${e(token)}" readonly autocomplete="off"></label></section>`);
  app.get(workspaceMcpPath,headers,privatePage,allowed,(req,res)=>res.page('Workspace MCP tools',`<section class="section narrow">
    <h1>Workspace MCP tools</h1><p>Create a credential for the operations you want to authorize. Each key expires in 30 days.
    Creating a key replaces the previous key for that scope. Role and location permissions are checked on each request.</p>
    <form method="post" class="panel stack" action="${workspaceMcpPath}">
    <input type="hidden" name="csrf" value="${e(req.user.csrf)}">
    <label>Scope<select name="scope">${Object.entries(scopes).filter(([scope])=>mayUseWorkspaceKey(req.user,scope))
      .map(([key,title])=>`<option value="${key}">${e(title)}</option>`).join('')}</select></label>
    <button name="action" value="create">Create or rotate key</button><button name="action" value="revoke">Revoke key</button>
    </form></section>`));
  app.post(workspaceMcpPath,headers,privatePage,sameOrigin,protectedWrite,allowed,async(req,res)=>{
    const {scope,action}=req.body??{};
    if (typeof scope!=='string'||!mayUseWorkspaceKey(req.user,scope)||!['create','revoke'].includes(action)) return res.sendStatus(403);
    const token=action==='create'?random():null;
    await mutate(async db=>{
      await db.execute('SELECT user_id FROM memberships WHERE user_id=? AND org_id=? FOR UPDATE',[req.user.id,req.user.org_id]);
      await db.execute('DELETE FROM workspace_mcp_keys WHERE user_id=? AND org_id=? AND scope=?',[req.user.id,req.user.org_id,scope]);
      if (token) await db.execute(`INSERT INTO workspace_mcp_keys(token_hash,org_id,user_id,scope,expires_at)
        VALUES(?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 DAY))`,[digest(token),req.user.org_id,req.user.id,scope]);
    });
    return token?keyPage(res,token,scopes[scope]):res.redirect(303,workspaceMcpPath);
  });
  app.post(customerPath+'/:kind',headers,sameOrigin,async(req,res)=>{
    const kind=req.params.kind;
    const code=req.body?.code;
    if (!knownKind(kind)||!marketCode(code)) return res.sendStatus(404);
    if (!await limit('mcp-customer-issue:'+req.ip,8,900)) return res.sendStatus(429);
    const row=kind==='quote'?await readQuote(code):kind==='order'?await readOrder(code):(await readInvoice(code))?.order;
    if (!row||kind==='invoice'&&row.machine_point_id) return res.sendStatus(404);
    let approved=null;
    if (req.body.book==='yes') {
      if (kind!=='quote'||row.status!=='quoted'||row.contract_id||row.expires_on<today()||!Number.isSafeInteger(row.pricing?.total)) {
        return res.status(422).page('Review booking authorization','<h1>Review booking authorization</h1><p>Authorize an active one-time quote from its private page.</p>');
      }
      approved=row.pricing.total;
    }
    const token=random();
    await mutate(async db=>{
      await db.execute('DELETE FROM customer_mcp_keys WHERE expires_at<=UTC_TIMESTAMP() LIMIT 50');
      await db.execute(`INSERT INTO customer_mcp_keys(token_hash,resource_kind,resource_id,approved_minor,expires_at)
        VALUES(?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 24 HOUR)) ON DUPLICATE KEY UPDATE
        token_hash=VALUES(token_hash),approved_minor=VALUES(approved_minor),expires_at=VALUES(expires_at)`,
      [digest(token),kind,String(row.id),approved]);
    });
    return keyPage(res,token,approved===null?'Limited to this private record for 24 hours.':'Authorized to accept this exact one-time quote for 24 hours. No payment authority.');
  });
}
