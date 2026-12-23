import {previewMode,previewGuard} from './preview.mjs';
import { canonicalRedirect,laundryOrigin,legacyOrigin,publicOrigin } from './public-origin.mjs';
import { termsPage,privacyPage } from './legal-pages.mjs';
import { registerSocialSignIn } from './social-signin.mjs';
import { createServer } from 'node:http';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { query, transaction } from './db.mjs';
import { categories, search, model, saveKit, allSlugs, brands, seriesForBrand, modelChoices, serialSuggestions } from './catalog.mjs';
import { currentUser, digest, random, passwordHash, safeEqual, withinLimit } from './auth.mjs';
import { answerQuestion } from './ai.mjs';
import { handleMcp } from './mcp.mjs';
import { registerWorkspaceMcpAccess } from './workspace-mcp-access.mjs';
import { serviceHistory, reportIssue, advanceOrder } from './service.mjs';
import { canGrantLocationAccess, locationAllowed, memberAccess, newLocationGrants, newLocationTeam, permittedLocations, scopedSql, selectedIds, workspaceWide } from './location-access.mjs';
import { listLocations, findLocation, readLocation, saveLocation } from './locations.mjs';
import { addDevice } from './devices.mjs';
import { dateOnly, fleetAssets, fleetMaintenance, maintenanceAlert, readPurchase, todayDate } from './fleet.mjs';
import { locationEquipmentReport, maintenanceCalendar, purchaseEditor } from './fleet-views.mjs';
import { serialInput } from './serial-lookup.mjs';
import * as view from './views.mjs';
import { canOperate, canManageLocations, canViewParts, canEditPurchases, canManageDocumentVault } from './permissions.mjs';
import { registerGroupPurchases } from './group-purchase-routes.mjs';
import { registerDocumentVault } from './document-vault-routes.mjs';
import { renewalCount } from './document-vault.mjs';
import { registerLaundryMarket } from './laundry-market-routes.mjs';
import { marketSlugs } from './laundry-market.mjs';
import { registerLocationServices } from './location-services-routes.mjs';
import { registerEquipmentFinancing } from './equipment-financing-routes.mjs';
import { registerAccounting } from './accounting-routes.mjs';
import { registerMerchantPayments, registerMerchantWebhook } from './merchant-payment-routes.mjs';
import { registerPaymentSavings } from './payment-savings-routes.mjs';
import { registerProviderAcquisition } from './provider-acquisition-admin.mjs';
import { registerPaymentResearch } from './payment-research-routes.mjs';
import { registerFinancingDirectory } from './financing-directory-routes.mjs';
import { registerLocationFinance } from './location-finance-routes.mjs';
import { registerMachineSupport } from './machine-support-routes.mjs';
import { registerStoreScorecard } from './store-scorecard-routes.mjs';
import { registerBillingRoutes, stripeWebhook } from './billing-routes.mjs';
import { registerAccountRoutes, emailVerification, mfaChallenge } from './account-routes.mjs';
import { validEmail, validPassword } from './account-security.mjs';
import { userMaySignIn } from './user-subscriptions.mjs';
import { registerAgentAdmin } from './agent-admin.mjs';
import { registerUserAdmin } from './user-admin.mjs';
import { registerMcpAccess } from './mcp-access.mjs';
import { registerCatalogAdmin } from './catalog-admin.mjs';
import { registerRepairKits } from './repair-kits.mjs';
import { registerSupplierRoutes } from './supplier-routes.mjs';

import { estimateValuation, readValuation } from './valuation.mjs';
import { valuationPage } from './valuation-views.mjs';
import { valuationPdf } from './valuation-pdf.mjs';

const production = process.env.NODE_ENV === 'production';
const preview = previewMode(process.env);
const primaryOrigin = publicOrigin();
if (production && !primaryOrigin.startsWith('https://')) throw new Error('PUBLIC_URL must use HTTPS in production.');
const configuredBrand = process.env.BRAND_NAME;
const brand = configuredBrand && configuredBrand !== 'LaundroCat' ? configuredBrand : 'Laundry Center';
const cookie = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' };
const input = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const positiveId = value => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;

