import { locationAllowed } from './location-access.mjs';
import express from 'express';
import { query, transaction } from './db.mjs';
import { safeEqual } from './auth.mjs';
import { dateOnly } from './fleet.mjs';
import { findLocation } from './locations.mjs';
import { canCompleteStoreChecklist, canManageScorecard, canViewScorecard } from './permissions.mjs';
import { asJson, checklistItems, photoCount, photoLimit, photoMime, rankImprovements, readAssessment,
  readCompletion, readImprovement, shifts } from './store-scorecard.mjs';
import { assignmentView, scorecardView } from './store-scorecard-views.mjs';

const route = '/workspace/locations/:location/scorecard';
const id = value => typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=2147483647 ? Number(value) : null;
const pathFor = location => '/workspace/locations/'+location.id+'/scorecard';
const historySize = 20;
const assignmentScope = (user,location) => canManageScorecard(user) ?
  {where:'a.location_id=?',args:[location.id]} :
  {where:'a.location_id=? AND a.assigned_to=?',args:[location.id,user.id]};

const atLocation = ` AND (m.location_scope='all' OR EXISTS (SELECT 1 FROM membership_locations grant_row
  WHERE grant_row.user_id=m.user_id AND grant_row.org_id=m.org_id AND grant_row.location_id=?))`;
const staffQuery = `SELECT u.id,u.email FROM memberships m JOIN users u ON u.id=m.user_id
 JOIN organizations o ON o.id=m.org_id WHERE m.org_id=? AND m.role='staff'
 AND (o.plan_status='legacy' OR (o.plan_status='active' AND o.setup_paid=1 AND
  (SELECT COUNT(*) FROM memberships seat WHERE seat.org_id=o.id AND seat.user_id<=u.id
   AND seat.role IN ('staff','manager','technician','engineer','catalog_manager'))<=o.staff_seats))`;

async function findAssignment(user,location,assignmentId,db) {
  if (!assignmentId) return null;
  const {where,args} = assignmentScope(user,location);
  const [row] = await query(`SELECT a.*,u.email AS assignee FROM store_checklist_assignments a
    JOIN users u ON u.id=a.assigned_to WHERE ${where} AND a.id=?`+(db?' FOR UPDATE':''),
  [...args,assignmentId],db);
  return row && {...row,items:asJson(row.items)};
}
const bad = (res,location,message,status=422) => res.status(status).page('Check scorecard details',
  '<section class="section narrow"><h1>Check scorecard details</h1><p>'+message+
  '</p><a href="'+pathFor(location)+'">Return to the scorecard</a></section>');

async function photosFrom(fields) {
  const files = fields.getAll('photos').filter(file=>typeof file==='string' || file.size!==0 || Boolean(file.name));
  if (files.length>photoCount) return null;
  const photos = [];
  for (const file of files) {
    if (typeof file==='string' || !file.size || file.size>photoLimit) return null;
    const bytes = Buffer.from(await file.arrayBuffer());
    const mime = photoMime(bytes);
    if (!mime) return null;
    photos.push({bytes,mime});
  }
  return photos;
}

