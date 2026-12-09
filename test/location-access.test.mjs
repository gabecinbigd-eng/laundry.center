import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { digest } from '../auth.mjs';
import { pool } from '../db.mjs';
import { canGrantLocationAccess, grantableLocations, locationAllowed, newLocationGrants, replaceLocationGrants, selectedIds } from '../location-access.mjs';
import { registerUserAdmin } from '../user-admin.mjs';
import { registerLocationFinance } from '../location-finance-routes.mjs';
import { locationEditor } from '../views.mjs';

test('selected location access never implies access to a new site',async()=>{
  const owner={id:1,role:'owner',location_ids:null};
  const scoped={id:2,role:'owner',location_ids:[4,8]};
  const staff={id:3,role:'staff',location_ids:[4,8]};
  assert.equal(locationAllowed(owner,9),true);
  assert.equal(locationAllowed(staff,4),true);
  assert.equal(locationAllowed(staff,9),false);
  assert.equal(canGrantLocationAccess(staff),false);
  assert.equal(canGrantLocationAccess({role:'manager',location_ids:[4]}),false);
  assert.deepEqual(newLocationGrants(owner,[]),[]);
  assert.deepEqual(newLocationGrants(scoped,[3]),[3,2]);
  assert.deepEqual(selectedIds(['4','4','8']),[4,8]);
  assert.equal(selectedIds([{}]),null);
  assert.equal(await grantableLocations(scoped,1,[9],{execute:async()=>assert.fail('No query for out-of-scope locations')}),false);
  const changes=[];
  await replaceLocationGrants(scoped,1,[8],{target:3,existing:[4,9]},{
    async execute(sql,args){changes.push([sql.split(' ')[0],args]);return [{}];},
  });
  assert.deepEqual(changes,[['DELETE',[3,1,4]],['INSERT',[3,1,8]]]);
  const form=locationEditor(owner,undefined,[],[{id:3,role:'staff',display_name:'Staff member'}]);
  assert.match(form,/name="team" multiple/);
  assert.doesNotMatch(form,/value="3" selected/);
});

