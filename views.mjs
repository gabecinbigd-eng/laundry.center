import { canGrantLocationAccess, workspaceWide } from './location-access.mjs';
import { purchaseFields } from './fleet-views.mjs';
import { canManageUsers, canManageLocations, canOperate, canViewParts, canEditPurchases, canViewScorecard, canAccessFinance, canOperateServices, canManageGroupPurchases, canManageDocumentVault, canViewMerchantPayments } from './permissions.mjs';
import { businessTypes, services, amenities, locationFields } from './locations.mjs';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

const link = (href, label, classes = '') => `<a class="${classes}" href="${escape(href)}">${escape(label)}</a>`;
const modelPath = slug => '/equipment/' + encodeURIComponent(slug);
const nextPage = path => typeof path === 'string' && /^\/(?:ask(?:\?model=[a-z0-9-]+)?|equipment\/[a-z0-9-]+|catalog\/mcp-consent\/[a-f0-9]{64}|catalog\/parts\/[1-9]\d{0,9}|workspace\/invite\/[a-f0-9]{64}|account\/verify\/[a-f0-9]{64}|workspace)$/.test(path) ? path : '/workspace';
export { nextPage };
const csrf = user => `<input type="hidden" name="csrf" value="${escape(user.csrf)}">`;
const formModel = (record, user) => csrf(user) + `<input type="hidden" name="model" value="${record.id}">`;
const source = (record, label = record.title) => {
  const url = URL.parse(record.url);
  if (!url || url.protocol !== 'https:') return escape(label);
  return `<a href="${escape(url.href)}" rel="noopener noreferrer">${escape(label)} ↗</a>`;
};

