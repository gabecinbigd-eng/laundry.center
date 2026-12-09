export const socialProviders = {
  linkedin: 'LinkedIn Insight Tag',
  meta: 'Meta Pixel (Facebook and Instagram)',
  x: 'X Pixel',
  pinterest: 'Pinterest Tag',
  temu: 'Temu',
  other: 'Other',
};

export function migrateSocialProfile(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile_social_integrations (
      email TEXT NOT NULL REFERENCES accounts(email), provider TEXT NOT NULL, label TEXT NOT NULL,
      identifier TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(email,provider,label));
    INSERT OR IGNORE INTO cms_migrations(version) VALUES(3);
  `);
}

export function saveSocialIntegration(db,email,provider,label,identifier,{keepExisting=false}={}) {
  if (!Object.hasOwn(socialProviders,provider)) throw Error('Choose a provider.');
  const name=provider==='other'?label.trim():'';
  if (provider==='other'&&(!name||name.length>80)) throw Error('Enter a platform name.');
  const id=identifier.trim();
  const allowed=['linkedin','meta','pinterest'].includes(provider)?/^\d{1,32}$/:/^[a-zA-Z\d][a-zA-Z\d_.:-]{0,95}$/;
  if (!allowed.test(id)) throw Error('Enter the provider’s ID. Paste the identifier without script code or credentials.');
  const update=keepExisting?'DO NOTHING':'DO UPDATE SET identifier=excluded.identifier,updated_at=CURRENT_TIMESTAMP';
  db.prepare(`INSERT INTO profile_social_integrations(email,provider,label,identifier) VALUES(?,?,?,?)
    ON CONFLICT(email,provider,label) ${update}`).run(email,provider,name,id);
}

export function emailCampaignLink(destination,campaign) {
  const url=URL.parse(destination);
  if (!url||url.protocol!=='https:'||url.username||url.password) throw Error('Enter a public HTTPS landing page.');
  if (!campaign.trim()) throw Error('Enter a campaign name.');
  url.searchParams.set('utm_source','4dfw_cms');
  url.searchParams.set('utm_medium','email');
  url.searchParams.set('utm_campaign',campaign.trim());
  return url.href;
}

export function socialProfilePage(db,res,session,{e,input,formStart,reply},link='') {
  const action='/profile';
  const start=kind=>formStart(action,session.csrf)+`<input type="hidden" name="action" value="${kind}">`;
  const rows=db.prepare('SELECT provider,label,identifier FROM profile_social_integrations WHERE email=? ORDER BY provider,label').all(session.email);
  const options=(current='')=>`<select name="provider">${Object.entries(socialProviders).map(([key,label])=>
    `<option value="${key}"${key===current?' selected':''}>${e(label)}</option>`).join('')}</select>`;
  const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
  const button=label=>`<button>${label}</button></form>`;
  return reply(res,200,'Your profile',
    `<p>${e(session.email)}</p><h2>Social Media</h2>
      <p>Store partner and tag IDs here. Social ad tags are website integrations. Saving an ID does not activate website tracking or track an email open.</p>`+
    rows.map(row=>'<section><h3>'+e(row.label||socialProviders[row.provider])+'</h3>'+
      start('save')+hidden('provider',row.provider)+hidden('label',row.label)+
      `<label>Partner or tag ID<input name="identifier" value="${e(row.identifier)}" required maxlength="96"></label>`+button('Update ID')+
      start('remove')+hidden('provider',row.provider)+hidden('label',row.label)+button('Remove ID')+'</section>').join('')+
    '<h3>Add a platform</h3>'+start('save')+`<label>Platform${options()}</label>`+
    input('Platform name for Other','label',false)+input('Partner or tag ID','identifier')+button('Save ID')+
    '<h3>Campaign link for email</h3><p>Paste this link into an email template to label visits as email traffic in your landing-page analytics.</p>'+
    start('link')+input('Public landing-page URL','destination')+input('Campaign name','campaign')+button('Build email link')+
    (link?`<label>Copy this link<textarea readonly rows="3">${e(link)}</textarea></label>`:''));
}
