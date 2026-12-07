import express from 'express';
import { fileURLToPath } from 'node:url';
import { query } from './db.mjs';
import { categories, search, model, saveKit, allSlugs } from './catalog.mjs';
import { currentUser, digest, random, passwordHash, safeEqual, withinLimit } from './auth.mjs';
import { answerQuestion } from './ai.mjs';
import { handleMcp } from './mcp.mjs';
import { serviceHistory, reportIssue, advanceOrder } from './service.mjs';
import { listLocations, findLocation, readLocation, saveLocation } from './locations.mjs';
import * as view from './views.mjs';

const app = express();
const origin = new URL(process.env.PUBLIC_URL || 'http://localhost:3000').origin;
const production = process.env.NODE_ENV === 'production';
if (production && !origin.startsWith('https://')) throw new Error('PUBLIC_URL must use HTTPS in production.');
const brand = process.env.BRAND_NAME || 'LaundroCat';
const cookie = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' };
const input = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const locationId = value => typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  next();
});
app.use(express.static(fileURLToPath(new URL('./public/', import.meta.url))));
app.use(express.json({ limit: '24kb' }));
app.use(express.urlencoded({ extended: false, limit: '24kb' }));
app.all('/mcp', (req, res) => handleMcp(req, res, origin));
app.get('/healthz', async (req, res) => {
  await query('SELECT COUNT(*) FROM industries');
  res.json({ status: 'ok', service: 'laundrocat' });
});
app.get('/sitemap.xml', async (req, res) => {
  const urls = ['/', '/catalog', '/plans', ...(await allSlugs()).map(({ slug }) => '/equipment/' + encodeURIComponent(slug))];
  res.type('xml').send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    urls.map(path => '<url><loc>' + view.escape(origin + path) + '</loc></url>').join('') + '</urlset>');
});
app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /workspace\nDisallow: /api/\nSitemap: ' + origin + '/sitemap.xml\n'));
app.use(async (req, res, next) => {
  req.user = await currentUser(req);
  if (req.user) res.set('Cache-Control', 'private, no-store');
  res.page = (title, body, path = '') => res.send(view.layout({ title, body, brand, user: req.user, canonical: path && origin + path }));
  next();
});
const privatePage = (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  if (!req.user) return res.redirect(303, '/login');
  next();
};
const protectedWrite = (req, res, next) => {
  if (!req.user || !safeEqual(req.body?.csrf, req.user.csrf)) return res.sendStatus(403);
  next();
};

app.get('/', async (req, res) => res.page('', view.home(await categories()), '/'));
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
  const [groups, results] = await Promise.all([categories(), search(term, category)]);
  if (term || category) res.set('X-Robots-Tag', 'noindex, follow');
  res.page('Equipment catalog', view.catalog(groups, results, term, category), '/catalog');
});
app.get('/api/catalog/search', async (req, res) => res.json(await search(input(req.query.q, 160), input(req.query.category, 100))));
app.get('/api/catalog/models/:slug', async (req, res) => {
  const data = await model(req.params.slug);
  res.status(data ? 200 : 404).json(data || { error: 'Model not found' });
});
app.get('/equipment/:slug', async (req, res) => {
  const equipment = await model(req.params.slug);
  if (!equipment) return res.status(404).page('Model not found', '<h1>Model not found</h1>');
  if (req.user) res.set('Cache-Control', 'private, no-store');
  const locations = req.user ? await listLocations(req.user.org_id) : [];
  res.page(equipment.brand + ' ' + equipment.model_number, view.equipment(equipment, req.user, locations), '/equipment/' + encodeURIComponent(equipment.slug));
});
app.get('/login', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  res.page('Sign in', view.login('', input(req.query.next, 170)));
});
app.post('/login', async (req, res) => {
  if (req.headers.origin !== origin) return res.sendStatus(403);
  res.set('Cache-Control', 'no-store');
  const next = view.nextPage(input(req.body?.next, 170));
  const email = input(req.body?.email, 254).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length > 512) return res.sendStatus(400);
  if (!(await withinLimit('login:ip:' + req.ip, 60, 900)) || !(await withinLimit('login:email:' + email, 8, 900))) {
    return res.status(429).page('Sign in', view.login('Too many attempts. Try again later.', next));
  }
  const [user] = await query(`SELECT u.id,u.password_hash,m.org_id FROM users u
    JOIN memberships m ON m.user_id=u.id WHERE u.email=? ORDER BY m.org_id LIMIT 1`, [email]);
  const hash = passwordHash(password, user?.password_hash.split(':')[0] || 'unused');
  if (!safeEqual(hash, user?.password_hash)) return res.status(401).page('Sign in', view.login('Email or password is incorrect.', next));
  const token = random();
  await query('INSERT INTO sessions VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 12 HOUR))',
    [digest(token), user.id, user.org_id, random()]);
  res.cookie('lc_session', token, { ...cookie, maxAge: 12 * 60 * 60 * 1000 }).redirect(303, next);
});
app.post('/logout', protectedWrite, async (req, res) => {
  await query('DELETE FROM sessions WHERE token_hash=?', [req.user.tokenHash]);
  res.clearCookie('lc_session', cookie).redirect(303, '/');
});
app.get('/workspace', privatePage, async (req, res) => {
  const org = req.user.org_id;
  const [assets, kits, history, locations] = await Promise.all([
    query(`SELECT a.id,a.name,a.location_id,COALESCE(l.name,a.location) AS location,a.serial_number,m.model_number
      FROM assets a JOIN models m ON m.id=a.model_id
      LEFT JOIN locations l ON l.id=a.location_id AND l.org_id=a.org_id
      WHERE a.org_id=? ORDER BY a.id DESC`, [org]),
    query(`SELECT k.id,k.name,k.serial_number,m.model_number,ki.quantity,p.name AS part,p.part_number
      FROM kits k JOIN models m ON m.id=k.model_id JOIN kit_items ki ON ki.kit_id=k.id
      JOIN fitments f ON f.id=ki.fitment_id JOIN parts p ON p.id=f.part_id
      WHERE k.org_id=? ORDER BY k.id DESC,p.name`, [org]),
    serviceHistory(org),
    listLocations(org),
  ]);
  res.page('Workspace', view.workspace(req.user, assets, kits, history, locations));
});
const ownerOnly = (req, res, next) => req.user?.role === 'owner' ? next() : res.sendStatus(403);