test('admin and invitation flows keep permissions explicit across separate owner workspaces',async()=>{
  const original={execute:pool.execute,getConnection:pool.getConnection};
  const users=new Map([
    [1,{email:'owner@app.test',is_admin:0,display_name:'Primary'}],
    [2,{email:'bookkeeper@app.test',is_admin:0,display_name:null,account_status:'active'}],
    [3,{email:'admin@app.test',is_admin:1,display_name:'Admin'}],
    [4,{email:'partner@app.test',is_admin:0,display_name:null}],
  ]);
  const people=new Map([['10:1',{role:'owner',location_scope:'all'}],['20:1',{role:'owner',location_scope:'all'}]]);
  const locs={10:[{id:100,name:'North shop'},{id:101,name:'West shop'}],20:[{id:200,name:'South shop'}]};
  const grants=new Map();
  const emails=new Map([
    [digest('b'.repeat(64)),{org_id:10,email:'bookkeeper@app.test',created_by:1,role:'accounting',location_ids:'[100]',invite_name:'Jane Bookkeeper'}],
    [digest('c'.repeat(64)),{org_id:20,email:'bookkeeper@app.test',created_by:1,role:'accounting',location_ids:'[200]',invite_name:'Jane'}],
    [digest('e'.repeat(64)),{org_id:10,email:'partner@app.test',created_by:1,role:'owner',location_ids:'[101]',invite_name:'Partner'}],
    [digest('d'.repeat(64)),{org_id:20,email:'bookkeeper@app.test',created_by:1,role:'owner',location_ids:'[200]',invite_name:'Jane'}],
  ]);
  let signouts=0;
  const wrap=rows=>[rows];
  const brief=(user)=>({id:user,...users.get(user)});
  async function execute(sql,args=[]) {
    if (sql.startsWith('SELECT org_id FROM workspace_invites')) return wrap([emails.get(args[0])].filter(Boolean));
    if (sql.startsWith('SELECT * FROM organizations')) return wrap([{plan_status:'legacy'}]);
    if (sql.startsWith('SELECT * FROM workspace_invites')) return wrap([emails.get(args[0])].filter(row=>row?.email===args[1]));
    if (sql.startsWith('SELECT u.is_admin,m.role')) return wrap([{is_admin:users.get(args[1]).is_admin,...people.get(args.join(':'))}]);
    if (sql.startsWith('SELECT location_id FROM membership_locations')) {
      return wrap((grants.get(args.join(':'))||[]).map(location_id=>({location_id})));
    }
    if (sql.startsWith('SELECT COUNT(*) AS seats')) return wrap([{seats:0}]);
    if (sql.startsWith('SELECT id FROM locations WHERE org_id=? AND id IN')) return wrap(locs[args[0]].filter(row=>args.slice(1).includes(row.id)));
    if (sql.startsWith('SELECT id,name FROM locations')) return wrap(locs[args[0]]);
    if (sql.startsWith('INSERT INTO memberships')) {
      people.set(args[1]+':'+args[0],{role:args[2],location_scope:'selected'});
      return [{}];
    }
    if (sql.startsWith('INSERT IGNORE INTO membership_locations')) {
      const k=args[1]+':'+args[0];
      grants.set(k,[...new Set([...(grants.get(k)||[]),args[2]])]);
      return [{}];
    }
    if (sql.startsWith('UPDATE users SET display_name=COALESCE')) {users.get(args[1]).display_name??=args[0];return [{}];}
    if (sql.startsWith('UPDATE users SET display_name=')) {users.get(args[1]).display_name=args[0];return [{}];}
    if (sql.startsWith('DELETE FROM workspace_invites')) {emails.delete(args[0]);return [{}];}
    if (sql.startsWith('UPDATE sessions SET')) return [{}];
    if (sql.startsWith('SELECT id,email,display_name,is_admin,account_status FROM users WHERE')) return wrap([brief(args[0])]);
    if (sql.startsWith('SELECT m.org_id,m.role')) {
      return wrap([...people].filter(([key])=>key.endsWith(':'+args[0]))
        .map(([key,value])=>({org_id:Number(key.split(':')[0]),name:key.startsWith('10:')?'First owner':'Second owner',plan_status:key.startsWith('10:')?'active':'past_due',stripe_subscription:'sub_example',staff_seats:3,...value})));
    }
    if (sql.startsWith('SELECT id FROM users WHERE is_admin=1')) return wrap([{id:3}]);
    if (sql.startsWith('SELECT account_status,is_admin FROM users')) return wrap([users.get(args[0])]);
    if (sql.startsWith('UPDATE users SET account_status')) {users.get(args[1]).account_status=args[0];return [{}];}
    if (sql.startsWith('INSERT INTO user_account_status_events')) return [{}];
    if (sql.startsWith('SELECT is_admin,account_status FROM users')) return wrap([users.get(args[0])]);
    if (sql.startsWith('UPDATE users SET is_admin')) {users.get(args[1]).is_admin=Number(args[0]);return [{}];}
    if (sql.startsWith('DELETE FROM sessions')) {signouts++;return [{}];}
    if (sql.startsWith('DELETE FROM account_tokens') || sql.startsWith('DELETE FROM catalog_mcp_tokens')) return [{}];
    assert.fail('Unexpected SQL: '+sql);
  }
  pool.execute=execute;
  pool.getConnection=async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}});
  const app=express();
  const sessions={
    owner:{...brief(1),org_id:10,role:'owner',location_ids:null},
    accounting:{...brief(2),org_id:10,role:'accounting',location_ids:[100],email_verified_at:'yes'},
    partner:{...brief(4),org_id:10,role:'guest',location_ids:[],email_verified_at:'yes'},
    admin:{...brief(3),org_id:10,is_admin:1,location_ids:null},
  };
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const who=sessions[req.get('Test-Role')];
    req.user=who && {...who,csrf:'t',tokenHash:'test',paid_workspace:1};
    res.page=(_,html)=>res.send(html);
    next();
  });
  const privatePage=(req,res,next)=>req.user?next():res.sendStatus(401);
  const write=(req,res,next)=>req.user && req.body?.csrf==='t'?next():res.sendStatus(403);
  registerUserAdmin(app,privatePage,write);
  registerLocationFinance(app,{origin:'https://laundrocat.example',privatePage,protectedWrite:write});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const api=(path,role,body)=>fetch('http://127.0.0.1:'+server.address().port+path,{
    headers:{'Test-Role':role},redirect:'manual',method:body?'POST':'GET',
    body:body?new URLSearchParams({csrf:'t',...body}):undefined,
  });
  try {
    assert.equal((await api('/workspace/invite/'+'b'.repeat(64),'accounting',{})).status,303);
    assert.equal((await api('/workspace/invite/'+'c'.repeat(64),'accounting',{})).status,303);
    assert.equal((await api('/workspace/invite/'+'d'.repeat(64),'accounting',{})).status,422);
    assert.equal((await api('/workspace/invite/'+'e'.repeat(64),'partner',{})).status,303);
    assert.deepEqual(people.get('10:4'),{role:'owner',location_scope:'selected'});
    assert.deepEqual(grants.get('10:4'),[101]);
    assert.deepEqual(grants.get('10:2'),[100]);
    assert.deepEqual(grants.get('20:2'),[200]);
    assert.equal(users.get(2).display_name,'Jane Bookkeeper');
    assert.equal((await api('/workspace/locations/101/financials','accounting')).status,404);
    assert.equal((await api('/account/profile','accounting',{name:'Jane A.'})).status,303);
    const detail=await (await api('/workspace/users/2','admin')).text();
    assert.match(detail,/North shop/);
    assert.match(detail,/South shop/);
    assert.match(detail,/Jane A\./);
    assert.match(detail,/value="admin"/);
    assert.match(detail,/LaundroCat Workspace · Active/);
    assert.match(detail,/LaundroCat Workspace · Past due/);
    assert.match(detail,/value="demo"/);
    const ownerDetails=await (await api('/workspace/users/1','admin')).text();
    assert.match(ownerDetails,/North shop/);
    assert.match(ownerDetails,/West shop/);
    assert.match(ownerDetails,/South shop/);
    assert.equal((await api('/workspace/users/2/status','owner',{status:'inactive'})).status,403);
    assert.equal((await api('/workspace/users/2/status','admin',{status:'demo'})).status,303);
    assert.equal((await api('/workspace/users/2/platform','admin',{platform:'admin'})).status,404);
    assert.equal((await api('/workspace/users/2/status','admin',{status:'active'})).status,303);
    assert.equal((await api('/workspace/users/2/platform','owner',{platform:'admin'})).status,403);
    assert.equal((await api('/workspace/users/2/platform','admin',{platform:'admin'})).status,303);
    assert.equal(users.get(2).is_admin,1);
    assert.equal(signouts,3);
  } finally {
    Object.assign(pool,original);
    await new Promise(resolve=>server.close(resolve));
  }
});
