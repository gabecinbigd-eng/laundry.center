import { locationAllowed } from './location-access.mjs';
import { random, withinLimit } from './auth.mjs';
import { validCode } from './account-security.mjs';
import { query, transaction } from './db.mjs';
import { dateOnly, todayDate } from './fleet.mjs';
import { findLocation } from './locations.mjs';
import { canOperateServices, canConfigureServices } from './permissions.mjs';
import { minorUnits } from './payment-connectors.mjs';
import { acceptIntake, changeServiceOrder, clean, fulfillmentModes, id, quantity, readIntake, readTemplate, serviceError,
  serviceProfit } from './location-services.mjs';
import { deliverServiceNotification, readRoute, setServiceStop } from './service-dispatch.mjs';
import { serviceDesk, serviceErrorPage, serviceIntakePage, serviceOrderPage, serviceTrackingPage } from './location-services-views.mjs';

const route='/workspace/locations/:location/services';
const pathFor=loc=>'/workspace/locations/'+loc.id+'/services';
const activeTemplates=(loc,db)=>query(`SELECT t.* FROM service_templates t LEFT JOIN service_cleaners c ON c.id=t.cleaner_id AND c.location_id=t.location_id
  WHERE t.location_id=? AND t.active=1 AND (t.kind='wash_fold' OR c.active=1) ORDER BY t.name`,[loc],db);