app.get('/workspace/locations/new', privatePage, ownerOnly, (req, res) => {
  res.page('Add location', view.locationEditor(req.user));
});
app.get('/workspace/locations/:id', privatePage, ownerOnly, async (req, res) => {
  const location = await findLocation(req.user.org_id, locationId(req.params.id));
  if (!location) return res.sendStatus(404);
  res.page('Edit location', view.locationEditor(req.user, location));
});
app.post('/workspace/locations', protectedWrite, ownerOnly, async (req, res) => {
  const id = locationId(req.body.id);
  if (req.body.id && (!id || !(await findLocation(req.user.org_id, id)))) return res.sendStatus(404);
  const { record, errors } = readLocation(req.body);
  if (errors.length) return res.status(422).page(id ? 'Edit location' : 'Add location',
    view.locationEditor(req.user, { ...record,id }, errors));
  await saveLocation(req.user.org_id, id, record);
  res.redirect(303, '/workspace#locations');
});
app.post('/workspace/assets/location', protectedWrite, ownerOnly, async (req, res) => {
  const org = req.user.org_id;
  const asset = locationId(req.body.asset);
  const location = locationId(req.body.location);
  if (!asset || !location) return res.sendStatus(422);
  const result = await query(`UPDATE assets a JOIN locations l ON l.id=? AND l.org_id=a.org_id
    SET a.location_id=?, a.location=l.name WHERE a.id=? AND a.org_id=?`, [location,location,asset,org]);
  if (!result.affectedRows) return res.sendStatus(422);
  res.redirect(303, '/workspace#fleet');
});
app.post('/workspace/issues', protectedWrite, async (req, res) => {
  if (req.user.role === 'catalog_manager') return res.sendStatus(403);
  const asset = input(req.body.asset, 12);
  const summary = input(req.body.summary, 200);
  if (!summary || !/^\d+$/.test(asset) || !(await reportIssue(req.user, asset, summary))) return res.sendStatus(422);
  res.redirect(303, '/workspace');
});
app.post('/workspace/orders', protectedWrite, async (req, res) => {
  if (req.user.role === 'catalog_manager') return res.sendStatus(403);
  const id = input(req.body.order, 12);
  if (!/^\d+$/.test(id) || !(await advanceOrder(req.user, id, input(req.body.status, 20), input(req.body.note, 1000)))) {
    return res.sendStatus(422);
  }
  res.redirect(303, '/workspace');
});
app.post('/workspace/assets', protectedWrite, async (req, res) => {
  const [name, serial] = [input(req.body.name, 150), input(req.body.serial, 64)];
  const location = locationId(req.body.location);
  const modelId = locationId(req.body.model);
  if (!name || !location || !serial || !modelId) return res.status(422).page('Check asset details',
    '<h1>Check asset details</h1><p>Select a saved location and enter the equipment name and serial number.</p>');
  const result = await query(`INSERT INTO assets (org_id,model_id,name,location,serial_number,location_id)
    SELECT l.org_id,m.id,?,l.name,?,l.id FROM locations l
    JOIN models m ON m.id=? AND m.published=1 WHERE l.org_id=? AND l.id=?`,
  [name,serial,modelId,req.user.org_id,location]);
  if (!result.affectedRows) return res.status(422).page('Check asset details',
    '<h1>Check asset details</h1><p>Select a published model and a location in this workspace.</p>');
  res.redirect(303, '/workspace#fleet');
});
app.post('/workspace/kits', protectedWrite, async (req, res) => {
  if (req.user.role === 'catalog_manager') return res.sendStatus(403);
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
  if (status === 503) console.error('LaundroCat request failed:', error.code || error.name);
  res.status(status).json({ error: status === 503 ? 'Service temporarily unavailable' : 'Invalid request' });
});

export default app;
app.listen(process.env.PORT || 3000, process.env.BIND_HOST || '127.0.0.1');
