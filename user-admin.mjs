import { publicOrigin } from './public-origin.mjs';
import { random, digest } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { accountRoles, teamRoles, canManageUsers, permitsStaffSeat } from './permissions.mjs';
import { occupiedStaff } from './billing.mjs';
import { sendAccountMail, validEmail } from './account-security.mjs';
import { displayName, grantableLocations, locationAllowed, memberAccess, permittedLocations, positiveId,
  replaceLocationGrants, selectedIds, workspaceWide } from './location-access.mjs';
import { accountStatuses, activeAccount, setAccountStatus, subscriptionInfo } from './user-subscriptions.mjs';
import { escape } from './views.mjs';

export const hidden = (name,value)=>`<input type="hidden" name="${escape(name)}" value="${escape(value)}">`;
export const csrf = user=>hidden('csrf',user.csrf);
export const roleName = role => ({technician:'Technician (legacy)',engineer:'Engineer (legacy)',
  catalog_manager:'Catalog manager (legacy)',manager:'Location admin',accounting:'Accountant',accountant:'Accountant',admin:'Admin'})[role] ||
  (role ? role[0].toUpperCase()+role.slice(1) : '—');
const inviteRoles=['owner',...teamRoles];
const root='/workspace/users';
const accountLabel=value=>accountStatuses[value]||'Active';
function planText(row) {
  const info=subscriptionInfo(row);
  return info.plan==='None'||info.status==='Legacy'?info.plan:info.plan+' · '+info.status;
}
const visibleLocations=(org,db)=>query('SELECT id,name FROM locations WHERE org_id=? ORDER BY name,id',[org],db);

const workspaces = user => user.is_admin
  ? query('SELECT id,name FROM organizations ORDER BY name,id')
  : query('SELECT o.id,o.name FROM organizations o JOIN memberships m ON m.org_id=o.id WHERE m.user_id=? ORDER BY o.name,o.id',[user.id]);
const rolePicker=(roles,selected)=>`<select name="role" aria-label="Role" required>${roles.map(role=>
  `<option value="${escape(role)}" ${role===selected?'selected':''}>${escape(roleName(role))}</option>`).join('')}</select>`;

function locationsPicker(locations,selected=[]) {
  if (!locations.length) return '<p>No locations are available to assign.</p>';
  return `<label>Locations<select name="locations" multiple size="${Math.min(8,locations.length+1)}">
    ${locations.map(row=>`<option value="${row.id}" ${selected.includes(row.id)?'selected':''}>${escape(row.name)}</option>`).join('')}</select></label>
    <label class="check-row"><input type="checkbox" name="all_current" value="1"> All current locations</label>`;
}

function canEditMember(actor,target) {
  return Boolean(target && !target.is_admin && (actor.is_admin || (actor.role==='owner' &&
    (workspaceWide(actor) || (target.role!=='owner' && !workspaceWide(target) &&
      target.location_ids.some(location=>locationAllowed(actor,location)))))));
}
const paidOwner=(actor,workspace)=>Boolean(actor?.is_admin || (actor?.role==='owner' && activeAccount(actor) &&
  (workspace.plan_status==='legacy' || workspace.plan_status==='active' && workspace.setup_paid)));
const bad=(res,status,message)=>res.status(status).page('Check user permissions',
  `<section class="section narrow"><h1>Check user permissions</h1><p role="alert">${escape(message)}</p><a href="${root}">Users and permissions</a></section>`);
const selection=(body,locs)=>body.all_current==='1'?locs.map(row=>row.id):selectedIds(body.locations);