export function layout({ title, body, brand, user, canonical, maintenance, preview }) {
  if (preview) body=body.replace(/<form\b[^>]*method="post"[^>]*>[\s\S]*?<\/form>/gi,'<p>Submissions are disabled in this preview.</p>').replaceAll('href="/signup"','href="/plans"').replaceAll('href="/workspace"','href="/catalog"');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title ? title + ' | ' + brand : brand + ' — Laundromat Owner Playbook & Management Portal')}</title>
  <meta name="description" content="A practical self-help portal for laundromat owners: improve your store environment, keep machines earning, launch wash-and-fold and pickup services, and finance equipment upgrades.">
  ${canonical ? `<link rel="canonical" href="${escape(canonical)}">` : ''}
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="stylesheet" href="/styles.css"><script src="/app.js" defer></script><script src="/equipment.js" defer></script></head><body>
  <a class="skip" href="#content">Skip to content</a>
  <header>${preview?`<div class="environment environment-${escape(preview)}">${escape(preview.toUpperCase())}</div>`:''}<div class="wrap navbar"><a class="wordmark" href="/"><span class="mark" aria-hidden="true"></span>${escape(brand)}</a>
  <nav aria-label="Main navigation">${link('/#playbook','Owner playbook')}${link('/catalog','Equipment catalog')}${preview?'':link('/ask','Ask AI')}${link('/plans','Plans')}</nav>
  <div class="nav-actions">${preview ? '<strong>Read-only preview</strong>' : user ? link('/workspace','Workspace','button') : `${link('/login','Sign in','button outline')}${link('/signup','Get started','button')}`}</div></div></header>
  <main class="wrap" id="content">${maintenance ? `<aside class="maintenance-notice" aria-label="Maintenance notice">
    <a href="/workspace/maintenance">Maintenance calendar</a>
    <span>${maintenance.due || maintenance.upcoming ? `${maintenance.due} due now or overdue · ${maintenance.upcoming} due in the next 30 days` : 'No scheduled maintenance due in the next 30 days'}</span>
  </aside>` : ''}${body}</main>
  <footer><div class="wrap"><div class="footer-brand"><strong>${escape(brand)}</strong><span>Practical systems for thriving laundromat owners</span></div>
  <div class="footer-links">${link('/#playbook','Playbook')}${link('/catalog','Catalog')}${preview?'':link('/ask','Ask AI')}${link('/plans','Plans')}${link('/payment-savings','Payment savings')}${link('/laundry-services','Laundry services')}${link('/terms','Terms of Use')}${link('/privacy','Privacy Policy')}</div></div></footer></body></html>`;
}

const searchBox = (term = '', groups = [], active = '') => `<form class="search" action="/catalog">
  <label class="sr-only" for="search">Search the catalog</label>
  <input name="q" id="search" placeholder="Brand, model or OEM part number" maxlength="160" value="${escape(term)}">
  ${groups.length ? `<label class="sr-only" for="category">Equipment type</label>
  <select name="category" id="category"><option value="">All equipment</option>${groups.map(group =>
  `<option value="${escape(group.slug)}" ${active === group.slug ? 'selected' : ''}>${escape(group.name)}</option>`).join('')}</select>` : ''}
  <button type="submit">Search <span aria-hidden="true">↗</span></button></form>`;

export function home(groups, directory = []) {
  const featured = ['commercial-washers', 'washer-extractors', 'tumble-dryers', 'stack-dryers'];
  const steps = [
    ['01', 'Elevate the store environment', 'Most revenue slumps start with a tired shop. Score your cleanliness, lighting, signage, and uptime, then run daily checklists so every customer walks into a store they trust.', '/workspace', 'Run a store audit'],
    ['02', 'Keep every machine earning', 'Track your fleet by location, schedule preventive maintenance, put QR issue-reporting labels on each unit, and build verified rebuild kits before downtime steals turns.', '/catalog', 'Look up your machines'],
    ['03', 'Add high-margin services', 'Grow past self-serve with wash-and-fold, pickup and delivery, outsourced dry cleaning, and vending—backed by simple pricing templates and order tracking.', '/plans', 'Explore service tools'],
    ['04', 'Upgrade & scale with financing', 'Model replacement washers and store makeovers with the business valuator, assemble a lender-ready financing packet, and expand capacity without draining reserves.', '/plans', 'Plan your upgrade'],
  ];
  const stories = [
    [
      '/images/helping-customers.jpg',
      'Laundromat owner warmly helping a customer at a bright wash-and-fold counter',
      'Customer hospitality',
      'Turn walk-ins into loyal, higher-value regulars',
      'A spotless, welcoming counter paired with wash-and-fold, drop-off, and pickup turns everyday laundry into recurring service revenue.',
    ],
    [
      '/images/guiding-employees.jpg',
      'Laundromat owner coaching two smiling employees with a daily checklist on a tablet',
      'Team leadership',
      'Coach staff with simple routines that stick',
      'Give attendants clear opening and closing checklists and role-based access at $2.50/month per staffer so standards hold even when you step away.',
    ],
    [
      '/images/morning-freedom.jpg',
      'Relaxed business owner enjoying morning coffee on a sunlit home patio with a tablet',
      'Calm ownership',
      'Lead from clarity instead of constant firefighting',
      'Review machine uptime, store scorecards, and location P&L over morning coffee—while your bookkeeper logs in free.',
    ],
    [
      '/images/family-time.jpg',
      'Happy business owner enjoying a sunny weekend picnic on the lawn with family',
      'Reclaim your time',
      'Build a store that gives you your weekends back',
      'When your machines stay reliable, your team knows the playbook, and services run on systems, you get to be fully present with the people who matter most.',
    ],
  ];
  return `<section class="hero"><div class="hero-copy"><p class="eyebrow"><i></i> Laundromat owner playbook &amp; portal</p>
  <h1>Build a store customers love — <em>and a life you own.</em></h1>
  <p class="intro">Revenue struggles usually aren’t a mystery—they’re a clean-store, reliability, and service problem. Laundry Center gives you the practical self-help tools, equipment intelligence, and financing workflows to turn your laundromat into a calm, profitable business.</p>
  <div class="hero-actions">${link('/signup','Start your workspace','button')}${link('/#playbook','See the 4-step playbook','button outline')}</div>
  <form action="/catalog" class="search hero-search">
    <label for="hero-brand" class="sr-only">Equipment brand</label>
    <select name="brand" id="hero-brand"><option value="">Quick lookup: choose an equipment brand</option>
    ${directory.map(row => `<option value="${row.id}">${escape(row.name)}</option>`).join('')}</select>
    <button type="submit" class="outline">Find equipment ↗</button>
  </form><div class="hero-links">${link('/catalog','Browse equipment catalog →')}${link('/ask','✦ Ask the catalog AI')}</div></div>
  <figure class="hero-media"><img src="/images/owner-running-store.jpg" alt="Smiling laundromat owner welcoming a customer inside a bright, spotless modern laundromat"></figure></section>

  <section class="section playbook" id="playbook">
    <div class="section-head">
      <p class="eyebrow">Self-help roadmap</p>
      <h2>Four practical shifts that transform a tired store</h2>
      <p class="intro">You don’t need guesswork or a franchise fee. Follow a clear, repeatable system built for independent owners.</p>
    </div>
    <div class="grid four">${steps.map(([num, title, description, href, label]) => `<article class="panel step-card">
      <span class="step-num">${num}</span><h3>${title}</h3><p>${description}</p>${link(href, label + ' →')}</article>`).join('')}</div>
  </section>

  <section class="section stories" id="owner-life">
    <div class="section-head">
      <p class="eyebrow">What great systems unlock</p>
      <h2>Run the store. Lead the team. Enjoy the life.</h2>
      <p class="intro">A well-run laundromat serves the neighborhood with pride—and funds the freedom, stability, and family time you went into business for.</p>
    </div>
    <div class="grid two story-grid">${stories.map(([src, alt, tag, title, description]) => `<article class="story-card">
      <div class="story-photo"><img src="${src}" alt="${alt}" loading="lazy"></div>
      <div class="story-body"><p class="eyebrow">${tag}</p><h3>${title}</h3><p>${description}</p></div>
    </article>`).join('')}</div>
  </section>

  <section class="section panel pricing-band" aria-labelledby="pricing-heading">
    <div class="pricing-copy">
      <p class="eyebrow">Simple owner pricing</p>
      <h2 id="pricing-heading">Built to pay for itself in the first month</h2>
      <p>Start with one owner workspace, invite your bookkeeper at no extra cost, and add store attendants as your team grows.</p>
      <div class="hero-actions">${link('/signup','Create your account','button')}${link('/plans','View full plan details','button outline')}</div>
    </div>
    <dl class="pricing-points">
      <div><dt>One-time setup</dt><dd>$100</dd><small>Guided onboarding &amp; fleet setup</small></div>
      <div><dt>Owner workspace</dt><dd>$72<span>/mo</span></dd><small>All tools, scorecards &amp; financing packets</small></div>
      <div><dt>Accounting seats</dt><dd>Free</dd><small>Read-only P&amp;L &amp; document access</small></div>
      <div><dt>Staff seats</dt><dd>$2.50<span>/mo</span></dd><small>Per attendant for checklists &amp; orders</small></div>
    </dl>
  </section>

  <section class="section"><div class="section-title"><h2>Browse equipment by category</h2>${link('/catalog','View all equipment →')}</div>
  <div class="grid four">${featured.map((slug, index) => groups.find(group => group.slug === slug) || {
    slug, name: ['Commercial washers','Washer-extractors','Commercial tumble dryers','Stack dryers'][index],
  }).map((group, index) => `<a class="tile" href="/catalog?category=${encodeURIComponent(group.slug)}">
    <span class="equipment-icon equipment-${index}" aria-hidden="true"></span><strong>${escape(group.name)}</strong><span class="arrow" aria-hidden="true">↗</span></a>`).join('')}</div></section>

  <section class="section panel access-panel" id="request-access" aria-labelledby="access-heading">
    <div class="access-heading">
      <p class="eyebrow">Guided onboarding</p>
      <h2 id="access-heading">Want help setting up your store?</h2>
      <p>Tell us about your laundromat and your role—we’ll help you map your equipment, store scorecard, and upgrade path.</p>
    </div>
    ${accessForm()}
  </section>`;
}

export function catalog(groups, results, term, category, lookup) {
  const selectedBrand = lookup.directory.find(row=>row.id===lookup.brandId);
  const selectedSeries = lookup.series.find(row=>row.id===lookup.seriesId);
  return `<section class="section"><p class="eyebrow">Equipment reference</p><h1>Equipment catalog</h1>
  ${lookup.user?.is_admin ? `<div class="section-title catalog-admin-actions">
    ${link('/catalog/admin/brands/new','+ Add brand','button outline')}
    ${link('/catalog/admin/series/new'+(selectedBrand?'?brand='+selectedBrand.id:''),'+ Add series','button outline')}
    ${link('/catalog/admin/models/new'+(selectedSeries?'?series='+selectedSeries.id:''),'+ Add model','button outline')}
    ${link('/catalog/admin','Catalog administration')} ${link('/catalog/repair-kits','Repair Kit Builder','button outline')}
    ${link('/catalog/vendors','Kit vendors')} ${link('/catalog/marketplace-insurance','Marketplace insurance')} ${link('/catalog/financing','Financing partners')} ${link('/catalog/payments','Payment partnerships')} ${link('/catalog/suppliers','Supplier drop-ship')} ${link('/catalog/mcp-access','MCP access')}
  </div>` : ''}
  ${selectedBrand?.logo_url ? `<img class="catalog-identity-image" src="${escape(selectedBrand.logo_url)}" alt="${escape(selectedBrand.name)} logo" referrerpolicy="no-referrer">` : ''}
  ${selectedSeries?.picture_url ? `<img class="catalog-identity-image" src="${escape(selectedSeries.picture_url)}" alt="${escape(selectedSeries.name)}" referrerpolicy="no-referrer">` : ''}
  ${canViewParts(lookup.user) ? `<p>${link('/catalog/parts','Browse parts and kits')}</p>` : ''}
  ${selectedBrand?.description ? `<p>${escape(selectedBrand.description)} ${source({url:selectedBrand.website},'Manufacturer website')}</p>` : ''}
  ${selectedSeries?.description ? `<p>${escape(selectedSeries.description)} ${source({url:selectedSeries.website},'Series website')}</p>` : ''}
  ${lookup.user?.is_admin && selectedBrand ? link('/catalog/admin/brands/'+selectedBrand.id,'Edit brand','button outline') : ''}
  ${lookup.user?.is_admin && selectedSeries ? link('/catalog/admin/series/'+selectedSeries.id,'Edit series','button outline') : ''}
  ${equipmentLookup(lookup)}
  <details class="catalog-text-search"${term || category ? ' open' : ''}><summary>Search by keyword, part number or equipment type</summary>
  ${searchBox(term, groups, category)}</details><div class="section-title results-heading"><h2>${term ? 'Results for “' + escape(term) + '”' : 'Published models'}</h2>
  <span>${results.length}${results.length === 40 ? '+' : ''} models</span></div>
  <div class="grid three">${results.map(record => `<article class="panel"><p class="eyebrow">${escape(record.brand)}</p>
  <h3>${link(modelPath(record.slug), record.model_number + ' · ' + record.name)}</h3>
  <span class="muted">${escape(record.series)} · ${escape(record.category)}</span></article>`).join('')}</div>
  ${results.length ? '' : '<p class="panel">No published models match this selection. Try another filter or enter the equipment nameplate details in your workspace.</p>'}</section>`;
}

function equipmentLookup({ directory, series, choices, brandId, seriesId, user }) {
  const brand = directory.find(row => row.id === brandId);
  const selectedSeries = series.find(row => row.id === seriesId);
  return `<section class="panel equipment-lookup" id="equipment-lookup">
  <form class="lookup-fields" action="/catalog">
    <label for="lookup-brand">Brand</label>
    <select id="lookup-brand" name="brand"><option value="">Choose a brand</option>
    ${directory.map(row => `<option value="${row.id}" ${row.id === brandId ? 'selected' : ''}>${escape(row.name)}</option>`).join('')}</select>
    <label for="lookup-series">Series</label>
    <select id="lookup-series" name="series" ${series.length ? '' : 'disabled'}><option value="">Choose a series</option>
    ${series.map(row => `<option value="${row.id}" data-source="${escape(row.source_url)}" ${row.id === seriesId ? 'selected' : ''}>${escape(row.name)}</option>`).join('')}</select>
    <label for="lookup-model">Model number</label>
    <select id="lookup-model" name="model" ${choices.length ? '' : 'disabled'}><option value="">Choose a model</option>
    ${choices.map(row => `<option value="${escape(row.slug)}">${escape(row.model_number)}</option>`).join('')}</select>
    <button type="submit" id="lookup-submit">Browse models</button>
  </form>
  <p id="lookup-status" role="status">${selectedSeries && !choices.length ? 'Series documented. Individual models are pending.' :
    brand && !series.length ? 'No series documented for this brand yet.' : ''}</p>
  <p id="lookup-series-reference"${selectedSeries?.source_url ? '' : ' hidden'}>${selectedSeries?.source_url
    ? source({ url: selectedSeries.source_url }, 'Series reference') : ''}</p>
  ${brand?.url ? `<p class="brand-reference">Brand reference · ${source(brand)}</p>` : ''}
  <div class="serial-lookup">
    <label for="lookup-serial">Serial number <span class="muted">(optional)</span></label>
    <input id="lookup-serial" type="search" autocomplete="off" maxlength="64" placeholder="Enter at least 5 digits" aria-describedby="serial-status">
    <p id="serial-status" role="status"></p><ul id="serial-matches" class="serial-matches"></ul>
  </div>
  ${canOperate(user) ? link('/workspace/assets/new' + (brandId ? '?brand=' + brandId + (selectedSeries ? '&series=' + selectedSeries.id : '') : ''),'Add equipment from its nameplate →','manual-equipment-link') :
    user ? '' : link('/login','Sign in to register equipment →')}</section>`;
}

export function equipment(record, user, locations = []) {
  const attributes = typeof record.attributes === 'string' ? JSON.parse(record.attributes) : record.attributes;
  return `<section class="section" itemscope itemtype="https://schema.org/Product"><p class="crumb">${link('/catalog','Equipment catalog')} / ${escape(record.category)}</p>
  <p class="eyebrow">${escape(record.brand)} · ${escape(record.series)}</p><h1 itemprop="name">${escape(record.brand)} ${escape(record.model_number)}</h1>
  ${user?.is_admin ? `<p>${link('/catalog/admin/models/'+record.id,'Edit model','button outline')}
    ${link('/catalog/repair-kits?model='+record.id,'Repair Kit Builder','button outline')}
    ${link('/catalog/model-sales/'+record.id,'Worldwide sales volume')}</p>` : ''}
  <meta itemprop="model" content="${escape(record.model_number)}">
  <p class="intro" itemprop="description">${escape(record.summary)}</p>
  ${record.image ? `<figure class="catalog-image">${(record.image.asset_path || record.image.preview_url) ?
    `<img referrerpolicy="no-referrer" src="${escape(record.image.asset_path || record.image.preview_url)}" alt="${escape(record.brand + ' ' + record.model_number)}" itemprop="image">` : ''}
    <figcaption>${source(record.image,record.image.asset_path ? 'Image source' : (record.image.title || 'View manufacturer image'))}</figcaption></figure>` : ''}
  ${link('/ask?model=' + encodeURIComponent(record.slug), '✦ Ask about this model', 'button')}
  <div class="grid two section"><article class="panel"><h2>Specifications</h2>
    <dl>${Object.entries(attributes).map(([key,value]) => `<dt>${escape(key)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>
    <p>${source(record)} <small>Checked ${escape(record.verified_on)}</small></p></article>
    <article class="panel"><h2>Documentation</h2>
    ${record.documents.length ? '<ul>' + record.documents.map(doc => `<li>${source(doc)} <small>${escape(doc.kind)}</small></li>`).join('') + '</ul>' : '<p>No linked documents yet.</p>'}
    ${record.maintenance?.length ? `<details class="maintenance-summary">
      <summary><strong>Maintenance intervals</strong> <span class="muted">(${record.maintenance.length})</span></summary>
      <ul>${record.maintenance.map(item => `<li><strong>${escape(item.cadence)}</strong> · ${escape(item.task)}
        <small>${escape(item.guidance)} ${source(item,'Source')}</small></li>`).join('')}</ul>
    </details>` : ''}</article></div>
  ${record.serialRanges?.length ? `<article class="panel model-ranges"><h2>Serial ranges</h2><ul>
    ${record.serialRanges.map(range => `<li>${escape(range.serial_from)} – ${escape(range.serial_to)}
    <small>${range.is_demo ? 'Demo range for testing lookup' : source(range)}</small></li>`).join('')}
  </ul></article>` : ''}
  ${record.risks?.length ? `<article class="panel section"><h2>Risks and known issues</h2><ul>
    ${record.risks.map(risk=>`<li><strong>${escape(risk.title)}</strong><p>${escape(risk.details)} ${source(risk,'Reference')}</p></li>`).join('')}
  </ul></article>` : ''}
  <article class="panel"><h2>Verified parts & rebuild kits</h2>
  ${record.parts.length ? partsForm(record, user) : '<p>No model-specific parts fitment has been published for this equipment yet.</p>'}</article>
  ${canOperate(user) ? registration(record, user, locations) : ''}</section>`;
}

function registration(record, user, locations) {
  const content = locations.length
    ? `<form class="stack" method="post" action="/workspace/assets">
      ${formModel(record, user)}<label>Asset name<input name="name" maxlength="150" required></label>
      ${locationSelect(locations)}
      ${equipmentIdentifier()}
      ${canEditPurchases(user)?purchaseFields():''}
      <label>Equipment notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>
      <button>Add to fleet</button></form>`
    : `<p>Set up a location before adding equipment.</p>${canManageLocations(user)
      ? link('/workspace/locations/new','Set up a location','button')
      : '<p>Ask your workspace owner to add a location.</p>'}`;
  return `<article class="panel section" id="register-equipment" data-model="${escape(record.slug)}"><h2>Register this machine</h2>${content}</article>`;
}

function equipmentIdentifier() {
  return `<label>Serial number or unique equipment ID<input name="serial" maxlength="64" required></label>`;
}

function locationSelect(locations) {
  return `<label>Location<select name="location" required>
    <option value="">Choose a location</option>
    ${locations.map(location => `<option value="${location.id}">${escape(
      [location.name,location.address_line_1,location.city,location.region].filter(Boolean).join(' · '))}</option>`).join('')}
    </select></label>`;
}

export function manualEquipment(user, locations, directory, brandId, series = '') {
  if (!locations.length) return `<section class="section"><h1>Add unlisted equipment</h1><p>Save a location first.</p>
    ${link('/workspace#locations','Go to workspace locations','button')}</section>`;
  return `<section class="section narrow"><p class="crumb">${link('/catalog','Equipment catalog')}</p><h1>Add unlisted equipment</h1>
  <p>Enter the brand and model printed on the machine. These details are saved to your fleet.</p>
  <form class="panel stack" method="post" action="/workspace/assets">${csrf(user)}
  <label>Asset name<input name="name" maxlength="150" required></label>
  <label>Brand<select name="brand" required><option value="">Choose a brand</option>
  ${directory.map(row => `<option value="${row.id}" ${row.id === brandId ? 'selected' : ''}>${escape(row.name)}</option>`).join('')}</select></label>
  <label>Series (optional)<input name="series" maxlength="120" value="${escape(series)}"></label>
  <label>Model number<input name="model_number" maxlength="120" required></label>
  ${equipmentIdentifier()}${locationSelect(locations)}
  ${canEditPurchases(user)?purchaseFields():''}
  <label>Equipment notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>
  <button>Add to fleet</button></form></section>`;
}

const lgPartsIssues = new Map([
  ['5215FD3715U', 'Slow fill if kinked. Inspect for cracks, wear, or leaks.'],
  ['5215FD3715V', 'Slow fill if kinked. Inspect for cracks, wear, or leaks.'],
  ['5215ER2002G', 'Slow or incomplete draining if kinked or clogged.'],
  ['EBF61315802', 'Check the door latch and lock if the washer reports a door error with the door closed.'],
  ['4681EA2001T', 'Check for a blocked drain filter or hose before suspecting the pump motor.'],
]);

const whirlpoolPartsIssues = new Map([
  ['3406109', 'No start. Check whether the loading door closes and latches.'],
  ['W10424310', 'No start. Check that the start button is fully pressed after the vend is set.'],
  ['W10596627', 'Long drying times. Check for lint buildup on the screen and obstructions in the vent.'],
  ['W10049370', 'Long drying times. Check for lint buildup on the screen and obstructions in the vent.'],
  ['8066224', 'Long drying times. Check for restricted airflow in the exhaust path.'],
]);

const partIssuesByModel = new Map([
  ['lg-gcwf1069cs3', {
    notes: lgPartsIssues,
    manual: { url: 'https://manualsfile.com/product/pjl9l3gi5v.html', title: 'LG owner’s manual' },
  }],
  ['whirlpool-commercial-cem2745fq', {
    notes: whirlpoolPartsIssues,
    manual: { url: 'https://assets.ajmadison.com/ajmadison/itemdocs/CEM2745FQ_installation.pdf#page=24', title: 'Whirlpool installation guide' },
  }],
]);

const continentalMaintenance = 'https://continental-laundry.com/wp-content/uploads/2023/11/Inteli-Operation.pdf';
const continentalDoorBulletins = new Set(['continental-girbau-eh060','continental-girbau-eh070','continental-girbau-eh080']);
const continentalModels = new Set([...continentalDoorBulletins,'continental-girbau-eh030','continental-girbau-eh040']);

function continentalPartIssue(slug, number) {
  if (!continentalModels.has(slug)) return null;
  if (continentalDoorBulletins.has(slug) && ['11916434','563346'].includes(number)) {
    return {
      text: 'Door leakage. Check gasket condition and verify the correct profile and hardware for this unit.',
      url: 'https://continental-laundry.com/wp-content/uploads/2025/11/PB-153-EH060-70-80-RMG070-Door-Gasket-Part-Number.pdf',
      title: 'Continental PB-153',
    };
  }
  if (continentalDoorBulletins.has(slug) && number === '10407484') {
    return {
      text: 'Door lock chatter or repeated lock alarms on early units. Confirm the serial and installed lock before selecting the upgrade.',
      url: 'https://continental-laundry.com/wp-content/uploads/2025/11/ST-111-EH060-70-80-Door-Lock-Upgrade-1.pdf',
      title: 'Continental ST-111',
    };
  }
  if (['10020808','283820'].includes(number)) {
    return {
      text: 'Water at this drain can indicate worn bearing housing seals. Have authorized service inspect it.',
      url: continentalMaintenance + '#page=81',
      title: 'Inteli maintenance manual',
    };
  }
  if (['359810','563353','359828','563346'].includes(number)) {
    return {
      text: 'Check the door seal for trapped fabric or detergent buildup.',
      url: continentalMaintenance + '#page=77',
      title: 'Inteli maintenance manual',
    };
  }
  return null;
}

function partsForm(record, user) {
  const canSave = user && canOperate(user) && workspaceWide(user);
  const issues = partIssuesByModel.get(record.slug);
  const sections = [...Map.groupBy(record.parts, part => part.part_system || 'Other parts')].map(([system,parts]) =>
    `<details class="part-system"><summary><strong>${escape(system)}</strong><span>${parts.length} parts</span></summary>
    <div class="part-grid" tabindex="0" role="region" aria-label="${escape(system)} parts">
    <table aria-label="${escape(system)} parts"><thead><tr>
      <th scope="col">Part / OEM number</th><th scope="col">Type / quantity</th>
      <th scope="col">Fitment</th><th scope="col">References</th><th scope="col">Issues</th>
    </tr></thead><tbody>${parts.map(part => {
      const selectable = canSave && part.kit_eligible && part.quantity;
      const partTitle = part.part_id ? link('/catalog/parts/'+part.part_id,part.name) : escape(part.name);
      const heading = `<strong>${partTitle}</strong><small>${escape(part.part_number)}</small>`;
      const quantity = part.quantity ? 'Qty ' + part.quantity : 'Quantity undocumented';
      const serial = part.serial_from ? escape(part.serial_from) + ' – ' + escape(part.serial_to) : '';
      const photo = part.image_asset ? `<img class="part-thumb" loading="lazy" referrerpolicy="no-referrer" src="${escape(part.image_asset)}" alt="${escape(part.name)}">` : '';
      const imageSource = part.image_url ? source({url:part.image_url},part.image_title || 'View part image') : '';
      const documentedIssue = continentalPartIssue(record.slug, part.part_number);
      const issue = documentedIssue?.text || issues?.notes.get(part.part_number);
      const issueManual = documentedIssue || issues?.manual;
      return `<tr><th scope="row">${photo}
        ${selectable ? `<label class="check"><input type="checkbox" name="parts" value="${part.id}"> ${heading}</label>` : heading}
        ${part.description ? `<small>${escape(part.description)}</small>` : ''}</th>
        <td>${escape(part.part_type || '—')}<small>${escape(quantity)}</small></td>
        <td>${serial}${part.application_note ? `<small>${escape(part.application_note)}</small>` : ''}${!serial && !part.application_note ? '—' : ''}</td>
        <td>${source(part, 'Parts reference')}
        ${part.diagram_url ? source({url:part.diagram_url},'Assembly diagram') : ''}${imageSource}</td>
        <td>${issue ? `${escape(issue)}<small>${source(issueManual)}</small>` : '<span class="muted">No issue documented</span>'}</td></tr>`;
    }).join('')}</tbody></table></div></details>`).join('');
  const kitAvailable = canSave && record.parts.some(part => part.kit_eligible && part.quantity);
  if (!kitAvailable) return sections + (user ? '' : link('/login?next=' + encodeURIComponent(modelPath(record.slug)),'Sign in to build a kit →'));
  return `<form method="post" action="/workspace/kits">${formModel(record,user)}${sections}<div class="stack">
    <label>Kit name<input name="name" maxlength="150" required></label>
    <label>Machine serial number<input name="serial" maxlength="64"></label><button>Save rebuild kit</button></div></form>`;
}

export function login(error = '', next = '/workspace', social = '') {
  return `<section class="section narrow"><p class="eyebrow">Workspace access</p><h1>Sign in</h1>
  ${social?'<div class="social-login" role="group" aria-label="Sign in with a connected account">'+social+'</div><p class="sign-in-divider">or sign in with email</p>':''}
  <form class="panel stack" method="post" action="/login"><input type="hidden" name="next" value="${nextPage(next)}">${error ? `<p role="alert">${escape(error)}</p>` : ''}
  <label>Email<input name="email" type="email" autocomplete="username" maxlength="254" required></label>
  <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
  <button>Sign in</button></form><p>${link('/signup?next='+encodeURIComponent(nextPage(next)),'Create an account')} · ${link('/account/reset','Forgot password?')}</p></section>`;
}

export function signup(error='',next='/workspace') {
  return `<section class="section narrow"><h1>Create an account</h1>
    <form class="panel stack" method="post" action="/signup"><input type="hidden" name="next" value="${nextPage(next)}">
      ${error?`<p role="alert">${escape(error)}</p>`:''}
      <label>Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
      ${nextPage(next).startsWith('/workspace/invite/') ? '<p>Use the email address that received the invitation.</p>' : '<label>Workspace name<input name="organization" maxlength="150" required></label>'}
      <label>Password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="512" required></label>
      <p>By creating an account, you agree to the <a href="/terms">Terms of Use</a> and acknowledge the <a href="/privacy">Privacy Policy</a>.</p>
      <button>Create account</button>
    </form><p>${link('/login?next='+encodeURIComponent(next),'Sign in')}</p></section>`;
}

export function workspace(user, assets, kits, history, locations, renewals=0) {
  if (!canViewParts(user)) {
    return `<section class="section"><h1>${escape(user.name)}</h1><p>${user.account_status==='demo'?'Demo access. Live workspace tools require account activation.':user.role==='owner'?'Activate your subscription for workspace access.':'Guest access'}</p>
    <p>${link('/catalog','Browse equipment')} · ${link('/account/profile','Profile')} · ${link('/account/security','Account security')}${user.role==='owner' && workspaceWide(user) && user.account_status!=='demo'?' · '+link('/workspace/billing','Subscription billing'):''} · ${link('/workspace/switch','Switch workspace')}</p>
    <form method="post" action="/logout">${csrf(user)}<button class="outline">Sign out</button></form></section>`;
  }
  const grouped = Map.groupBy(kits, kit => kit.id);
  return `<section class="section"><p class="eyebrow">Organization workspace</p><h1>${escape(user.name)}</h1>
  <p>${link('/workspace/switch','Switch workspace')} · ${link('/account/profile','Profile')} · ${link('/account/security','Account security')}${user.role==='owner' && workspaceWide(user) && user.account_status!=='demo'?' · '+link('/workspace/billing','Subscription billing'):''}${canManageUsers(user)?' · '+link('/workspace/users','Users and permissions'):''}${user.is_admin?' · '+link('/catalog/admin','Catalog administration')+(user.agentRole?' · '+link('/admin/agents','Tickets and agent operations'):''):''}</p>
  ${canEditPurchases(user)?`<p>${link('/workspace/valuation','Business valuator','button outline')} ${link('/workspace/equipment-financing','Equipment financing','button outline')}</p>`:''}
  ${workspaceWide(user)?link('/workspace/supplier-cart','Supplier cart and quotes','button outline'):''}
  ${canOperate(user)?link('/workspace/laundry-driver','Assigned laundry stops','button outline'):''}
  ${user.role==='owner'&&workspaceWide(user)?link('/workspace/marketplace/outsource','Outsourcing requests','button outline')+' '+link('/workspace/marketplace/mcp','Marketplace MCP','button outline'):''}
  ${canViewMerchantPayments(user)?link('/workspace/merchant-payments','Merchant payments','button outline'):''}
  ${canAccessFinance(user)&&workspaceWide(user)?link('/workspace/accounting','Accounting','button outline'):''}
  ${user.email_verified_at&&['owner','manager','accounting','accountant'].includes(user.role)?link('/workspace/mcp-tools','Workspace MCP tools','button outline'):''}
  ${canManageGroupPurchases(user)?link('/workspace/group-purchases','Group purchasing','button outline'):''}
  ${canManageDocumentVault(user)?link('/workspace/document-vault',renewals?'Document vault · '+renewals+' renewal'+(renewals===1?'':'s')+' due':'Document vault','button outline'):''}
  ${workspaceLocations(user, locations)}
  <div class="grid two"><article class="panel" id="fleet"><h2>Equipment fleet</h2>
  ${assets.length ? '<ul>' + assets.map(asset => `<li><strong>${escape(asset.name)}</strong><small>${escape(asset.location)} · ${[asset.brand,asset.series,asset.model_number].filter(Boolean).map(escape).join(' ')} · ${escape(asset.serial_number)}</small>
  ${asset.address_line_1 ? `<small>${escape([asset.address_line_1,asset.city,asset.region,asset.postal_code].filter(Boolean).join(', '))}</small>` : ''}
  ${asset.slug ? link(modelPath(asset.slug),'Model details') : ''}
    <small>${asset.is_down?'Out of service · ':''}30-day uptime ${asset.uptime==null?'Awaiting observations':escape(asset.uptime)+'%'}</small>
    ${canOperate(user)?link('/workspace/assets/'+asset.id+'/support','QR label and downtime','purchase-link'):''}
  ${canEditPurchases(user)?link('/workspace/assets/'+asset.id+'/purchase','Edit purchase details','purchase-link'):''}
  ${asset.equipment_notes ? `<small class="equipment-notes">${escape(asset.equipment_notes)}</small>` : ''}${legacyLocationForm(user, asset, locations)}${canOperate(user) ? issueForm(user, asset) : ''}</li>`).join('') + '</ul>' : '<p>No equipment registered.</p>'}
  ${locations.length ? link('/catalog','Find a model to register →') : '<p>Equipment can be added after a location is saved.</p>'}</article>
  ${workspaceWide(user)?`<article class="panel"><h2>Saved rebuild kits</h2>
  ${[...grouped.values()].map(rows => `<section><h3>${escape(rows[0].name)}</h3><p>${escape(rows[0].model_number)} · ${escape(rows[0].serial_number || 'No serial required')}</p>
  <ul>${rows.map(row => `<li>${row.quantity} × ${escape(row.part_number)} · ${escape(row.part)}</li>`).join('')}</ul></section>`).join('') || '<p>No saved rebuild kits.</p>'}
  ${link('/catalog','Find parts for a kit →')}</article>`:''}</div>
  <section class="section" id="service-history"><h2>Service history</h2>${serviceOrders(user, assets, history)}</section>
  <form class="section" method="post" action="/logout">${csrf(user)}<button class="outline">Sign out</button></form></section>`;
}

function workspaceLocations(user, locations) {
  const canEdit = canManageLocations(user);
  const heading = locations.length ? 'Locations' : 'Set up your first location';
  const action = canGrantLocationAccess(user)
    ? link('/workspace/locations/new', locations.length ? 'Add location' : 'Set up location', 'button')
    : '';
  return `<section class="section panel location-panel" id="locations" aria-labelledby="locations-heading">
    <div class="section-title"><h2 id="locations-heading">${heading}</h2>${action}</div>
    ${locations.length ? `<div class="grid two">${locations.map(location => locationCard(location, canEdit, canEditPurchases(user), canViewScorecard(user), canAccessFinance(user), canOperateServices(user), canManageDocumentVault(user))).join('')}</div>`
    : canEdit ? '<p>Add your address, office phone, laundromat type, and services before registering equipment.</p>'
      : '<p>Ask your workspace owner to add a location before registering equipment.</p>'}
  </section>`;
}

function locationCard(location, canEdit, canValue, canScore, canFinance, canServices, canVault) {
  const business = businessTypes.find(([key]) => key === location.business_type)?.[1];
  const offerings = [...services.filter(([key]) => location.services.includes(key)),
    ...amenities.filter(([key]) => location.amenities.includes(key))];
  return `<article class="location-card">
    <div class="section-title"><h3>${escape(location.name)}</h3>
    ${canEdit ? link('/workspace/locations/' + location.id, 'Edit location') : ''}</div>
    <p>${escape(business)}</p>
    <p>${link('/workspace/locations/'+location.id+'/equipment','Equipment report')}${canValue?' · '+link('/workspace/valuation?location='+location.id,'Business valuator')+' · '+link('/workspace/equipment-financing?location='+location.id,'Equipment financing'):''}${canScore?' · '+link('/workspace/locations/'+location.id+'/scorecard','Store Scorecard'):''}${canFinance?' · '+link('/workspace/locations/'+location.id+'/financials','Financials'):''}${canServices?' · '+link('/workspace/locations/'+location.id+'/services','Services'):''}${canVault?' · '+link('/workspace/document-vault?location='+location.id,'Documents'):''}</p>
    <address>${escape(location.address_line_1)}${location.address_line_2 ? ', ' + escape(location.address_line_2) : ''}<br>
    ${escape([location.city, location.region, location.postal_code].filter(Boolean).join(', '))}<br>
    ${escape(location.country)}</address>
    ${location.office_phone ? `<p>Office phone · ${escape(location.office_phone)}</p>` : ''}
    ${offerings.length ? `<ul class="location-tags">${offerings.map(([,label]) => `<li>${escape(label)}</li>`).join('')}</ul>` : ''}
    ${location.other_offerings ? `<p>${escape(location.other_offerings)}</p>` : ''}
  </article>`;
}

function legacyLocationForm(user, asset, locations) {
  if (!canManageLocations(user) || asset.location_id || !locations.length) return '';
  return `<details class="legacy-location"><summary>Assign to a saved location</summary>
    <form class="stack" method="post" action="/workspace/assets/location">${csrf(user)}
    <input type="hidden" name="asset" value="${asset.id}">${locationSelect(locations)}
    <button type="submit">Assign location</button></form></details>`;
}

export function locationEditor(user, record = { country: 'United States' }, errors = [], team = []) {
  const title = record.id ? 'Edit location' : 'Add a location';
  const field = ([key,label,length,required,autocomplete]) => `<label>${label}
    <input name="${key}" type="${key === 'office_phone' ? 'tel' : 'text'}"
      autocomplete="${autocomplete}" maxlength="${length}" value="${escape(record[key])}" ${required ? 'required' : ''}></label>`;
  const checks = (key, legend, options) => `<fieldset><legend>${legend}</legend><div class="location-checks">
    ${options.map(([value,label]) => `<label class="check">
      <input type="checkbox" name="${key}" value="${value}" ${record[key]?.includes(value) ? 'checked' : ''}> ${escape(label)}</label>`).join('')}
  </div></fieldset>`;
  return `<section class="section narrow location-editor">
    <p class="crumb">${link('/workspace#locations','Workspace locations')}</p><h1>${title}</h1>
    ${record.id?'':'<p><a href="https://cms.4dfw.biz/directory/laundrocat">Find and request verification for an existing Laundry Center</a></p>'}
    <form class="panel stack" method="post" action="/workspace/locations">
      ${csrf(user)}${record.id ? `<input type="hidden" name="id" value="${record.id}">` : ''}
      ${errors.length ? `<p role="alert">Check these fields: ${escape(errors.join(', '))}.</p>` : ''}
      ${field(locationFields[0])}
      <label>Laundromat type<select name="business_type" required>
      <option value="">Choose a type</option>
      ${businessTypes.map(([key,label]) => `<option value="${key}" ${key === record.business_type ? 'selected' : ''}>${escape(label)}</option>`).join('')}
      </select></label>
      <fieldset><legend>Address and contact</legend><div class="location-fields">
        ${locationFields.slice(1,-1).map(field).join('')}
      </div></fieldset>
      ${checks('services','Laundry services',services)}
      ${checks('amenities','Add-ons and amenities',amenities)}
      ${field(locationFields.at(-1))}
      ${!record.id && team.length?`<label>Grant team access to this new location
        <select name="team" multiple size="${Math.max(2,Math.min(8,team.length))}">
          ${team.map(member=>`<option value="${member.id}" ${record.team?.includes(member.id)?'selected':''}>
          ${escape(member.display_name||member.email)} · ${member.role==='staff'?'Staff':member.role==='manager'?'Location admin':'Accountant'}</option>`).join('')}
        </select></label><p>Leave the list empty if you want to grant access later.</p>`:''}
      <button type="submit">Save location</button>
    </form>
  </section>`;
}

export function ask(user, record) {
  return `<section class="section narrow"><p class="eyebrow">Source-backed Q&A</p><h1>Ask the catalog</h1>
  <p class="intro">Ask about model specifications, documented parts or available manuals. Answers cite the catalog evidence they use.</p>
  ${record ? `<p>Equipment selected: <strong>${escape(record.brand)} ${escape(record.model_number)}</strong></p>` :
  `<p>${link('/catalog','Select a model from the catalog')} to ask about a specific machine.</p>`}
  ${canViewParts(user) ? `<form class="panel stack" id="ask-form" action="/api/questions" method="post">${csrf(user)}
  <input type="hidden" name="equipment" value="${escape(record?.slug)}">
  <label>Question<textarea name="question" maxlength="600" placeholder="What manuals are available for this model?" required></textarea></label>
  <button>Ask AI ✦</button></form><div id="answer" class="section" aria-live="polite"></div>` :
  user ? link('/plans','Request workspace access','button') : link('/login?next=' + encodeURIComponent('/ask' + (record ? '?model=' + record.slug : '')),'Sign in to ask a question','button')}</section>`;
}

function issueForm(user, asset) {
  return `<details><summary>Report an issue</summary><form class="stack" method="post" action="/workspace/issues">
  ${csrf(user)}<input type="hidden" name="asset" value="${asset.id}">
  <label>Issue summary<input name="summary" maxlength="200" required></label><button>Create work order</button></form></details>`;
}

function serviceOrders(user, assets, history) {
  const grouped = Map.groupBy(history, event => event.id);
  if (!grouped.size) return '<p>No work orders reported.</p>';
  return '<div class="grid two">' + [...grouped.values()].map(events => {
    const order = events[0];
    const next = { reported: 'in_progress', in_progress: 'completed' }[order.status];
    const asset = assets.find(item => item.id === order.asset_id);
    return `<article class="panel" id="work-order-${order.id}"><h3>${escape(order.summary)}</h3><p>${escape(asset?.name)} · ${order.status.replaceAll('_',' ')}</p>
    ${order.customer_report && !canOperate(user)?'' : `<ul>${events.map(event => `<li>${escape(event.note)} <small>${escape(event.created_at)} UTC</small></li>`).join('')}</ul>`}
    ${order.customer_email && canEditPurchases(user)?`<p>Customer email · ${escape(order.customer_email)}</p>`:''}
    ${next && canOperate(user) ? `<form class="stack" method="post" action="/workspace/orders">
    ${csrf(user)}<input type="hidden" name="order" value="${order.id}"><input type="hidden" name="status" value="${next}">
    <label>Service note<textarea name="note" maxlength="1000" required></textarea></label><button>${next === 'completed' ? 'Complete work order' : 'Start work'}</button></form>` : ''}</article>`;
  }).join('') + '</div>';
}

export function plans(error = '') {
  return `<section class="section"><div class="section-head"><p class="eyebrow">Owner workspace plans</p>
  <h1>Everything you need to run a cleaner, more profitable laundromat</h1>
  <p class="intro">Get the Store Scorecard, opening and closing checklists, machine QR downtime tracking, wash-and-fold and pickup tools, equipment financing packets, verified rebuild kits, and source-backed AI Q&amp;A.</p></div>
  <div class="panel pricing-band">
    <div class="pricing-copy">
      <h2>Simple, transparent pricing</h2>
      <p>Start immediately with self-service signup, or send an onboarding request below if you want guided setup for your store.</p>
      <div class="hero-actions">${link('/signup','Create an account','button')}${link('/workspace/billing','Manage subscription','button outline')}</div>
    </div>
    <dl class="pricing-points">
      <div><dt>One-time setup</dt><dd>$100</dd><small>Guided onboarding &amp; fleet setup</small></div>
      <div><dt>Owner seat</dt><dd>$72<span>/mo</span></dd><small>Full store management workspace</small></div>
      <div><dt>Accounting seats</dt><dd>Free</dd><small>Read-only financials &amp; documents</small></div>
      <div><dt>Staff seats</dt><dd>$2.50<span>/mo</span></dd><small>Per attendant for checklists &amp; orders</small></div>
    </dl>
  </div>
  <section class="section panel access-panel">
    <div class="access-heading"><h2>Request guided onboarding</h2><p>Share your store details and role so we can help you get set up.</p></div>
    ${accessForm(error)}
  </section></section>`;
}

function accessForm(error = '') {
  return `<form class="access-form" method="post" action="/plans">
  ${error ? `<p role="alert">${escape(error)}</p>` : ''}
  <label>Work email<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
  <label>Organization<input name="organization" autocomplete="organization" maxlength="150" required></label>
  <label>Role<select name="audience" required><option value="">Choose your role</option>
  <option value="owner">Laundry owner</option><option value="technician">Repair technician</option>
  <option value="engineer">Service and repair engineer</option><option value="catalog_manager">Catalog owner</option></select></label>
  <button type="submit">Request access</button></form>`;
}