export function registerLocationServices(app,{origin,privatePage,protectedWrite,limit=withinLimit,notify=deliverServiceNotification}) {
  const sameOrigin=(req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const configure=(req,res,next)=>canConfigureServices(req.user)?next():res.sendStatus(403);
  const wrapped=fn=>async(req,res)=>{
    try { return await fn(req,res); } catch(error) {
      if (error.code==='SERVICE_INPUT' || error.code==='ER_DUP_ENTRY') {
        return res.status(error.code==='SERVICE_INPUT'?422:409).page('Check service details',
          serviceErrorPage(error.code==='SERVICE_INPUT'?error.message:'This name or route position is already in use.',
            req.serviceLocation?pathFor(req.serviceLocation):req.path));
      }
      throw error;
    }
  };
  const notifyEvent=async event=>{
    if (event) {
      try { await notify(event,origin); } catch { /* An unsent job remains in the queue. */ }
    }
  };

  app.use(['/services/location','/service-order'],(req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    next();
  });
  const publicLimit=(action,max,seconds)=>async(req,res,next)=>{
    if (!await limit('location-services:'+action+':'+req.ip,max,seconds)) return res.set('Retry-After',String(seconds)).sendStatus(429);
    next();
  };
  const publicPage='/services/location/:code';
  const publicLocation=async(req,res,next)=>{
    if (!validCode(req.params.code)) return res.sendStatus(404);
    const [location]=await query(`SELECT id,org_id,name,services_code,address_line_1,address_line_2,city,region
      FROM locations WHERE services_code=?`,[req.params.code]);
    if (!location) return res.sendStatus(404);
    req.publicServiceLocation=location;
    next();
  };
  app.get(publicPage,publicLimit('read',80,300),publicLocation,async(req,res)=>{
    const location=req.publicServiceLocation;
    res.page('Order laundry services',serviceIntakePage(location,await activeTemplates(location.id)));
  });
  app.post(publicPage,sameOrigin,publicLimit('submit',8,900),publicLocation,wrapped(async(req,res)=>{
    if (!await limit('location-services:store:'+req.params.code,60,3600)) return res.set('Retry-After','3600').sendStatus(429);
    const location=req.publicServiceLocation, input=readIntake(req.body||{});
    if (!input) return res.status(422).page('Check order',serviceIntakePage(location,await activeTemplates(location.id),null,req.body,
      'Check your contact details, service selection, address and requested dates.'));
    const order=await acceptIntake(location,input,null);
    await notifyEvent(order.event);
    return res.redirect(303,'/service-order/'+order.tracking_code);
  }));
  app.get('/service-order/:code',publicLimit('tracking',80,300),async(req,res)=>{
    if (!validCode(req.params.code)) return res.sendStatus(404);
    const [order]=await query(`SELECT o.id,o.status,o.pricing,o.total_minor,l.name AS location FROM service_orders o
      JOIN locations l ON l.id=o.location_id WHERE o.tracking_code=?`,[req.params.code]);
    if (!order) return res.sendStatus(404);
    const stops=await query(`SELECT s.kind,s.completed_at,r.route_on,r.window_start,r.window_end FROM service_route_stops s
      JOIN service_routes r ON r.id=s.route_id WHERE s.order_id=?`,[order.id]);
    res.page('Track laundry order',serviceTrackingPage(order,stops));
  });

  app.use(route,privatePage,async(req,res,next)=>{
    if (!canOperateServices(req.user)) return res.sendStatus(403);
    const idValue=id(req.params.location);
    const loc=idValue && locationAllowed(req.user,idValue) && await findLocation(req.user.org_id,idValue);
    if (!loc) return res.sendStatus(404);
    req.serviceLocation=loc;
    next();
  });
  const write=[sameOrigin,protectedWrite];
  const desk=async(req,res,projection)=>{
    const loc=req.serviceLocation;
    const day=dateOnly(req.query.day)||todayDate();
    const [orders,templates,cleaners,routes,stops,staff]=await Promise.all([
      query(`SELECT id,customer,pricing,status,fulfillment,total_minor,tags,created_at FROM service_orders WHERE location_id=? AND marketplace_managed=0
        ORDER BY (status IN ('completed','canceled')),id DESC LIMIT 150`,[loc.id]),
      query('SELECT * FROM service_templates WHERE location_id=? ORDER BY name',[loc.id]),
      query('SELECT * FROM service_cleaners WHERE location_id=? ORDER BY name',[loc.id]),
      query(`SELECT r.*,u.email AS driver FROM service_routes r LEFT JOIN users u ON u.id=r.driver_id
        WHERE r.location_id=? AND route_on=? ORDER BY window_start,id`,[loc.id,day]),
      query(`SELECT s.*,o.customer,o.address,o.status FROM service_route_stops s JOIN service_routes r ON r.id=s.route_id
        JOIN service_orders o ON o.id=s.order_id AND o.location_id=r.location_id
        WHERE r.location_id=? AND r.route_on=? ORDER BY s.route_id,s.position`,[loc.id,day]),
      query(`SELECT u.id,u.email FROM users u JOIN memberships m ON m.user_id=u.id
        WHERE m.org_id=? AND m.role='staff' AND (m.location_scope='all' OR EXISTS(SELECT 1 FROM membership_locations ml
          WHERE ml.user_id=m.user_id AND ml.org_id=m.org_id AND ml.location_id=?)) ORDER BY u.email`,[loc.org_id,loc.id]),
    ]);
    return res.page('Location services',serviceDesk(req.user,loc,{orders,templates,cleaners,routes,stops,staff,day,projection}));
  };
  app.get(route,(req,res)=>desk(req,res));
  app.get(route+'/intake',async(req,res)=>{
    res.page('New service order',serviceIntakePage(req.serviceLocation,await activeTemplates(req.serviceLocation.id),req.user));
  });
  app.post(route+'/intake',...write,wrapped(async(req,res)=>{
    const loc=req.serviceLocation,input=readIntake(req.body||{});
    if (!input) return res.status(422).page('Check order',serviceIntakePage(loc,await activeTemplates(loc.id),req.user,req.body,
      'Check your contact details, service selection, address and requested dates.'));
    const order=await acceptIntake(loc,input,req.user.id);
    await notifyEvent(order.event);
    res.redirect(303,pathFor(loc)+'/orders/'+order.id);
  }));

  app.post(route+'/public',...write,configure,wrapped(async(req,res)=>{
    const loc=req.serviceLocation,action=req.body.action;
    if (!['enable','disable'].includes(action)) throw serviceError('Choose an order page setting.');
    await query(action==='enable'?'UPDATE locations SET services_code=COALESCE(services_code,?) WHERE id=? AND org_id=?':
      'UPDATE locations SET services_code=NULL WHERE id=? AND org_id=?',
    action==='enable'?[random(),loc.id,loc.org_id]:[loc.id,loc.org_id]);
    res.redirect(303,pathFor(loc));
  }));

  app.post(route+'/templates',...write,configure,wrapped(async(req,res)=>{
    const loc=req.serviceLocation, record=readTemplate(req.body), key=id(req.body.template);
    if (!record || (req.body.template && !key)) throw serviceError('Enter pricing, and select a cleaner and commission for dry cleaning.');
    await transaction(async db=>{
      const [site]=await query('SELECT finance_currency FROM locations WHERE id=? AND org_id=? FOR UPDATE',[loc.id,loc.org_id],db);
      if (!site) throw serviceError('Location unavailable.');
      if (record.cleaner) {
        const [cleaner]=await query('SELECT id FROM service_cleaners WHERE location_id=? AND id=? FOR UPDATE',[loc.id,record.cleaner],db);
        if (!cleaner) throw serviceError('Choose a cleaner for this location.');
      }
      const values=[record.cleaner,record.kind,record.name,site.finance_currency,record.unit,record.minimum,record.pickupFee,record.deliveryFee,record.commission,record.active];
      if (key) {
        const result=await query(`UPDATE service_templates SET cleaner_id=?,kind=?,name=?,currency=?,unit_minor=?,minimum_minor=?,
          pickup_minor=?,delivery_minor=?,commission_bps=?,active=? WHERE id=? AND location_id=?`,[...values,key,loc.id],db);
        if (!result.affectedRows) throw serviceError('Pricing template unavailable.');
      } else {
        await query(`INSERT INTO service_templates(location_id,cleaner_id,kind,name,currency,unit_minor,minimum_minor,pickup_minor,delivery_minor,commission_bps,active)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`,[loc.id,...values],db);
      }
    });
    res.redirect(303,pathFor(loc)+'#prices');
  }));

  app.post(route+'/cleaners',...write,configure,wrapped(async(req,res)=>{
    const loc=req.serviceLocation,name=clean(req.body.name,150),contact=clean(req.body.contact??'',254),key=id(req.body.cleaner);
    if (!name || contact===null || (req.body.cleaner && !key)) throw serviceError('Enter the cleaner name and optional contact details.');
    const active=req.body.active==='1';
    if (key) {
      const result=await query('UPDATE service_cleaners SET name=?,contact=?,active=? WHERE id=? AND location_id=?',[name,contact,active,key,loc.id]);
      if (!result.affectedRows) return res.sendStatus(404);
    } else {
      await query('INSERT INTO service_cleaners(location_id,name,contact,active) VALUES (?,?,?,?)',[loc.id,name,contact,active]);
    }
    res.redirect(303,pathFor(loc)+'#cleaners');
  }));

  app.post(route+'/profit',...write,configure,wrapped(async(req,res)=>{
    const selected=id(req.body.template);
    const [template]=selected?await query('SELECT * FROM service_templates WHERE id=? AND location_id=?',[selected,req.serviceLocation.id]):[];
    const units=template && quantity(req.body.units,template.kind);
    const cost=minorUnits(req.body.cost||'0');
    const mode=req.body.fulfillment;
    if (!template || !units || cost===null || cost<0 || typeof mode!=='string' || !Object.hasOwn(fulfillmentModes,mode)) throw serviceError('Choose a template and enter valid quantity and operating costs.');
    return desk(req,res,{template,units,cost,mode,...serviceProfit(template,units,cost,mode)});
  }));

  app.post(route+'/routes',...write,wrapped(async(req,res)=>{
    const loc=req.serviceLocation,record=readRoute(req.body);
    if (!record) throw serviceError('Enter a route date, name and local time window.');
    await transaction(async db=>{
      if (record.driver) {
        const [staff]=await query( `SELECT m.user_id FROM memberships m WHERE m.user_id=? AND m.org_id=? AND m.role='staff'
          AND (m.location_scope='all' OR EXISTS(SELECT 1 FROM membership_locations ml
            WHERE ml.user_id=m.user_id AND ml.org_id=m.org_id AND ml.location_id=?)) FOR UPDATE`,
          [record.driver,loc.org_id,loc.id],db);
        if (!staff) throw serviceError('Choose a staff member in this workspace.');
      }
      await query('INSERT INTO service_routes(location_id,route_on,label,driver_id,window_start,window_end) VALUES (?,?,?,?,?,?)',
        [loc.id,record.date,record.label,record.driver,record.start,record.end],db);
    });
    res.redirect(303,pathFor(loc)+'?day='+record.date+'#dispatch');
  }));

  app.get(route+'/orders/:order',async(req,res)=>{
    const loc=req.serviceLocation,key=id(req.params.order);
    const [order]=key?await query(`SELECT o.*,c.name AS cleaner,c.contact FROM service_orders o
      LEFT JOIN service_cleaners c ON c.id=o.cleaner_id AND c.location_id=o.location_id WHERE o.id=? AND o.location_id=?`,[key,loc.id]):[];
    if (!order) return res.sendStatus(404);
    const [events,stops,routes]=await Promise.all([
      query('SELECT * FROM service_order_events WHERE order_id=? ORDER BY id DESC',[key]),
      query(`SELECT s.*,r.label,r.route_on,r.window_start,r.window_end FROM service_route_stops s
        JOIN service_routes r ON r.id=s.route_id WHERE s.order_id=? AND r.location_id=?`,[key,loc.id]),
      query(`SELECT * FROM service_routes WHERE location_id=? AND route_on>=DATE_SUB(UTC_DATE(),INTERVAL 1 DAY)
        ORDER BY route_on,window_start,id LIMIT 150`,[loc.id]),
    ]);
    res.page('Service order',serviceOrderPage(req.user,loc,order,{events,stops,routes}));
  });
  app.post(route+'/orders/:order/change',...write,wrapped(async(req,res)=>{
    const loc=req.serviceLocation,key=id(req.params.order);
    const result=key && await changeServiceOrder(loc.id,key,req.user.id,req.body);
    if (!result) return res.sendStatus(404);
    await notifyEvent(result.event);
    res.redirect(303,pathFor(loc)+'/orders/'+key);
  }));
  app.post(route+'/orders/:order/stop',...write,wrapped(async(req,res)=>{
    const loc=req.serviceLocation,key=id(req.params.order);
    const result=key && await setServiceStop(loc.id,key,req.user.id,req.body);
    if (!result) return res.sendStatus(404);
    await notifyEvent(result.event);
    res.redirect(303,pathFor(loc)+'/orders/'+key);
  }));
}