export function registerStoreScorecard(app,{origin,privatePage,protectedWrite}) {
  app.use(route,privatePage,async (req,res,next)=>{
    if (!canViewScorecard(req.user)) return res.sendStatus(403);
    const locationId = id(req.params.location);
    const location = locationId && locationAllowed(req.user,locationId) && await findLocation(req.user.org_id,locationId);
    if (!location) return res.sendStatus(404);
    req.scoreLocation = location;
    next();
  });
  const owner = (req,res,next) => canManageScorecard(req.user) ? next() : res.sendStatus(403);
  const sameOrigin = (req,res,next) => req.headers.origin===origin ? next() : res.sendStatus(403);

  app.get(route,async(req,res)=>{
    const location = req.scoreLocation;
    const {where,args} = assignmentScope(req.user,location);
    const assessmentsBefore = id(req.query.assessments_before);
    const historyBefore = id(req.query.history_before);
    const manage = canManageScorecard(req.user);
    const [latestRows,assessments,pending,history,definitions,staff,improvements] = await Promise.all([
      query('SELECT * FROM store_assessments WHERE location_id=? ORDER BY id DESC LIMIT 1',[location.id]),
      query(`SELECT a.*,u.email AS recorder FROM store_assessments a JOIN users u ON u.id=a.recorded_by
        WHERE a.location_id=? ${assessmentsBefore?'AND a.id<?':''} ORDER BY a.id DESC LIMIT ${historySize+1}`,
      assessmentsBefore?[location.id,assessmentsBefore]:[location.id]),
      query(`SELECT a.*,u.email AS assignee FROM store_checklist_assignments a JOIN users u ON u.id=a.assigned_to
        WHERE ${where} AND a.completed_at IS NULL AND a.canceled_at IS NULL ORDER BY a.due_on,a.id`,args),
      query(`SELECT a.*,u.email AS assignee FROM store_checklist_assignments a JOIN users u ON u.id=a.assigned_to
        WHERE ${where} AND (a.completed_at IS NOT NULL OR a.canceled_at IS NOT NULL)
        ${historyBefore?'AND a.id<?':''} ORDER BY a.id DESC LIMIT ${historySize+1}`,
      historyBefore?[...args,historyBefore]:args),
      manage ? query('SELECT * FROM store_checklists WHERE location_id=?',[location.id]) : [],
      manage ? query(staffQuery+atLocation+' ORDER BY u.email',[req.user.org_id,location.id]) : [],
      query('SELECT * FROM store_improvements WHERE location_id=? AND completed_at IS NULL',[location.id]),
    ]);
    const latest = latestRows[0] && {...latestRows[0],ratings:asJson(latestRows[0].ratings)};
    const paginate = rows=>({rows:rows.slice(0,historySize),next:rows.length>historySize?rows[historySize-1].id:null});
    res.page('Store Scorecard',scorecardView(req.user,location,{latest,manage,pending,
      assessments:paginate(assessments),history:paginate(history),definitions,staff,
      improvements:rankImprovements(improvements,latest?.ratings),assessmentsBefore,historyBefore}));
  });

  app.post(route+'/assessments',sameOrigin,protectedWrite,owner,async(req,res)=>{
    const location = req.scoreLocation;
    const assessment = readAssessment(req.body);
    if (!assessment) return bad(res,location,'Enter ratings from 0 to 100 and valid machine counts.');
    await query(`INSERT INTO store_assessments(location_id,recorded_by,ratings,score,machines_online,machines_total,notes,recorded_at)
      VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())`,[location.id,req.user.id,JSON.stringify(assessment.ratings),assessment.score,
      assessment.online,assessment.total,assessment.notes]);
    res.redirect(303,pathFor(location)+'#score-trend');
  });

  app.post(route+'/improvements',sameOrigin,protectedWrite,owner,async(req,res)=>{
    const location = req.scoreLocation;
    const improvement = readImprovement(req.body);
    if (!improvement) return bad(res,location,'Enter an improvement, one category, a gain from 1 to 100, and a USD cost.');
    await query(`INSERT INTO store_improvements(location_id,category,title,estimated_cost,rating_gain)
      VALUES (?,?,?,?,?)`,[location.id,improvement.category,improvement.title,improvement.cost,improvement.gain]);
    res.redirect(303,pathFor(location)+'#improvements');
  });
  app.post(route+'/improvements/:improvement/complete',sameOrigin,protectedWrite,owner,async(req,res)=>{
    const location = req.scoreLocation;
    const improvementId = id(req.params.improvement);
    if (!improvementId) return res.sendStatus(404);
    const result = await query(`UPDATE store_improvements SET completed_at=UTC_TIMESTAMP()
      WHERE location_id=? AND id=? AND completed_at IS NULL`,[location.id,improvementId]);
    if (!result.affectedRows) return res.sendStatus(404);
    res.redirect(303,pathFor(location)+'#improvements');
  });

  app.post(route+'/checklists/:shift',sameOrigin,protectedWrite,owner,async(req,res)=>{
    const location = req.scoreLocation;
    const {shift} = req.params;
    if (!shifts.includes(shift)) return res.sendStatus(404);
    const items = checklistItems(req.body.items);
    if (!items) return bad(res,location,'Add 1 to 25 checklist items, each no longer than 180 characters.');
    await query(`INSERT INTO store_checklists(location_id,shift,items,photo_required) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE items=VALUES(items),photo_required=VALUES(photo_required)`,
    [location.id,shift,JSON.stringify(items),req.body.photo_required==='1']);
    res.redirect(303,pathFor(location)+'#checklists');
  });

  app.post(route+'/assignments',sameOrigin,protectedWrite,owner,async(req,res)=>{
    const location = req.scoreLocation;
    const assignee = id(req.body.assignee);
    const {shift} = req.body;
    const due = dateOnly(req.body.due_on);
    if (!assignee || !shifts.includes(shift) || !due) return bad(res,location,'Select an opening or closing checklist, a staff member, and a date.');
    const result = await transaction(async db=>{
      await query('SELECT id FROM organizations WHERE id=? FOR UPDATE',[req.user.org_id],db);
      const [staff] = await query(staffQuery+' AND u.id=?'+atLocation,[req.user.org_id,assignee,location.id],db);
      const [definition] = await query('SELECT items,photo_required FROM store_checklists WHERE location_id=? AND shift=? FOR UPDATE',[location.id,shift],db);
      if (!staff || !definition) return null;
      return query(`INSERT INTO store_checklist_assignments (location_id,shift,items,photo_required,assigned_to,assigned_by,due_on,assigned_at)
        VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())`,[location.id,shift,JSON.stringify(asJson(definition.items)),definition.photo_required,assignee,req.user.id,due],db);
    });
    if (!result) return bad(res,location,'Save the checklist and choose an active staff member in this workspace.');
    res.redirect(303,pathFor(location)+'/assignments/'+result.insertId);
  });

  app.get(route+'/assignments/:assignment',async(req,res)=>{
    const location = req.scoreLocation;
    const assignment = await findAssignment(req.user,location,id(req.params.assignment));
    if (!assignment) return res.sendStatus(404);
    const photos = await query('SELECT id FROM store_checklist_photos WHERE assignment_id=? ORDER BY id',[assignment.id]);
    res.page('Store checklist',assignmentView(req.user,location,assignment,photos));
  });
  app.post(route+'/assignments/:assignment/cancel',sameOrigin,protectedWrite,owner,async(req,res)=>{
    const location = req.scoreLocation;
    const assignmentId = id(req.params.assignment);
    if (!assignmentId) return res.sendStatus(404);
    const result = await query(`UPDATE store_checklist_assignments SET canceled_at=UTC_TIMESTAMP()
      WHERE location_id=? AND id=? AND canceled_at IS NULL AND completed_at IS NULL`,[location.id,assignmentId]);
    if (!result.affectedRows) return res.sendStatus(404);
    res.redirect(303,pathFor(location)+'/assignments/'+assignmentId);
  });

  app.post(route+'/assignments/:assignment/complete',sameOrigin,
    async(req,res,next)=>{
      const assignment = await findAssignment(req.user,req.scoreLocation,id(req.params.assignment));
      if (!assignment) return res.sendStatus(404);
      if (!canCompleteStoreChecklist(req.user,assignment)) return res.sendStatus(403);
      next();
    },express.raw({type:'multipart/form-data',limit:photoCount*photoLimit+64*1024}),
    async(req,res)=>{
      const location = req.scoreLocation;
      const contentType = req.get('content-type');
      if (!Buffer.isBuffer(req.body) || !contentType?.startsWith('multipart/form-data;')) return res.sendStatus(415);
      let fields;
      try {
        fields = await new Response(req.body,{headers:{'Content-Type':contentType}}).formData();
      } catch {
        return res.sendStatus(400);
      }
      if (!safeEqual(fields.get('csrf'),req.user.csrf)) return res.sendStatus(403);
      const photos = await photosFrom(fields);
      if (!photos) return bad(res,location,'Attach up to three JPEG, PNG, or WebP photos of 2 MB each.');
      const result = await transaction(async db=>{
        const assignment = await findAssignment(req.user,location,id(req.params.assignment),db);
        if (!assignment || !canCompleteStoreChecklist(req.user,assignment)) return 409;
        const completion = readCompletion(fields,assignment.items);
        if (!completion || (assignment.photo_required && !photos.length)) return 422;
        for (const {mime,bytes} of photos) {
          await query('INSERT INTO store_checklist_photos(assignment_id,content_type,image) VALUES (?,?,?)',
            [assignment.id,mime,bytes],db);
        }
        await query('UPDATE store_checklist_assignments SET completed_at=UTC_TIMESTAMP(),completion_notes=? WHERE id=?',
          [completion.notes,assignment.id],db);
        return 303;
      });
      if (result===409) return bad(res,location,'The checklist was already completed or canceled.',409);
      if (result===422) return bad(res,location,'Check off all items and attach a photo if the checklist requires one.');
      res.redirect(303,pathFor(location)+'/assignments/'+req.params.assignment);
    });

  app.get(route+'/assignments/:assignment/photos/:photo',async(req,res)=>{
    const assignment = await findAssignment(req.user,req.scoreLocation,id(req.params.assignment));
    const photoId = id(req.params.photo);
    if (!assignment || !photoId) return res.sendStatus(404);
    const [photo] = await query('SELECT content_type,image FROM store_checklist_photos WHERE assignment_id=? AND id=?',
      [assignment.id,photoId]);
    if (!photo) return res.sendStatus(404);
    res.set({'Content-Security-Policy':"default-src 'none'; sandbox",'Cross-Origin-Resource-Policy':'same-origin'});
    res.type(photo.content_type).send(photo.image);
  });
}
