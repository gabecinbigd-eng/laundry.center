import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { pool } from '../db.mjs';
import { registerStoreScorecard } from '../store-scorecard-routes.mjs';
import { canCompleteStoreChecklist, canManageScorecard, canViewScorecard } from '../permissions.mjs';
import { checklistItems, photoMime, rankImprovements, readAssessment, readCompletion, readImprovement } from '../store-scorecard.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS0YAAAAASUVORK5CYII=','base64');
const baseline = {cleanliness:'50',lighting:'100',signage:'100',safety:'50',coverage:'100',amenities:'100',
  machines_online:'5',machines_total:'10',notes:''};

test('assessments validate all categories and score uptime from available machines', () => {
  const result = readAssessment(baseline);
  assert.equal(result.ratings.uptime,50);
  assert.equal(result.score,70);
  assert.equal(readAssessment({...baseline,machines_online:'11'}),null);
  assert.equal(readAssessment({...baseline,safety:'101'}),null);
  assert.equal(readAssessment({...baseline,lighting:['10','100']}),null);
  const empty = readAssessment({...baseline,machines_online:'0',machines_total:'0'});
  assert.equal(empty.ratings.uptime,null);
  assert.equal(empty.score,75);
});

test('improvements rank by weighted gain with a ceiling and cost tie-breaker', () => {
  const rows = [
    {id:1,category:'lighting',rating_gain:80,estimated_cost:'12.99'},
    {id:2,category:'safety',rating_gain:90,estimated_cost:'500.00'},
    {id:3,category:'cleanliness',rating_gain:50,estimated_cost:'30.00'},
  ];
  assert.deepEqual(rankImprovements(rows,readAssessment(baseline).ratings).map(row=>[row.id,row.impact]),[[3,10],[2,10],[1,0]]);
  assert.equal(rankImprovements(rows,null)[0].impact,null);
  assert.deepEqual(readImprovement({category:'safety',title:' Check exit latch ',rating_gain:'10',estimated_cost:'25.50'}),
    {category:'safety',title:'Check exit latch',gain:10,cost:'25.50'});
  assert.equal(readImprovement({category:'safety',title:'Check exit latch',rating_gain:'10',estimated_cost:'-25'}),null);
});

test('checklist fields reject missing and duplicate ticks and only accept supported raster photos', () => {
  const items = checklistItems(' Wipe counters \r\n\n Check lights ');
  assert.deepEqual(items,['Wipe counters','Check lights']);
  assert.equal(checklistItems('a'.repeat(181)),null);
  const fields = new FormData();
  fields.append('notes',' Inspected ');
  fields.append('done','0');
  fields.append('done','0');
  assert.equal(readCompletion(fields,items),null);
  fields.delete('done');
  fields.append('done','0');
  fields.append('done','1');
  assert.deepEqual(readCompletion(fields,items),{notes:'Inspected'});
  assert.equal(photoMime(png),'image/png');
  assert.equal(photoMime(png.subarray(0,-1)),null);
  assert.equal(photoMime(Buffer.from('<svg onload=alert(1)>')),null);
});

test('scorecard permissions reserve management for owners and completion for assignees', () => {
  const staff = {id:8,role:'staff',paid_workspace:1};
  assert.equal(canViewScorecard(staff),true);
  assert.equal(canManageScorecard(staff),false);
  assert.equal(canViewScorecard({role:'accounting',paid_workspace:1}),false);
  assert.equal(canManageScorecard({role:'owner',paid_workspace:1}),true);
  assert.equal(canCompleteStoreChecklist(staff,{assigned_to:8}),true);
  assert.equal(canCompleteStoreChecklist(staff,{assigned_to:9}),false);
  assert.equal(canCompleteStoreChecklist(staff,{assigned_to:8,canceled_at:'now'}),false);
});