async function acceptInvitation(user,code) {
  const token=digest(code);
  return transaction(async db=>{
    const [record]=await query('SELECT org_id FROM workspace_invites WHERE token_hash=?',[token],db);
    if (!record) return false;
    const [workspace]=await query('SELECT * FROM organizations WHERE id=? FOR UPDATE',[record.org_id],db);
    const [invite]=await query('SELECT * FROM workspace_invites WHERE token_hash=? AND email=? AND expires_at>UTC_TIMESTAMP() FOR UPDATE',
      [token,user.email],db);
    if (!workspace || !invite || !inviteRoles.includes(invite.role) || user.is_admin) return false;
    const inviter=await memberAccess(invite.org_id,invite.created_by,db);
    if (!paidOwner(inviter,workspace)) return false;
    const ids=typeof invite.location_ids==='string'?JSON.parse(invite.location_ids):invite.location_ids||[];
    if (!await grantableLocations(inviter,invite.org_id,ids,db)) return false;
    const existing=await memberAccess(invite.org_id,user.id,db);
    if (existing?.role && !['guest',invite.role].includes(existing.role)) return false;
    if (!permitsStaffSeat(workspace,await occupiedStaff(invite.org_id,db),existing?.role,invite.role)) return false;
    await query(`INSERT INTO memberships(user_id,org_id,role,location_scope) VALUES (?,?,?,'selected')
      ON DUPLICATE KEY UPDATE role=VALUES(role)`,[user.id,invite.org_id,invite.role],db);
    if (!workspaceWide(existing)) {
      for (const loc of ids) await query('INSERT IGNORE INTO membership_locations(user_id,org_id,location_id) VALUES (?,?,?)',
        [user.id,invite.org_id,loc],db);
    }
    await query('UPDATE users SET display_name=COALESCE(display_name,?) WHERE id=?',[invite.invite_name,user.id],db);
    await query('DELETE FROM workspace_invites WHERE token_hash=?',[token],db);
    await query('UPDATE sessions SET org_id=?,csrf=? WHERE token_hash=?',[invite.org_id,random(),user.tokenHash],db);
    return true;
  });
}

