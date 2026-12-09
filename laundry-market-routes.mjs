import { random, digest, withinLimit } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { positiveId, locationAllowed, workspaceWide } from './location-access.mjs';
import { canConfigureServices, canOperateServices } from './permissions.mjs';
import { escape as e } from './views.mjs';
import { bagBarcode } from './laundry-barcode.mjs';
import { marketListings, marketListing, submitMarketRequest, requestByCode, marketDesk, templates, orderDetails,
  saveMarketProfile, checkInsurance, quoteMarketRequest, declineRequest, acceptMarketQuote, contractAction, changeMarketOrder,
  publicOrderState, customerFeedback, driverJobs, driverAction, buyerRequests, marketInput } from './laundry-market.mjs';
import { marketDirectory, listing, publicRequest, publicTracking, marketDeskView, marketOrderView, driverView, buyerView,
  insuranceView, mcpAccessView, marketRoot, customerRoot, trackingRoot, marketPath } from './laundry-market-views.mjs';

const scopeRoot='/workspace/locations/:location/marketplace';
const privateHeaders=(req,res,next)=>{
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
  next();
};
const allowed=fn=>(req,res,next)=>fn(req.user)?next():res.sendStatus(403);
const owner=user=>canConfigureServices(user)&&workspaceWide(user)&&Boolean(user.is_admin||user.email_verified_at);
const manager=user=>canOperateServices(user)&&['owner','manager'].includes(user?.role)||Boolean(user?.is_admin);
const errPage=(res,error)=>{
  if (!error.marketInput) throw error;
  return res.status(422).page('Check laundry marketplace details',`<section class="section narrow"><h1>Check details</h1>
    <p role="alert">${e(error.message)}</p><p><a href="${marketRoot}">Find laundry services</a></p></section>`);
};