test('checklist routes snapshot assignments, protect photos, and atomically reject duplicate completion', async () => {
  const origin = 'https://laundrocat.example';
  const path = '/workspace/locations/17/scorecard';
  const owner = {id:7,org_id:1,role:'owner',csrf:'form-csrf',paid_workspace:1};
  const staff = {...owner,id:8,role:'staff'};
  const accounts = {owner,staff,other:{...staff,id:9},outside:{...owner,org_id:2}};
  const definitions = new Map();
  let assignment;
  const photos = [];
  let commits = 0;
  async function execute(sql,values = []) {
    if (sql.startsWith('SELECT * FROM locations')) {
      return [[...(values[0]===1 && values[1]===17?[{id:17,name:'North Store',services:'[]',amenities:'[]'}]:[])]];
    }
    if (sql.startsWith('INSERT INTO store_checklists')) {
      definitions.set(values[1],{items:values[2],photo_required:values[3]});
      return [{affectedRows:1}];
    }
    if (sql.startsWith('SELECT id FROM organizations')) return [[{id:1}]];
    if (sql.startsWith('SELECT u.id,u.email FROM memberships')) return [[...(values[1]===8?[{id:8,email:'staff@example.org'}]:[])]];
    if (sql.startsWith('SELECT items,photo_required FROM store_checklists')) return [[definitions.get(values[1])].filter(Boolean)];
    if (sql.startsWith('INSERT INTO store_checklist_assignments')) {
      const [location_id,shift,items,photo_required,assigned_to,assigned_by,due_on] = values;
      assignment = {id:30,location_id,shift,items,photo_required,assigned_to,assigned_by,due_on,
        assignee:'staff@example.org',assigned_at:'2026-12-08 10:00:00'};
      return [{insertId:assignment.id}];
    }
    if (sql.startsWith('SELECT a.*,u.email AS assignee FROM store_checklist_assignments a')) {
      const allowed = assignment && assignment.location_id===values[0] && assignment.id===values.at(-1) &&
        (values.length===2 || assignment.assigned_to===values[1]);
      return [allowed?[{...assignment}]:[]];
    }
    if (sql.startsWith('SELECT id FROM store_checklist_photos')) return [photos.map(({id})=>({id}))];
    if (sql.startsWith('SELECT content_type,image FROM store_checklist_photos')) {
      return [photos.filter(item=>item.assignment_id===values[0] && item.id===values[1])];
    }
    if (sql.startsWith('INSERT INTO store_checklist_photos')) {
      photos.push({id:photos.length+1,assignment_id:values[0],content_type:values[1],image:values[2]});
      return [{}];
    }
    if (sql.startsWith('UPDATE store_checklist_assignments SET completed_at')) {
      assignment.completed_at = '2026-12-08 11:00:00';
      assignment.completion_notes = values[0];
      return [{}];
    }
    assert.fail('Unexpected SQL: '+sql);
  }
  const original = {execute:pool.execute,getConnection:pool.getConnection};
  pool.execute = execute;
  pool.getConnection = async()=>({execute,beginTransaction:async()=>{},rollback:async()=>{},
    commit:async()=>{commits++;},release:()=>{}});
  const app = express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    req.user = accounts[req.get('Test-Account')];
    res.page = (_,html)=>res.send(html);
    next();
  });
  registerStoreScorecard(app,{origin,privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.body?.csrf===req.user.csrf?next():res.sendStatus(403)});
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const call = (suffix,user,body)=>fetch('http://127.0.0.1:'+server.address().port+path+suffix,{
    method:body?'POST':'GET',headers:{Origin:origin,'Test-Account':user},body,redirect:'manual',
  });
  const edit = items=>new URLSearchParams({items,photo_required:'1',csrf:owner.csrf});
  const upload = attach=>{
    const fields = new FormData();
    fields.append('done','0');
    fields.append('done','1');
    fields.append('csrf',staff.csrf);
    fields.append('notes','Done <before opening>');
    if (attach) fields.append('photos',new Blob([png],{type:'text/html'}),'evidence.png');
    return fields;
  };
  try {
    assert.equal((await call('/checklists/opening','staff',edit('Denied'))).status,403);
    assert.equal((await call('/checklists/opening','owner',edit('Wipe counters\nCheck exit'))).status,303);
    assert.equal((await call('/assignments','owner',new URLSearchParams({
      shift:'opening',assignee:'8',due_on:'2026-12-08',csrf:owner.csrf,
    }))).status,303);
    assert.equal((await call('/checklists/opening','owner',edit('New instructions'))).status,303);
    const item = '/assignments/30';
    assert.match(await (await call(item,'staff')).text(),/Wipe counters/);
    assert.equal((await call(item,'other')).status,404);
    assert.equal((await call(item,'outside')).status,404);
    assert.equal((await call(item+'/complete','staff',upload(false))).status,422);
    assert.equal(photos.length,0);
    assert.equal((await call(item+'/complete','staff',upload(true))).status,303);
    assert.equal((await call(item+'/complete','staff',upload(true))).status,403);
    const report = await (await call(item,'owner')).text();
    assert.match(report,/Completed/);
    assert.match(report,/Done &lt;before opening&gt;/);
    assert.match(report,/Checklist photo 1/);
    const image = await call(item+'/photos/1','owner');
    assert.equal(image.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
    assert.equal((await call(item+'/photos/1','other')).status,404);
    assert.equal((await call(item+'/photos/1','outside')).status,404);
    assert.equal(photos.length,1);
    assert.equal(commits,3);
  } finally {
    Object.assign(pool,original);
    await new Promise(resolve=>server.close(resolve));
  }
});