export function registerUserAdmin(app,privatePage,protectedWrite) {
  app.get('/workspace/switch',privatePage,async(req,res)=>{
    const orgs=await workspaces(req.user);
    res.page('Switch workspace',`<section class="section narrow"><h1>Switch workspace</h1>
      <form class="panel stack" action="/workspace/switch" method="post">${csrf(req.user)}
      <label>Workspace<select name="org" required>${orgs.map(org=>`<option value="${org.id}" ${org.id===req.user.org_id?'selected':''}>${escape(org.name)}</option>`).join('')}</select></label>
      <button>Open workspace</button></form></section>`);
  });
  app.post('/workspace/switch',protectedWrite,async(req,res)=>{
    const org=positiveId(req.body.org);
    if (!(await workspaces(req.user)).some(item=>item.id===org)) return res.sendStatus(403);
    await query('UPDATE sessions SET org_id=?,csrf=? WHERE token_hash=? AND user_id=?',[org,random(),req.user.tokenHash,req.user.id]);
    res.redirect(303,'/workspace');
  });

  app.get('/account/profile',privatePage,(req,res)=>{
    res.page('Your profile',`<section class="section narrow"><h1>Your profile</h1><p>${escape(req.user.email)}</p>
      <form class="panel stack" method="post" action="/account/profile">${csrf(req.user)}
      <label>Display name<input name="name" value="${escape(req.user.display_name)}" maxlength="150" autocomplete="name" required></label>
      <button>Save name</button></form><p><a href="/account/security">Account security</a></p></section>`);
  });
  app.post('/account/profile',protectedWrite,async(req,res)=>{
    const name=displayName(req.body.name);
    if (!name) return bad(res,422,'Enter a display name of up to 150 characters.');
    await query('UPDATE users SET display_name=? WHERE id=?',[name,req.user.id]);
    res.redirect(303,'/account/profile');
  });

  app.get(root,privatePage,async(req,res)=>{
    const {user}=req;
    if (!canManageUsers(user)) return res.sendStatus(403);
    const [users,locations,subscriptions]=await Promise.all([
      user.is_admin?query('SELECT id,email,display_name,is_admin,account_status FROM users ORDER BY COALESCE(display_name,email),email'):
        query(`SELECT u.id,u.email,u.display_name,u.is_admin,u.account_status,m.role,m.location_scope FROM memberships m JOIN users u ON u.id=m.user_id
          WHERE m.org_id=? ORDER BY COALESCE(u.display_name,u.email),u.email`,[user.org_id]),
      visibleLocations(user.org_id),
      query(`SELECT m.user_id,o.name,o.plan_status,o.stripe_customer,o.stripe_subscription FROM memberships m
        JOIN organizations o ON o.id=m.org_id WHERE (?=1 OR m.org_id=?) ORDER BY o.name`,[user.is_admin?1:0,user.org_id]),
    ]);
    const plans=Map.groupBy(subscriptions,row=>row.user_id);
    const rows=workspaceWide(user)?users:(await Promise.all(users.map(async target=>({
      ...target,access:await memberAccess(user.org_id,target.id),
    })))).filter(row=>canEditMember(user,row.access) || row.id===user.id);
    const roles=inviteRoles;
    res.page('Users and permissions',`<section class="section"><h1>Users and permissions</h1>
      <p><a href="/workspace">Workspace</a> · <a href="/workspace/switch">Switch workspace</a></p>
      <div class="panel part-grid"><table><thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Account status</th><th scope="col">Workspace subscriptions</th></tr></thead><tbody>
      ${rows.map(row=>`<tr><th scope="row"><a href="${root}/${row.id}">${escape(row.display_name||row.email)}</a></th>
        <td>${escape(row.email)}</td><td>${escape(row.is_admin?'Admin':roleName(row.role))}</td>
        <td>${escape(accountLabel(row.account_status))}</td>
        <td>${(plans.get(row.id)||[]).map(plan=>`<small>${escape(plan.name)} · ${escape(planText(plan))}</small>`).join('')||'No workspace subscription'}</td></tr>`).join('')}</tbody></table></div>
      <h2>Invite someone to ${escape(user.name)}</h2>
      <form class="panel stack" action="${root}/invite" method="post">${csrf(user)}
      <label>Name<input name="name" maxlength="150" autocomplete="name" required></label>
      <label>Account email<input name="email" type="email" maxlength="254" required></label>
      <label>Role ${rolePicker(roles,'staff')}</label>${locationsPicker(permittedLocations(user,locations))}
      <p>Only selected locations are included. Co-owners can manage those locations and grant access within them. All current locations does not include future locations.</p><button>Send invitation</button></form></section>`);
  });

  app.get(root+'/:id',privatePage,async(req,res)=>{
    const target=positiveId(req.params.id),{user}=req;
    if (!target || !canManageUsers(user)) return res.sendStatus(403);
    const [identity]=await query('SELECT id,email,display_name,is_admin,account_status FROM users WHERE id=?',[target]);
    if (!identity) return res.sendStatus(404);
    const rows=await query(`SELECT m.org_id,m.role,m.location_scope,o.name,o.plan_status,o.stripe_customer,o.stripe_subscription,o.staff_seats FROM memberships m JOIN organizations o ON o.id=m.org_id
      WHERE m.user_id=? AND (?=1 OR o.id=?) ORDER BY o.name`,[target,user.is_admin?1:0,user.org_id]);
    const records=await Promise.all(rows.map(async row=>{
      const access=await memberAccess(row.org_id,target);
      const locations=permittedLocations(user,await visibleLocations(row.org_id));
      return {...row,access,locations,visible:permittedLocations(access,locations),
        editable:row.location_scope!=='all' && canEditMember(user,access) && (workspaceWide(user) || row.role!=='owner')};
    }));
    if (!user.is_admin && !records.some(row=>workspaceWide(user) || row.editable || target===user.id)) return res.sendStatus(404);
    const tiles=records.map(row=>{
      const plan=subscriptionInfo(row);
      return `<article class="panel"><h2>${escape(row.name)}</h2>
      <p>Subscription · ${escape(planText(row))}${plan.seats===null?'':` · ${plan.seats} paid staff seats`}</p>
      <p>${escape(roleName(row.role))}${row.location_scope==='all'?' · All workspace locations':''}</p>
      <ul>${row.visible.map(location=>`<li>${escape(location.name)}</li>`).join('')||'<li>No assigned locations</li>'}</ul>
      ${row.editable?`<form class="stack" action="${root}/${target}/access" method="post">${csrf(user)}${hidden('org',row.org_id)}
        ${workspaceWide(user)&&target!==user.id?`<label>Role ${rolePicker(accountRoles.includes(row.role)?accountRoles:[...accountRoles,row.role],row.role)}</label>`:
        hidden('role',row.role)}
        ${locationsPicker(row.locations,row.visible.map(location=>location.id))}
        <button>Save location access</button></form>`:''}</article>`;
    }).join('');
    res.page('User details',`<section class="section"><p><a href="${root}">Users and permissions</a></p>
      <h1>${escape(identity.display_name||identity.email)}</h1><p>${escape(identity.email)} · ${escape(accountLabel(identity.account_status))}</p>
      ${user.is_admin && !identity.is_admin?`<form class="panel stack" action="${root}/${target}/status" method="post">${csrf(user)}
        <label>Account status<select name="status">
          ${Object.entries(accountStatuses).map(([value,label])=>`<option value="${value}" ${value===identity.account_status?'selected':''}>${label}</option>`).join('')}
        </select></label>
        <p>Demo allows preview access. Inactive blocks sign-in. Active uses the workspace subscription and assigned permissions.</p>
        <button>Save account status</button></form>`:''}
      ${user.is_admin && target!==user.id?`<form class="panel stack" action="${root}/${target}/platform" method="post">${csrf(user)}
        <label>Platform permissions<select name="platform"><option value="member" ${identity.is_admin?'':'selected'}>Workspace member</option>
        <option value="admin" ${identity.is_admin?'selected':''}>Admin</option></select></label>
        <p>Platform Admin grants access to every workspace and location. Use the Location admin workspace role for access limited to selected locations.</p><button>Save platform permissions</button></form>`:''}
      ${tiles||'<p>No workspace memberships.</p>'}</section>`);
  });

  app.post(root+'/:id/status',protectedWrite,async(req,res)=>{
    if (!req.user.is_admin) return res.sendStatus(403);
    const target=positiveId(req.params.id),status=req.body.status;
    if (typeof status!=='string' || !Object.hasOwn(accountStatuses,status)) return bad(res,422,'Choose Demo, Inactive, or Active.');
    if (!await setAccountStatus(req.user,target,status)) return bad(res,403,'Account status can be changed for workspace members.');
    return res.redirect(303,root+'/'+target);
  });

  app.post(root+'/:id/platform',protectedWrite,async(req,res)=>{
    const target=positiveId(req.params.id),value=req.body.platform;
    if (!req.user.is_admin || !target || target===req.user.id || !['admin','member'].includes(value)) return res.sendStatus(403);
    const saved=await transaction(async db=>{
      const admins=await query('SELECT id FROM users WHERE is_admin=1 ORDER BY id FOR UPDATE',[],db);
      if (!admins.some(row=>row.id===req.user.id)) return false;
      const [existing]=await query('SELECT is_admin,account_status FROM users WHERE id=? FOR UPDATE',[target],db);
      if (!existing) return false;
      const enabled=value==='admin';
      if (enabled && !activeAccount(existing)) return false;
      if (Boolean(existing.is_admin)!==enabled) {
        await query('UPDATE users SET is_admin=? WHERE id=?',[enabled,target],db);
        await query('DELETE FROM sessions WHERE user_id=?',[target],db);
        await query("DELETE FROM account_tokens WHERE user_id=? AND purpose='mfa'",[target],db);
        if (!enabled) await query('DELETE FROM catalog_mcp_tokens WHERE user_id=?',[target],db);
      }
      return true;
    });
    return saved?res.redirect(303,root+'/'+target):res.sendStatus(404);
  });

  app.post(root+'/:id/access',protectedWrite,async(req,res)=>{
    const {user}=req,target=positiveId(req.params.id),org=positiveId(req.body.org),role=req.body.role;
    if (!target || !org || !canManageUsers(user) || (!user.is_admin && org!==user.org_id)) return res.sendStatus(403);
    const result=await transaction(async db=>{
      const [workspace]=await query('SELECT * FROM organizations WHERE id=? FOR UPDATE',[org],db);
      const actor=workspace && await memberAccess(org,user.id,db);
      const member=workspace && await memberAccess(org,target,db);
      if (!workspace || !paidOwner(actor,workspace) || !member?.role || !canEditMember(actor,member) ||
        member.location_scope==='all' || (!workspaceWide(actor) && role!==member.role) ||
        (!accountRoles.includes(role) && role!==member.role)) return 403;
      if (!permitsStaffSeat(workspace,await occupiedStaff(org,db),member.role,role)) return 409;
      const locs=permittedLocations(actor,await visibleLocations(org,db));
      const ids=selection(req.body,locs);
      if (!await grantableLocations(actor,org,ids,db) || (role==='guest' && ids.length)) return 422;
      await query('UPDATE memberships SET role=? WHERE user_id=? AND org_id=?',[role,target,org],db);
      await replaceLocationGrants(actor,org,ids,{target,existing:member.location_ids},db);
      return 303;
    });
    return result===303?res.redirect(303,root+'/'+target):
      bad(res,result,result===409?'A paid staff seat is required.':'Check the workspace, role, and selected locations.');
  });

  app.post(root+'/invite',protectedWrite,async(req,res)=>{
    const {user}=req,org=user.org_id,role=req.body.role,name=displayName(req.body.name);
    const email=typeof req.body.email==='string'?req.body.email.trim().toLowerCase():'';
    if (!canManageUsers(user)) return res.sendStatus(403);
    if (!name || !validEmail(email) || !inviteRoles.includes(role)) return bad(res,422,'Enter the invitee name, email, and role.');
    const code=random();
    const result=await transaction(async db=>{
      const [workspace]=await query('SELECT * FROM organizations WHERE id=? FOR UPDATE',[org],db);
      const actor=workspace && await memberAccess(org,user.id,db);
      if (!workspace || !paidOwner(actor,workspace)) return 403;
      const locs=permittedLocations(actor,await visibleLocations(org,db)),ids=selection(req.body,locs);
      if (!await grantableLocations(actor,org,ids,db)) return 422;
      const [identity]=await query('SELECT id,is_admin FROM users WHERE email=?',[email],db);
      if (identity?.is_admin) return 403;
      const existing=identity && await memberAccess(org,identity.id,db);
      if (existing?.role && !['guest',role].includes(existing.role)) return 409;
      if (!permitsStaffSeat(workspace,await occupiedStaff(org,db),existing?.role,role)) return 409;
      await query('DELETE FROM workspace_invites WHERE org_id=? AND email=?',[org,email],db);
      await query(`INSERT INTO workspace_invites(token_hash,org_id,email,role,created_by,expires_at,invite_name,location_ids)
        VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY),?,?)`,[digest(code),org,email,role,user.id,name,JSON.stringify(ids)],db);
      return 201;
    });
    if (result!==201) return bad(res,result,result===409?'Check the existing membership or available paid staff seats.':'Check your role and the selected locations.');
    const link=new URL('/workspace/invite/'+code,publicOrigin()).href;
    const sent=await sendAccountMail(email,'LaundroCat workspace invitation',
      'Hello '+name+',\n\nSign in or create an account with this email address, then accept your invitation within seven days:\n'+link);
    res.set('Referrer-Policy','no-referrer');
    return res.status(201).page('Invitation ready',`<section class="section narrow"><h1>Invitation ready</h1>
      <p>${sent?'Invitation emailed to':'Copy this one-time link for'} ${escape(email)}. It expires in seven days.</p>
      <label>Invitation link<input readonly value="${escape(link)}"></label><p><a href="${root}">Back to users</a></p></section>`);
  });

  app.get('/workspace/invite/:code',async(req,res)=>{
    const {code}=req.params;
    if (!/^[a-f0-9]{64}$/.test(code)) return res.sendStatus(404);
    const path='/workspace/invite/'+code;
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    if (!req.user) return res.redirect(303,'/login?next='+encodeURIComponent(path));
    if (!req.user.email_verified_at) return res.redirect(303,'/account/security?next='+encodeURIComponent(path));
    const [invite]=await query(`SELECT o.name,i.role,i.location_ids,i.org_id FROM workspace_invites i JOIN organizations o ON o.id=i.org_id
      WHERE i.token_hash=? AND i.email=? AND i.expires_at>UTC_TIMESTAMP()`,[digest(code),req.user.email]);
    if (!invite) return bad(res,404,'Use the email address that received the invitation.');
    const selected=typeof invite.location_ids==='string'?JSON.parse(invite.location_ids):invite.location_ids||[];
    const names=(await visibleLocations(invite.org_id)).filter(row=>selected.includes(row.id)).map(row=>row.name);
    res.page('Join workspace',`<section class="section narrow"><h1>Join ${escape(invite.name)}</h1>
      <p>Role ${escape(roleName(invite.role))}</p><p>${escape(names.join(', ')||'No locations assigned')}</p>
      <form method="post" action="${path}">${csrf(req.user)}<button>Accept invitation</button></form></section>`);
  });
  app.post('/workspace/invite/:code',protectedWrite,async(req,res)=>{
    if (!/^[a-f0-9]{64}$/.test(req.params.code)) return res.sendStatus(404);
    if (!req.user.email_verified_at) return res.sendStatus(403);
    if (!await acceptInvitation(req.user,req.params.code)) return bad(res,422,'The invitation is unavailable or its access changed.');
    res.redirect(303,'/workspace');
  });
}
