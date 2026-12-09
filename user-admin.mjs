import { random, digest } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { accountRoles, teamRoles, canManageUsers, permitsStaffSeat } from './permissions.mjs';
import { occupiedStaff } from './billing.mjs';
import { sendAccountMail, validEmail } from './account-security.mjs';
import { escape } from './views.mjs';

export const hidden = (name, value) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`;
export const csrf = user => hidden('csrf', user.csrf);
export const roleName = role => ({ technician: 'Technician (legacy)', engineer: 'Engineer (legacy)', catalog_manager: 'Catalog manager (legacy)' })[role] ||
  (role ? role[0].toUpperCase() + role.slice(1) : 'Admin');

const workspaceList = user => user.is_admin
  ? query('SELECT id,name FROM organizations ORDER BY name,id')
  : query('SELECT o.id,o.name FROM organizations o JOIN memberships m ON m.org_id=o.id WHERE m.user_id=? ORDER BY o.name,o.id',[user.id]);

const positiveId = value => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;
const rolePicker = (roles, selected) => `<select name="role" aria-label="Role" required>${roles.map(role =>
  `<option value="${role}" ${role === selected ? 'selected' : ''}>${escape(roleName(role))}</option>`).join('')}</select>`;

export function registerUserAdmin(app, privatePage, protectedWrite) {
  app.get('/workspace/switch', privatePage, async (req,res) => {
    const orgs = await workspaceList(req.user);
    res.page('Switch workspace',`<section class="section narrow"><h1>Switch workspace</h1>
      <form class="panel stack" action="/workspace/switch" method="post">${csrf(req.user)}
      <label>Workspace<select name="org" required>${orgs.map(org =>
        `<option value="${org.id}" ${org.id === req.user.org_id ? 'selected' : ''}>${escape(org.name)}</option>`).join('')}</select></label>
        <button>Open workspace</button></form></section>`);
  });
  app.post('/workspace/switch', protectedWrite, async (req,res) => {
    const org = positiveId(req.body.org);
    const allowed = (await workspaceList(req.user)).some(item => item.id === org);
    if (!allowed) return res.sendStatus(403);
    await query('UPDATE sessions SET org_id=?,csrf=? WHERE token_hash=? AND user_id=?',[org,random(),req.user.tokenHash,req.user.id]);
    res.redirect(303,'/workspace');
  });

  app.get('/workspace/users', privatePage, async (req,res) => {
    if (!canManageUsers(req.user)) return res.sendStatus(403);
    const { user } = req;
    const roles = user.is_admin ? accountRoles : teamRoles;
    const rows = user.is_admin
      ? await query(`SELECT u.id,u.email,u.is_admin,m.org_id,m.role,o.name FROM users u
          LEFT JOIN memberships m ON m.user_id=u.id LEFT JOIN organizations o ON o.id=m.org_id ORDER BY u.email,o.name`)
      : await query(`SELECT u.id,u.email,u.is_admin,m.org_id,m.role FROM memberships m
          JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY u.email`,[user.org_id]);
    res.page('Users and permissions',`<section class="section"><h1>Users and permissions</h1>
      <p><a href="/workspace">Workspace</a> · <a href="/workspace/switch">Switch workspace</a></p>
      <div class="panel part-grid"><table><thead><tr><th scope="col">Email</th><th scope="col">Workspace</th><th scope="col">Role</th><th scope="col">Permissions</th></tr></thead><tbody>
      ${rows.map(row => `<tr><th scope="row">${escape(row.email)}</th><td>${escape(row.name || user.name)}</td>
        <td>${escape(row.is_admin ? 'Admin' : roleName(row.role))}</td><td>${row.is_admin || (!user.is_admin && ['owner','guest'].includes(row.role)) || !row.org_id
          ? '—' : `<form action="/workspace/users" method="post">${csrf(user)}${hidden('email',row.email)}${hidden('org',row.org_id)}
            ${rolePicker(user.is_admin ? roles : ['guest',...roles],row.role)} <button>Save role</button></form>`}</td></tr>`).join('')}</tbody></table></div>
      <h2>Invite a workspace user</h2>
      <form class="panel stack" action="/workspace/users" method="post">${csrf(user)}
      <label>Account email<input name="email" type="email" maxlength="254" required></label>${hidden('invite','1')}
      ${user.is_admin ? `<label>Workspace<select name="org" required>${(await workspaceList(user)).map(org => `<option value="${org.id}" ${org.id===user.org_id?'selected':''}>${escape(org.name)}</option>`).join('')}</select></label>` : hidden('org',user.org_id)}
      <label>Role ${rolePicker(teamRoles,'staff')}</label><button>Create invitation</button></form></section>`);
  });

  app.get('/workspace/invite/:code', async (req,res) => {
    const {code}=req.params;
    if (!/^[a-f0-9]{64}$/.test(code)) return res.sendStatus(404);
    const path='/workspace/invite/'+code;
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    if (!req.user) return res.redirect(303,'/login?next='+encodeURIComponent(path));
    if (!req.user.email_verified_at) return res.redirect(303,'/account/security?next='+encodeURIComponent(path));
    const [invite]=await query(`SELECT o.name,i.role FROM workspace_invites i JOIN organizations o ON o.id=i.org_id
      WHERE i.token_hash=? AND i.email=? AND i.expires_at>UTC_TIMESTAMP()`,[digest(code),req.user.email]);
    if (!invite) return res.status(404).page('Invitation unavailable','<h1>Invitation unavailable</h1><p>Use the account invited by the workspace owner.</p>');
    res.page('Join workspace',`<section class="section narrow"><h1>Join ${escape(invite.name)}</h1>
      <p>Role ${escape(roleName(invite.role))}</p><form method="post" action="${path}">${csrf(req.user)}<button>Accept invitation</button></form></section>`);
  });
  app.post('/workspace/invite/:code',protectedWrite,async (req,res) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.code)) return res.sendStatus(404);
    if (!req.user.email_verified_at) return res.sendStatus(403);
    const token=digest(req.params.code);
    const accepted=await transaction(async db=>{
      const [record]=await query('SELECT org_id FROM workspace_invites WHERE token_hash=?',[token],db);
      if (!record) return false;
      const [workspace]=await query('SELECT * FROM organizations WHERE id=? FOR UPDATE',[record.org_id],db);
      const [invite]=await query(`SELECT i.*,u.is_admin,m.role AS inviter_role FROM workspace_invites i
        JOIN users u ON u.id=i.created_by LEFT JOIN memberships m ON m.user_id=u.id AND m.org_id=i.org_id
        WHERE i.token_hash=? AND i.email=? AND i.expires_at>UTC_TIMESTAMP() FOR UPDATE`,[token,req.user.email],db);
      if (!workspace || !invite || invite.role==='owner' || (!invite.is_admin &&
          (invite.inviter_role!=='owner' || (workspace.plan_status!=='legacy' &&
            (workspace.plan_status!=='active' || !workspace.setup_paid))))) return false;
      const [existing]=await query('SELECT role FROM memberships WHERE user_id=? AND org_id=?',[req.user.id,invite.org_id],db);
      if (existing && existing.role!=='guest') return false;
      if (!permitsStaffSeat(workspace,await occupiedStaff(invite.org_id,db),existing?.role,invite.role)) return false;
      await query(`INSERT INTO memberships(user_id,org_id,role) VALUES (?,?,?) ON DUPLICATE KEY UPDATE role=VALUES(role)`,
        [req.user.id,invite.org_id,invite.role],db);
      await query('DELETE FROM workspace_invites WHERE token_hash=?',[token],db);
      await query('UPDATE sessions SET org_id=?,csrf=? WHERE token_hash=?',[invite.org_id,random(),req.user.tokenHash],db);
      return true;
    });
    if (!accepted) return res.status(422).page('Invitation unavailable','<h1>Invitation unavailable</h1><a href="/workspace/switch">View your workspaces</a>');
    res.redirect(303,'/workspace');
  });

  app.post('/workspace/users', protectedWrite, async (req,res) => {
    const { user } = req;
    const org = positiveId(req.body.org);
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const role = req.body.role;
    if (!canManageUsers(user) || (!user.is_admin && org !== user.org_id)) return res.sendStatus(403);
    if (!org || !validEmail(email) || !(user.is_admin ? accountRoles : ['guest',...teamRoles]).includes(role)) return res.sendStatus(422);
    const inviteCode = req.body.invite === '1' ? random() : null;
    if (inviteCode && !teamRoles.includes(role)) return res.sendStatus(422);
    const result = await transaction(async db => {
      const [workspace] = await query('SELECT * FROM organizations WHERE id=? FOR UPDATE',[org],db);
      if (!workspace) return 404;
      const [actor] = await query(`SELECT u.is_admin,m.role FROM users u LEFT JOIN memberships m
        ON m.user_id=u.id AND m.org_id=? WHERE u.id=?`,[org,user.id],db);
      if (!actor?.is_admin && (actor?.role!=='owner' || (workspace.plan_status!=='legacy' &&
        (workspace.plan_status!=='active' || !workspace.setup_paid)))) return 403;
      if (!actor.is_admin && role === 'owner') return 403;
      const [target] = await query('SELECT id,is_admin FROM users WHERE email=?',[email],db);
      if (target?.is_admin) return 403;
      if (inviteCode) {
        if (!permitsStaffSeat(workspace,await occupiedStaff(org,db),null,role)) return 409;
        await query('DELETE FROM workspace_invites WHERE org_id=? AND email=?',[org,email],db);
        await query(`INSERT INTO workspace_invites(token_hash,org_id,email,role,created_by,expires_at)
          VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY))`,[digest(inviteCode),org,email,role,user.id],db);
        return 201;
      }
      if (!target) return 404;
      const [existing] = await query('SELECT role FROM memberships WHERE user_id=? AND org_id=?',[target.id,org],db);
      if (!existing || !actor.is_admin && existing.role==='owner') return 403;
      if (!actor.is_admin && existing.role==='guest' && role!=='guest') return 403;
      if (workspace.plan_status!=='legacy' && (role==='owner' || existing.role==='owner') && existing.role!==role) return 403;
      if (!permitsStaffSeat(workspace,await occupiedStaff(org,db),existing.role,role)) return 409;
      await query(`INSERT INTO memberships (user_id,org_id,role) VALUES (?,?,?)
        ON DUPLICATE KEY UPDATE role=VALUES(role)`,[target.id,org,role],db);
      await query('DELETE FROM workspace_invites WHERE org_id=? AND email=?',[org,email],db);
      return 303;
    });
    if (result === 404) return res.status(404).page('Account or workspace missing','<h1>Account or workspace missing</h1><p>Check the email address. The user must create an account before you can grant access.</p><a href="/workspace/users">Back to users</a>');
    if (result === 201) {
      const link = new URL('/workspace/invite/'+inviteCode,process.env.PUBLIC_URL || 'http://localhost:3000').href;
      const sent = await sendAccountMail(email,'LaundroCat workspace invitation',
        'Sign in or create an account with this email address, then accept your invitation within seven days:\n'+link);
      res.set('Referrer-Policy','no-referrer');
      return res.status(201).page('Invitation ready',`<section class="section narrow"><h1>Invitation ready</h1>
        <p>${sent?'Invitation emailed to':'Share this one-time link with'} ${escape(email)}. It expires in seven days.</p>
        <label>Invitation link<input readonly value="${escape(link)}"></label><p><a href="/workspace/users">Back to users</a></p></section>`);
    }
    if (result === 409) return res.status(409).page('Staff seats required','<h1>Staff seats required</h1><p>Add a paid seat or free an existing seat.</p><a href="/workspace/billing">Subscription billing</a>');
    if (result !== 303) return res.sendStatus(result);
    res.redirect(303,'/workspace/users');
  });
}