function createApplication(origin) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUSTED_PROXY_CIDRS) app.set('trust proxy',process.env.TRUSTED_PROXY_CIDRS.split(',').map(value=>value.trim()));
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    next();
  });
  if (preview) app.use(previewGuard(preview));
  app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));
  app.all('/mcp', express.json({ limit:'256kb' }), (req,res)=>handleMcp(req,res,origin));
  app.post('/billing/stripe/webhook',express.raw({type:'application/json',limit:'256kb'}),stripeWebhook);
  registerMerchantWebhook(app,{origin});
  app.use(express.json({ limit: '24kb' }));
  app.use(['/workspace/valuation','/catalog/suppliers'],express.urlencoded({extended:false,limit:'256kb'}));
  app.use('/workspace/locations/:location/scorecard',express.urlencoded({extended:false,limit:'72kb'}));
  app.use(express.urlencoded({ extended: false, limit: '24kb' }));
  app.get('/healthz', async (req, res) => {
    await query('SELECT COUNT(*) FROM industries');
    res.json({ status: 'ok', service: 'laundrocat' });
  });
  app.get('/sitemap.xml', async (req, res) => {
    const [equipment,providers]=await Promise.all([allSlugs(),marketSlugs()]);
    const urls = ['/', '/catalog', '/plans', '/payment-savings', '/laundry-services', '/terms', '/privacy',
      ...equipment.map(({slug})=>'/equipment/'+encodeURIComponent(slug)),
      ...providers.map(({slug})=>'/laundry-services/'+encodeURIComponent(slug))];
    res.type('xml').send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.map(path => '<url><loc>' + view.escape(origin + path) + '</loc></url>').join('') + '</urlset>');
  });
  app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /workspace\nDisallow: /api/\nSitemap: ' + origin + '/sitemap.xml\n'));
  app.use(async (req, res, next) => {
    req.user = await currentUser(req);
    if (req.user) res.set('Cache-Control', 'private, no-store');
    const eligible = canViewParts(req.user) && !req.path.startsWith('/api/');
    if (eligible) {
      req.maintenance = (await fleetMaintenance(req.user.org_id)).filter(row=>locationAllowed(req.user,row.location_id));
    }
    res.page = (title, body, path = '') => res.send(view.layout({ title, body, brand, preview, user: req.user, canonical: path && origin + path, maintenance: req.maintenance && maintenanceAlert(req.maintenance) }));
    next();
  });
  app.get('/terms',(req,res)=>res.page('Terms of Use',termsPage,'/terms'));
  app.get('/privacy',(req,res)=>res.page('Privacy Policy',privacyPage,'/privacy'));
  const privatePage = (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    if (!req.user) return res.redirect(303, '/login');
    next();
  };
  const protectedWrite = (req, res, next) => {
    if (!req.user || !safeEqual(req.body?.csrf, req.user.csrf)) return res.sendStatus(403);
    next();
  };

  registerAgentAdmin(app, privatePage, protectedWrite);
  registerUserAdmin(app, privatePage, protectedWrite);
  registerCatalogAdmin(app, privatePage, protectedWrite);
  registerRepairKits(app, privatePage, protectedWrite);
  registerSupplierRoutes(app, privatePage, protectedWrite);
  registerMcpAccess(app, origin, privatePage, protectedWrite);

  const startSession = async (res, user, org, next, existingToken) => {
    const token = existingToken || random();
    if (!existingToken) await query('INSERT INTO sessions VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 12 HOUR))',
      [digest(token), user, org, random()]);
    res.cookie('lc_session', token, { ...cookie, maxAge: 12 * 60 * 60 * 1000 }).redirect(303, next);
  };

  registerGroupPurchases(app,{origin,privatePage,protectedWrite});
  registerDocumentVault(app,{origin,privatePage,protectedWrite});
  registerLocationServices(app,{origin,privatePage,protectedWrite});
  registerLaundryMarket(app,{origin,privatePage,protectedWrite});
  registerEquipmentFinancing(app,{origin,privatePage,protectedWrite});
  registerFinancingDirectory(app,{origin,privatePage,protectedWrite});
  registerPaymentSavings(app,{origin,privatePage,protectedWrite});
  registerMerchantPayments(app,{origin,privatePage,protectedWrite});
  registerWorkspaceMcpAccess(app,{origin,privatePage,protectedWrite});
  registerAccounting(app,{origin,privatePage,protectedWrite});
  registerProviderAcquisition(app,{privatePage,protectedWrite});
  registerPaymentResearch(app,{origin,privatePage,protectedWrite});
  registerLocationFinance(app,{origin,privatePage,protectedWrite});
  registerMachineSupport(app,{origin,privatePage,protectedWrite});
  registerStoreScorecard(app,{origin,privatePage,protectedWrite});
  registerBillingRoutes(app,{origin,privatePage,protectedWrite});
  const social = registerSocialSignIn(app,{origin,cookie,privatePage,protectedWrite,startSession});
  registerAccountRoutes(app,{origin,cookie,privatePage,protectedWrite,startSession,social});

  app.get('/signup', (req,res) => {
    res.set({ 'Cache-Control':'no-store','X-Robots-Tag':'noindex' });
    res.page('Create an account',view.signup('',view.nextPage(req.query.next)));
  });
  app.post('/signup', async (req,res) => {
    if (req.headers.origin !== origin) return res.sendStatus(403);
    res.set('Cache-Control','no-store');
    const email = input(req.body?.email,254).toLowerCase();
    const organization = input(req.body?.organization,150);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const next = view.nextPage(req.body.next);
    const fail = (status,message) => res.status(status).page('Create an account',view.signup(message,next));
    const invitation = next.startsWith('/workspace/invite/') ? digest(next.split('/').at(-1)) : null;
    if (!validEmail(email) || (!organization && !invitation) || !validPassword(password)) {
      return fail(422,'Enter an email, workspace name, and a password of at least 12 characters.');
    }
    if (!(await withinLimit('signup:ip:'+req.ip,20,3600))) return fail(429,'Try again later.');
    try {
      const hash = passwordHash(password);
      const created = await transaction(async db => {
        const user = await query('INSERT INTO users(email,password_hash) VALUES (?,?)',[email,hash],db);
        if (invitation) {
          const [record] = await query(`SELECT org_id,invite_name FROM workspace_invites
            WHERE token_hash=? AND email=? AND expires_at>UTC_TIMESTAMP()`,[invitation,email],db);
          if (!record) {
            const error = new Error('Invalid invitation');
            error.code = 'ACCOUNT_INVITE';
            throw error;
          }
          if (record.invite_name) await query('UPDATE users SET display_name=? WHERE id=?',[record.invite_name,user.insertId],db);
          await query("INSERT INTO memberships (user_id,org_id,role) VALUES (?,?,'guest')",
            [user.insertId,record.org_id],db);
          return {user:user.insertId,org:record.org_id};
        }
        const org = await query("INSERT INTO organizations(name,plan_status) VALUES (?,'unsubscribed')",[organization],db);
        await query("INSERT INTO memberships (user_id,org_id,role,location_scope) VALUES (?,?,'owner','all')",[user.insertId,org.insertId],db);
        return {user:user.insertId,org:org.insertId};
      });
      await emailVerification({id:created.user,email},origin,next);
      await startSession(res,created.user,created.org,next === '/workspace' ? '/account/security' : next);
    } catch(error) {
      if (error.code==='ACCOUNT_INVITE') return fail(422,'Use the email address that received the invitation, or create a separate account.');
      if (error.code!=='ER_DUP_ENTRY') throw error;
      return fail(409,'This email already has an account. Sign in to continue.');
    }
  });

  app.get('/', async (req, res) => {
    const [groups, directory] = await Promise.all([categories(), brands()]);
    res.page('', view.home(groups, directory), '/');
  });
  app.get('/plans', (req, res) => res.page('Workspace access', view.plans(), '/plans'));
  app.post('/plans', async (req, res) => {
    if (req.headers.origin !== origin) return res.sendStatus(403);
    if (!(await withinLimit('access:' + req.ip, 10, 3600))) return res.sendStatus(429);
    const email = input(req.body?.email, 254).toLowerCase();
    const organization = input(req.body?.organization, 150);
    const audience = input(req.body?.audience, 30);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !organization ||
        !['owner','technician','engineer','catalog_manager'].includes(audience)) {
      return res.status(422).page('Workspace access', view.plans('Check the email, organization and role.'));
    }
    await query(`INSERT INTO access_requests(email,organization,audience) VALUES (?,?,?)
      ON DUPLICATE KEY UPDATE id=id`, [email, organization, audience]);
    res.redirect(303, '/plans/requested');
  });
  app.get('/plans/requested', (req, res) => {
    res.set('X-Robots-Tag', 'noindex');
    res.page('Access requested', '<section class="section"><h1>Access requested</h1><p>Your request is saved for review.</p></section>');
  });
  app.get('/catalog', async (req, res) => {
    const term = input(req.query.q, 160);
    const category = input(req.query.category, 100);
    const brandId = positiveId(req.query.brand);
    const seriesId = brandId ? positiveId(req.query.series) : null;
    const slug = input(req.query.model, 140);
    const [groups, directory, series, choices, results] = await Promise.all([
      categories(), brands(), brandId ? seriesForBrand(brandId) : [],
      seriesId ? modelChoices(brandId, seriesId) : [], search(term, category, brandId, seriesId),
    ]);
    if (slug && choices.some(choice => choice.slug === slug)) return res.redirect(303, '/equipment/' + encodeURIComponent(slug));
    if (term || category || brandId) res.set('X-Robots-Tag', 'noindex, follow');
    res.page('Equipment catalog', view.catalog(groups, results, term, category, { directory, series, choices,
      brandId, seriesId, user: req.user }), '/catalog');
  });
  app.get('/api/catalog/search', async (req, res) => res.json(await search(input(req.query.q, 160), input(req.query.category, 100))));
  app.get('/api/catalog/brands', async (req, res) => res.json(await brands()));
  app.get('/api/catalog/series', async (req, res) => {
    const brandId = positiveId(req.query.brand);
    res.json(brandId ? await seriesForBrand(brandId) : []);
  });
  app.get('/api/catalog/models', async (req, res) => {
    const brandId = positiveId(req.query.brand);
    const seriesId = positiveId(req.query.series);
    res.json(brandId && seriesId ? await modelChoices(brandId, seriesId) : []);
  });
  app.post('/api/catalog/serial-suggestions', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await serialSuggestions(serialInput(req.body?.serial), {
      brandId: positiveId(req.body?.brand), seriesId: positiveId(req.body?.series),
    }));
  });
  app.get('/api/catalog/models/:slug', async (req, res) => {
    const data = await model(req.params.slug);
    res.status(data ? 200 : 404).json(data || { error: 'Model not found' });
  });
  app.get('/equipment/:slug', async (req, res) => {
    const equipment = await model(req.params.slug);
    if (!equipment) return res.status(404).page('Model not found', '<h1>Model not found</h1>');
    if (req.user) res.set('Cache-Control', 'private, no-store');
    const locations = req.user ? permittedLocations(req.user,await listLocations(req.user.org_id)) : [];
    res.page(equipment.brand + ' ' + equipment.model_number, view.equipment(equipment, req.user, locations), '/equipment/' + encodeURIComponent(equipment.slug));
  });
  app.get('/login', (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    const next=input(req.query.next,170);
    res.page('Sign in', view.login('',next,social.buttons(next)));
  });
  app.post('/login', async (req, res) => {
    if (req.headers.origin !== origin) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    const next = view.nextPage(input(req.body?.next, 170));
    const email = input(req.body?.email, 254).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length > 512) return res.sendStatus(400);
    if (!(await withinLimit('login:ip:' + req.ip, 60, 900)) || !(await withinLimit('login:email:' + email, 8, 900))) {
      return res.status(429).page('Sign in', view.login('Too many attempts. Try again later.', next,social.buttons(next)));
    }
    const [user] = await query(`SELECT u.id,u.password_hash,u.account_status,m.org_id FROM users u
      JOIN memberships m ON m.user_id=u.id WHERE u.email=? ORDER BY m.org_id LIMIT 1`, [email]);
    const hash = passwordHash(password, user?.password_hash.split(':')[0] || 'unused');
    if (!safeEqual(hash,user?.password_hash) || !userMaySignIn(user)) return res.status(401).page('Sign in', view.login('Email or password is incorrect.', next,social.buttons(next)));
    const login = await transaction(async db => {
      const [locked] = await query('SELECT password_hash,totp_secret,account_status FROM users WHERE id=? FOR UPDATE',[user.id],db);
      if (!userMaySignIn(locked) || locked.password_hash!==user.password_hash) return null;
      if (locked.totp_secret) return {challenge:await mfaChallenge(user,next,db)};
      const token = random();
      await query('INSERT INTO sessions VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 12 HOUR))',
        [digest(token),user.id,user.org_id,random()],db);
      return {token};
    });
    if (!login) return res.status(401).page('Sign in',view.login('Sign in again.',next,social.buttons(next)));
    if (login.challenge) return res.cookie('lc_mfa',login.challenge,{...cookie,maxAge:300000}).redirect(303,'/account/mfa');
    return startSession(res,null,null,next,login.token);
  });
  app.post('/logout', protectedWrite, async (req, res) => {
    await query('DELETE FROM sessions WHERE token_hash=?', [req.user.tokenHash]);
    res.clearCookie('lc_session', cookie).redirect(303, '/');
  });
  app.get('/workspace', privatePage, async (req, res) => {
    if (!canViewParts(req.user)) return res.page('Guest workspace',view.workspace(req.user,[],[],[],[]));
    const org = req.user.org_id;
    const [assets, kits, history, locations, renewals] = await Promise.all([
      fleetAssets(org),
      workspaceWide(req.user)?query(`SELECT k.id,k.name,k.serial_number,m.model_number,ki.quantity,p.name AS part,p.part_number
        FROM kits k JOIN models m ON m.id=k.model_id JOIN kit_items ki ON ki.kit_id=k.id
        JOIN fitments f ON f.id=ki.fitment_id JOIN parts p ON p.id=f.part_id
        WHERE k.org_id=? ORDER BY k.id DESC,p.name`, [org]):[],
      serviceHistory(org,req.user),
      listLocations(org),
      canManageDocumentVault(req.user)?renewalCount(org,undefined,req.user):0,
    ]);
    res.page('Workspace', view.workspace(req.user,assets.filter(row=>locationAllowed(req.user,row.location_id)),kits,history,permittedLocations(req.user,locations),renewals));
  });
  const ownerOnly = (req, res, next) => canManageLocations(req.user) ? next() : res.sendStatus(403);

  app.get('/workspace/locations/new', privatePage, ownerOnly, async (req, res) => {
    if (!canGrantLocationAccess(req.user)) return res.sendStatus(403);
    res.page('Add location',view.locationEditor(req.user,undefined,[],await newLocationTeam(req.user.org_id,undefined,req.user)));
  });
  app.get('/workspace/locations/:id/equipment', privatePage, async (req,res)=>{
    if (!canViewParts(req.user)) return res.sendStatus(403);
    const id=positiveId(req.params.id);
    const location=id && locationAllowed(req.user,id)?await findLocation(req.user.org_id,id):null;
    if (!location) return res.sendStatus(404);
    res.page('Equipment report',locationEquipmentReport(req.user,location,await fleetAssets(req.user.org_id,{location:id})));
  });
  app.get('/workspace/assets/:id/purchase',privatePage,async(req,res)=>{
    if (!canEditPurchases(req.user)) return res.sendStatus(403);
    const id=positiveId(req.params.id);
    const [asset]=id?await fleetAssets(req.user.org_id,{asset:id}):[];
    if (!asset || !locationAllowed(req.user,asset.location_id)) return res.sendStatus(404);
    res.page('Purchase details',purchaseEditor(req.user,asset));
  });
  app.post('/workspace/assets/:id/purchase',protectedWrite,async(req,res)=>{
    if (!canEditPurchases(req.user)) return res.sendStatus(403);
    const id=positiveId(req.params.id);
    const [asset]=id?await fleetAssets(req.user.org_id,{asset:id}):[];
    if (!asset || !locationAllowed(req.user,asset.location_id)) return res.sendStatus(404);
    const {record,errors}=readPurchase(req.body);
    if (errors.length) return res.status(422).page('Purchase details',purchaseEditor(req.user,{...asset,...record},errors.join(' ')));
    await query('UPDATE assets SET price_paid=?,tax_paid=?,purchased_on=?,purchase_currency=? WHERE id=? AND org_id=?',
      [record.price_paid,record.tax_paid,record.purchased_on,record.purchase_currency,id,req.user.org_id]);
    res.redirect(303,asset.location_id?`/workspace/locations/${asset.location_id}/equipment`:'/workspace#fleet');
  });

  const valuationOwner=(req,res,next)=>canEditPurchases(req.user)?next():res.sendStatus(403);
  async function valuationFor(user,id) {
    const location=id && locationAllowed(user,id)?await findLocation(user.org_id,id):null;
    if (!location) return {};
    const [row]=await query('SELECT scenario FROM location_valuations WHERE location_id=?',[id]);
    const scenario=row?(typeof row.scenario==='string'?JSON.parse(row.scenario):row.scenario):null;
    return {location,scenario};
  }
  app.get('/workspace/valuation',privatePage,valuationOwner,async(req,res)=>{
    const locations=permittedLocations(req.user,await listLocations(req.user.org_id));
    const id=positiveId(req.query.location)||locations[0]?.id;
    const {location,scenario}=await valuationFor(req.user,id);
    if (id && !location) return res.sendStatus(404);
    const fleet=location && !scenario ? await fleetAssets(req.user.org_id,{location:id}) : [];
    const values=scenario||{startMonth:todayDate().slice(0,7)+'-01',equipment:fleet.slice(0,100).map(asset=>({
      name:asset.name,
      reference:asset.price_paid===null?'':`Recorded purchase: ${asset.purchase_currency} ${asset.price_paid}`,
    }))};
    res.page('Business valuator',valuationPage(req.user,locations,location,values,scenario&&estimateValuation(scenario)));
  });
  app.post('/workspace/valuation/:id',protectedWrite,valuationOwner,async(req,res)=>{
    const id=positiveId(req.params.id);
    const {location}=await valuationFor(req.user,id);
    if (!location) return res.sendStatus(404);
    const {values,errors}=readValuation(req.body);
    if(errors.length) return res.status(422).page('Business valuator',
      valuationPage(req.user,permittedLocations(req.user,await listLocations(req.user.org_id)),location,values,null,errors));
    await query('INSERT INTO location_valuations(location_id,scenario) VALUES (?,?) ON DUPLICATE KEY UPDATE scenario=VALUES(scenario)',
      [id,JSON.stringify(values)]);
    res.redirect(303,'/workspace/valuation?location='+id+'#results');
  });
  app.get('/workspace/valuation/:id/report.pdf',privatePage,valuationOwner,async(req,res)=>{
    const {location,scenario}=await valuationFor(req.user,positiveId(req.params.id));
    if (!location || !scenario) return res.sendStatus(404);
    const doc=valuationPdf({location,values:scenario,result:estimateValuation(scenario)});
    res.attachment('Laundry-Center-cash-flow-'+location.id+'.pdf');
    doc.pipe(res);
    doc.end();
  });

  app.get('/workspace/maintenance',privatePage,async(req,res)=>{
    if (!canViewParts(req.user)) return res.sendStatus(403);
    const today=todayDate();
    const month=dateOnly(typeof req.query.month==='string'?req.query.month+'-01':null);
    const location=positiveId(req.query.location);
    const locations=permittedLocations(req.user,await listLocations(req.user.org_id));
    if (location && !locations.some(row=>row.id===location)) return res.sendStatus(404);
    const tasks=req.maintenance.filter(task=>!location || task.location_id===location);
    res.page('Maintenance calendar',maintenanceCalendar(req.user,tasks,locations,location,today,month && month>='1900-01-01' && month<'9999-01-01'?month:today.slice(0,7)+'-01'));
  });
  app.post('/workspace/maintenance',protectedWrite,async(req,res)=>{
    if (!canOperate(req.user)) return res.sendStatus(403);
    const asset=positiveId(req.body.asset);
    const task=input(req.body.task,140);
    const action=req.body.action;
    const value=action==='complete'?dateOnly(req.body.completed_on):dateOnly(req.body.next_due);
    if (!asset || !task || !['schedule','complete','clear'].includes(action) ||
        (action!=='clear' && !value) || (action==='complete' && value>todayDate())) return res.sendStatus(422);
    const update=action==='complete'
      ? 'next_due=IF(completed_on IS NULL OR VALUES(completed_on)>=completed_on,NULL,next_due),completed_on=GREATEST(COALESCE(completed_on,VALUES(completed_on)),VALUES(completed_on))'
      : 'next_due=VALUES(next_due)';
    const scope=scopedSql(req.user,'a.location_id');
    const result=await query(`INSERT INTO asset_maintenance (asset_id,task,completed_on,next_due)
      SELECT a.id,t.task,?,? FROM assets a JOIN model_maintenance t ON t.model_id=a.model_id
      WHERE a.org_id=? AND a.id=? AND t.task=?${scope.sql} ON DUPLICATE KEY UPDATE ${update}`,
      [action==='complete'?value:null,action==='schedule'?value:null,req.user.org_id,asset,task,...scope.values]);
    if (!result.affectedRows && !req.maintenance.some(row=>row.asset_id===asset && row.task===task)) return res.sendStatus(404);
    const search=new URLSearchParams();
    if (dateOnly(req.body.month+'-01')) search.set('month',req.body.month);
    if (positiveId(req.body.location)) search.set('location',req.body.location);
    res.redirect(303,'/workspace/maintenance'+(search.size?'?'+search:''));
  });

  app.get('/workspace/locations/:id', privatePage, ownerOnly, async (req, res) => {
    const key=positiveId(req.params.id);
    const location=key && locationAllowed(req.user,key) && await findLocation(req.user.org_id,key);
    if (!location) return res.sendStatus(404);
    res.page('Edit location', view.locationEditor(req.user, location));
  });
  app.post('/workspace/locations', protectedWrite, ownerOnly, async (req, res) => {
    const id = positiveId(req.body.id), org=req.user.org_id;
    if (req.body.id && (!id || !locationAllowed(req.user,id) || !await findLocation(org,id))) return res.sendStatus(404);
    if (!id && !canGrantLocationAccess(req.user)) return res.sendStatus(403);
    const team=id?[]:await newLocationTeam(org,undefined,req.user);
    const members=selectedIds(req.body.team);
    const {record,errors}=readLocation(req.body);
    if (!members || members.some(member=>!team.some(row=>row.id===member))) errors.push('Team members');
    if (errors.length) return res.status(422).page(id?'Edit location':'Add location',
      view.locationEditor(req.user,{...record,id,team:members||[]},errors,team));
    const saved=await transaction(async db=>{
      const [workspace]=await query('SELECT plan_status,setup_paid FROM organizations WHERE id=? FOR UPDATE',[org],db);
      const actor=workspace && await memberAccess(org,req.user.id,db);
      if (!actor || (!actor.is_admin && workspace.plan_status!=='legacy' &&
        (workspace.plan_status!=='active' || !workspace.setup_paid))) return false;
      if (id ? !canManageLocations(actor) || !locationAllowed(actor,id) : !canGrantLocationAccess(actor)) return false;
      if (!id && members.length) {
        const current=await newLocationTeam(org,db,{...actor,id:req.user.id});
        if (members.some(member=>!current.some(row=>row.id===member))) return false;
      }
      const location=await saveLocation(org,id,record,db);
      if (!id) {
        const grants=newLocationGrants({...actor,id:req.user.id},members);
        for (const user of grants) {
          await query('INSERT INTO membership_locations(user_id,org_id,location_id) VALUES (?,?,?)',[user,org,location],db);
        }
      }
      return true;
    });
    if (!saved) return res.status(409).page('Add location',view.locationEditor(req.user,{...record,team:[]},['Team membership changed'],await newLocationTeam(org,undefined,req.user)));
    res.redirect(303, '/workspace#locations');
  });
  app.post('/workspace/assets/location', protectedWrite, ownerOnly, async (req, res) => {
    const org = req.user.org_id;
    const asset = positiveId(req.body.asset);
    const location = positiveId(req.body.location);
    if (!asset || !location || !locationAllowed(req.user,location)) return res.sendStatus(422);
    const scope=scopedSql(req.user,'a.location_id'), dest=scopedSql(req.user,'l.id');
    const result = await query(`UPDATE assets a JOIN locations l ON l.id=? AND l.org_id=a.org_id
      SET a.location_id=?, a.location=l.name WHERE a.id=? AND a.org_id=?${scope.sql}${dest.sql}`,[location,location,asset,org,...scope.values,...dest.values]);
    if (!result.affectedRows) return res.sendStatus(422);
    res.redirect(303, '/workspace#fleet');
  });
  app.post('/workspace/issues', protectedWrite, async (req, res) => {
    if (!canOperate(req.user)) return res.sendStatus(403);
    const asset = input(req.body.asset, 12);
    const summary = input(req.body.summary, 200);
    if (!summary || !/^\d+$/.test(asset) || !(await reportIssue(req.user, asset, summary))) return res.sendStatus(422);
    res.redirect(303, '/workspace');
  });
  app.post('/workspace/orders', protectedWrite, async (req, res) => {
    if (!canOperate(req.user)) return res.sendStatus(403);
    const id = input(req.body.order, 12);
    if (!/^\d+$/.test(id) || !(await advanceOrder(req.user, id, input(req.body.status, 20), input(req.body.note, 1000)))) {
      return res.sendStatus(422);
    }
    res.redirect(303, '/workspace');
  });
  app.get('/workspace/assets/new', privatePage, async (req, res) => {
    if (!canOperate(req.user)) return res.sendStatus(403);
    const brandId = positiveId(req.query.brand);
    const seriesId = positiveId(req.query.series);
    const [locations, directory, availableSeries] = await Promise.all([
      listLocations(req.user.org_id).then(rows=>permittedLocations(req.user,rows)), brands(), brandId && seriesId ? seriesForBrand(brandId) : [],
    ]);
    const series = availableSeries.find(row => row.id === seriesId)?.name || '';
    res.page('Add unlisted equipment', view.manualEquipment(req.user, locations, directory, brandId, series));
  });

  app.post('/workspace/assets', protectedWrite, async (req, res) => {
    if (!canOperate(req.user)) return res.sendStatus(403);
    const serial = serialInput(req.body.serial);
    const location = positiveId(req.body.location);
    const modelId = positiveId(req.body.model);
    const brandId = positiveId(req.body.brand);
    const record = {
      serial, location, modelId, brandId, name: input(req.body.name, 150),
      seriesName: input(req.body.series, 120), modelNumber: input(req.body.model_number, 120),
      notes: input(req.body.notes, 1000),
    };
    if (!record.name || !location || !locationAllowed(req.user,location) || !serial || serial.length > 64 || /[\u0000-\u001f\u007f]/.test(serial) ||
        (!modelId && (!brandId || !record.modelNumber)) || (req.body.model && !modelId)) {
      return res.status(422).page('Check asset details',
        '<h1>Check asset details</h1><p>Choose a saved location and enter an equipment name, model and serial number or unique equipment ID.</p>');
    }
    if (canEditPurchases(req.user)) {
      const purchase=readPurchase(req.body);
      if (purchase.errors.length) return res.status(422).page('Check purchase details',
        '<h1>Check purchase details</h1><p>'+view.escape(purchase.errors.join(' '))+'</p>');
      record.purchase=purchase.record;
    }
    const result = await addDevice(req.user.org_id, record);
    if (result === 'duplicate') return res.status(409).page('Equipment already registered',
      '<h1>Equipment already registered</h1><p>This brand, model and identifier already exist in your fleet.</p><a href="/workspace#fleet">View your fleet</a>');
    if (result !== 'saved') return res.status(422).page('Check asset details',
      '<h1>Check asset details</h1><p>Select a valid brand or catalog model and a location in this workspace.</p>');
    res.redirect(303, '/workspace#fleet');
  });
  app.post('/workspace/kits', protectedWrite, async (req, res) => {
    if (!canOperate(req.user) || !workspaceWide(req.user)) return res.sendStatus(403);
    const name = input(req.body.name, 150);
    const serial = input(req.body.serial, 64);
    const modelId = Number(req.body.model);
    const components = [...new Set([req.body.parts].flat().map(Number))];
    if (!name || !Number.isSafeInteger(modelId) || modelId < 1 || components.length > 80 ||
        !components.every(id => Number.isSafeInteger(id) && id > 0) ||
        !(await saveKit(req.user.org_id, { name, serial, modelId, components }))) {
      return res.status(422).page('Check kit fitment', '<h1>Check kit fitment</h1><p>Choose verified components for the selected model and enter an applicable serial number when required.</p>');
    }
    res.redirect(303, '/workspace');
  });
  app.get('/ask', async (req, res) => {
    const equipment = input(req.query.model, 140);
    const record = equipment ? await model(equipment) : null;
    res.set({ 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' });
    res.page('Ask the catalog', view.ask(req.user, record));
  });
  app.post('/api/questions', protectedWrite, async (req, res) => {
    if (!canViewParts(req.user)) return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    const question = input(req.body.question, 600);
    if (!question) return res.status(422).json({ error: 'Enter a question.' });
    if (!(await withinLimit('question:user:' + req.user.id, 10, 3600))) {
      return res.status(429).json({ error: 'Hourly question limit reached.' });
    }
    try {
      res.json(await answerQuestion(question, input(req.body.equipment, 140)));
    } catch {
      res.status(502).json({ error: 'The catalog assistant is temporarily unavailable.' });
    }
  });
  app.use((req, res) => res.status(404).page('Page not found', '<h1>Page not found</h1>'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status >= 400 && error.status < 500 ? error.status : 503;
    if (status === 503) console.error('Laundry Center request failed:', error.code || error.name);
    res.status(status).json({ error: status === 503 ? 'Service temporarily unavailable' : 'Invalid request' });
  });
  return app;
}

const app = createApplication(primaryOrigin);
const legacyApp = production && primaryOrigin === laundryOrigin
  ? createApplication(legacyOrigin) : null;

export default app;
createServer((req, res) => {
  const host = req.headers.host?.toLowerCase();
  const target=production&&canonicalRedirect(host,req.method,req.url,primaryOrigin);
  if (target) {
    res.writeHead(308,{Location:target});
    return res.end();
  }
  const appForHost = legacyApp && (host === 'laundrocat.4dfw.biz' || host === 'laundrocat.4dfw.biz:443')
    ? legacyApp : app;
  appForHost(req, res);
}).listen(process.env.PORT || 3000, process.env.BIND_HOST || '127.0.0.1');