export function registerLaundryMarket(app,{origin,privatePage,protectedWrite,read=query,limit=withinLimit}){
  const sameOrigin=(req,res,next)=>req.get('Origin')===origin?next():res.sendStatus(403);
  const throttle=(name,max)=>async(req,res,next)=>
    await limit('laundry-market:'+name+':'+req.ip,max,900)?next():res.set('Retry-After','900').sendStatus(429);
  const save=(perform,onError=errPage)=>async(req,res)=>{
    try {return await perform(req,res);} catch(error) {return onError(res,error,req);}
  };
  const publicListing=async(req,res,next)=>{
    const record=await marketListing(req.params.slug,read);
    if (!record) return res.sendStatus(404);
    req.marketListing=record;
    next();
  };
  app.get(marketRoot,throttle('list',150),async(req,res)=>{
    const term=typeof req.query.q==='string'?req.query.q.trim().slice(0,100):'';
    res.page('Find local laundry services',marketDirectory(await marketListings(term,read),term),marketRoot);
  });
  app.get(marketRoot+'/:slug',throttle('detail',150),publicListing,(req,res)=>
    res.page(req.marketListing.name+' laundry services',listing(req.marketListing,origin),marketRoot+'/'+req.marketListing.slug));
  app.get(marketRoot+'/:slug/embed',privateHeaders,throttle('embed',150),publicListing,(req,res)=>{
    res.set('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors https: http:; form-action 'none'");
    res.removeHeader('X-Frame-Options');
    return res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${e(req.marketListing.name)} laundry services</title><link rel="stylesheet" href="/styles.css"></head>
      <body><main class="wrap">${listing(req.marketListing,origin,{embed:true})}</main></body></html>`);
  });
  app.post(marketRoot+'/:slug/request',privateHeaders,sameOrigin,throttle('request',8),publicListing,save(async(req,res)=>{
    const code=await submitMarketRequest(req.marketListing.slug,req.body,null);
    return res.redirect(303,customerRoot+code);
  },(res,error,req)=>error.marketInput?res.status(422).page('Request a laundry quote',
    listing(req.marketListing,origin,{error:error.message,values:req.body})):errPage(res,error)));

  app.get(customerRoot+':code',privateHeaders,throttle('request-read',120),async(req,res)=>{
    const row=await requestByCode(req.params.code);
    return row?res.page('Laundry quote request',publicRequest(row)):res.sendStatus(404);
  });
  app.post(customerRoot+':code',privateHeaders,sameOrigin,throttle('accept',8),save(async(req,res)=>{
    await acceptMarketQuote(req.params.code,req.body.contract);
    return res.redirect(303,customerRoot+req.params.code);
  },async(res,error,req)=>{
    if (!error.marketInput) throw error;
    const row=await requestByCode(req.params.code);
    return row?res.status(422).page('Check quote',publicRequest(row,error.message)):res.sendStatus(404);
  }));
  app.get(trackingRoot+':code',privateHeaders,throttle('track',120),async(req,res)=>{
    const row=await publicOrderState(req.params.code);
    return row?res.page('Track laundry order',publicTracking(row,req.params.code)):res.sendStatus(404);
  });
  app.post(trackingRoot+':code',privateHeaders,sameOrigin,throttle('feedback',8),save(async(req,res)=>{
    await customerFeedback(req.params.code,req.body);
    return res.redirect(303,trackingRoot+req.params.code);
  }));

  const scoped=[privateHeaders,privatePage,allowed(manager),async(req,res,next)=>{
    const location=positiveId(req.params.location);
    if (!location||!locationAllowed(req.user,location)) return res.sendStatus(404);
    const [site]=await read('SELECT id,name FROM locations WHERE id=? AND org_id=?',[location,req.user.org_id]);
    if (!site) return res.sendStatus(404);
    req.marketSite=site;
    next();
  }];
  const edit=[...scoped,sameOrigin,protectedWrite];
  const desk=async(req,res,error='')=>{
    const location=req.marketSite.id;
    const [data,available]=await Promise.all([marketDesk(req.user,location),templates(location,read)]);
    return res.page('Laundry marketplace desk',marketDeskView(req.user,req.marketSite,{...data,templates:available},error));
  };
  const deskError=(res,error,req)=>error.marketInput?desk(req,res.status(422),error.message):errPage(res,error);
  const orderView=async(req,res,error='')=>{
    const key=positiveId(req.params.order);
    const data=key&&await orderDetails(req.user,req.marketSite.id,key);
    return data?res.page('Marketplace order',marketOrderView(req.user,req.marketSite,data,error)):res.sendStatus(404);
  };
  app.get(scopeRoot,...scoped,(req,res)=>desk(req,res));
  app.post(scopeRoot+'/profile',...edit,allowed(canConfigureServices),save(async(req,res)=>{
    await saveMarketProfile(req.user,req.marketSite.id,req.body);
    return res.redirect(303,marketPath(req.marketSite.id));
  },deskError));
  app.post(scopeRoot+'/requests/:key',...edit,save(async(req,res)=>{
    const key=positiveId(req.params.key);
    if (!key||!['quote','decline'].includes(req.body.action)) return res.sendStatus(422);
    if (req.body.action==='decline') {
      if (!await declineRequest(req.user,req.marketSite.id,key)) return res.sendStatus(409);
    } else await quoteMarketRequest(req.user,req.marketSite.id,key,req.body);
    return res.redirect(303,marketPath(req.marketSite.id));
  },deskError));
  app.post(scopeRoot+'/contracts/:key',...edit,allowed(canConfigureServices),save(async(req,res)=>{
    const key=positiveId(req.params.key);
    if (!key||!['generate','end'].includes(req.body.action)) return res.sendStatus(422);
    await contractAction(req.user,req.marketSite.id,key,req.body.action,req.body.expected);
    return res.redirect(303,marketPath(req.marketSite.id));
  },deskError));
  app.get(scopeRoot+'/orders/:order',...scoped,(req,res)=>orderView(req,res));
  app.post(scopeRoot+'/orders/:order',...edit,save(async(req,res)=>{
    const key=positiveId(req.params.order);
    if (!key) return res.sendStatus(404);
    await changeMarketOrder(req.user,req.marketSite.id,key,req.body);
    return res.redirect(303,marketPath(req.marketSite.id)+'/orders/'+key);
  },(res,error,req)=>error.marketInput?orderView(req,res.status(422),error.message):errPage(res,error)));
  app.get(scopeRoot+'/orders/:order/bags/:code.svg',...scoped,async(req,res)=>{
    const key=positiveId(req.params.order);
    const svg=bagBarcode(req.params.code);
    const [row]=key&&svg?await read(`SELECT b.id FROM laundry_market_bags b JOIN laundry_market_orders o ON o.id=b.order_id
      JOIN laundry_market_profiles p ON p.id=o.profile_id WHERE b.code=? AND o.id=? AND p.org_id=? AND p.location_id=?`,
    [req.params.code,key,req.user.org_id,req.marketSite.id]):[];
    if (!row) return res.sendStatus(404);
    res.set('Content-Security-Policy',"default-src 'none'; sandbox");
    return res.attachment('laundry-bag-'+req.params.code+'.svg').type('image/svg+xml').send(svg);
  });

  const driver=[privateHeaders,privatePage,allowed(canOperateServices)];
  app.get('/workspace/laundry-driver',...driver,async(req,res)=>res.page('Assigned laundry stops',driverView(req.user,await driverJobs(req.user))));
  app.post('/workspace/laundry-driver/:key',...driver,sameOrigin,protectedWrite,save(async(req,res)=>{
    const key=positiveId(req.params.key);
    if (!key||!['collect','complete'].includes(req.body.action)) return res.sendStatus(422);
    await driverAction(req.user,key,req.body);
    return res.redirect(303,'/workspace/laundry-driver');
  },async(res,error,req)=>error.marketInput?res.status(422).page('Check driver stop',driverView(req.user,await driverJobs(req.user),error.message)):
    errPage(res,error)));

  const buyer=[privateHeaders,privatePage,allowed(owner)];
  const buyerRoot='/workspace/marketplace/outsource';
  app.get(buyerRoot,...buyer,async(req,res)=>res.page('Outsourcing requests',buyerView(await buyerRequests(req.user))));
  app.get(buyerRoot+'/:slug',...buyer,publicListing,(req,res)=>res.page('Request outsourcing capacity',
    listing(req.marketListing,origin,{user:req.user,values:{customer:req.user.display_name,email:req.user.email,business:req.user.name}})));
  app.post(buyerRoot+'/:slug',...buyer,sameOrigin,protectedWrite,throttle('outsource',8),publicListing,save(async(req,res)=>{
    const code=await submitMarketRequest(req.marketListing.slug,{...req.body,segment:'laundry'},
      {org:req.user.org_id,user:req.user.id,source:'outsourcing'});
    return res.redirect(303,customerRoot+code);
  }));
  const admin=[privateHeaders,privatePage,allowed(user=>Boolean(user?.is_admin))];
  const insurance='/catalog/marketplace-insurance';
  const review=async(req,res,error='')=>res.page('Review marketplace insurance',insuranceView(req.user,
    await read('SELECT id,name,insurance_reference,insurance_until,insurance_verified FROM laundry_market_profiles ORDER BY insurance_verified,id DESC LIMIT 100'),error));
  app.get(insurance,...admin,(req,res)=>review(req,res));
  app.post(insurance+'/:key',...admin,sameOrigin,protectedWrite,save(async(req,res)=>{
    const key=positiveId(req.params.key);
    if (!key||!['approve','revoke'].includes(req.body.approval)) return res.sendStatus(422);
    if (!await checkInsurance(key,req.body.reference,req.body.until,req.body.approval==='approve',req.user.id)) {
      throw marketInput('Insurance evidence changed or expired. Review the current evidence.');
    }
    return res.redirect(303,insurance);
  },(res,error,req)=>error.marketInput?review(req,res.status(422),error.message):errPage(res,error)));
  const mcp='/workspace/marketplace/mcp';
  app.get(mcp,...buyer,(req,res)=>res.page('Marketplace MCP access',mcpAccessView(req.user)));
  app.post(mcp,...buyer,sameOrigin,protectedWrite,save(async(req,res)=>{
    if (!req.user.email_verified_at||!['create','revoke'].includes(req.body.action)) return res.sendStatus(403);
    const key=req.body.action==='create'?random():null;
    await transaction(async db=>{
      await query('DELETE FROM laundry_market_mcp_keys WHERE user_id=? AND org_id=?',[req.user.id,req.user.org_id],db);
      if (key) await query(`INSERT INTO laundry_market_mcp_keys(token_hash,org_id,user_id,expires_at)
        VALUES(?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 DAY))`,[digest(key),req.user.org_id,req.user.id],db);
    });
    return key?res.page('Marketplace MCP key',mcpAccessView(req.user,key)):res.redirect(303,mcp);
  }));
}
