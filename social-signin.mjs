import { digest,passwordHash,random,safeEqual,withinLimit } from './auth.mjs';
import { totpConfigured,totpMatch,unseal } from './account-security.mjs';
import { mfaChallenge } from './account-routes.mjs';
import { query,transaction } from './db.mjs';
import { authorizationUrl,exchangeIdentity,socialConfig,socialProviders } from './social-oidc.mjs';
import { userMaySignIn } from './user-subscriptions.mjs';
import { escape,login,nextPage } from './views.mjs';

const root='/account/social';
const opaque=/^[a-f\d]{64}$/;
const hidden=(name,value)=>'<input type="hidden" name="'+name+'" value="'+escape(value)+'">';
const credentials='<label>Password<input name="password" type="password" autocomplete="current-password" maxlength="512" required></label>';
const otp='<label>Fresh authenticator code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></label>';

export function registerSocialSignIn(app,{origin,cookie,privatePage,protectedWrite,startSession}) {
  const setupOrigin=process.env.AUTH_SIGNIN_ORIGIN||'https://laundry.center';
  const config=provider=>{
    const settings=origin===setupOrigin&&socialConfig(provider);
    if (!settings||settings.formPost&&!origin.startsWith('https:')) return null;
    return settings;
  };
  const brands=Object.entries(socialProviders);
  const buttons=next=>brands.filter(([key])=>config(key)).map(([key,{name}])=>
    '<a class="button outline" href="'+root+'/'+key+'/start?next='+encodeURIComponent(nextPage(next))+'">Sign in with '+name+'</a>').join(' ');
  const security=async (user,hasMfa,notice)=>{
    const links=await query('SELECT provider,client_id,subject_id,provider_email FROM user_social_identities WHERE user_id=?',[user.id]);
    return '<h2>Connected sign-in accounts</h2><p>Connect a provider to verify its account ID. Your Laundry Center password remains available.</p>'+
      (notice==='connected'?'<p role="status">Sign-in account connected.</p>':notice==='removed'?'<p role="status">Sign-in account disconnected.</p>':'')+
      brands.map(([key,{name}])=>{
        const linked=links.find(row=>row.provider===key);
        const settings=config(key);
        const action=linked?'unlink':'link';
        return '<details><summary>'+name+' · '+(linked?'Connected':settings?'Available':'Setup required')+'</summary>'+
          (linked?'<p>Provider ID <code>'+escape(linked.subject_id)+'</code>'+ (linked.provider_email?' · '+escape(linked.provider_email):'')+
            (!settings||linked.client_id!==settings.client?' · Sign-in is unavailable with the current provider configuration.':'')+'</p>':'')+
          (settings||linked?'<form class="panel stack" method="post" action="'+root+'/'+key+'/'+action+'">'+hidden('csrf',user.csrf)+
            credentials+(hasMfa?otp:'')+'<button>'+(linked?'Disconnect ':'Connect ')+name+'</button></form>':'<p>Provider setup is pending.</p>')+'</details>';
      }).join('');
  };
  const fail=(res,link=false)=>res.status(400).page(link?'Connection unsuccessful':'Sign in',
    link?'<section class="section narrow"><h1>Connection unsuccessful</h1><p>Check your password and authenticator code. The provider account may already be connected.</p><a href="/account/security">Return to Account Security</a></section>':
      login('Sign-in could not be completed. For a new connection, sign in with your password and connect the provider in Account Security.','/workspace',buttons('/workspace')));
  const sameOrigin=(req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const browserOptions=settings=>({httpOnly:true,secure:origin.startsWith('https:'),sameSite:settings.formPost?'none':'lax',path:root+'/'+settings.provider+'/callback'});

  async function begin(req,res,settings,next,sessionHash=null) {
    const state=random(),nonce=random(),verifier=random(),browser=random();
    const callback=origin+root+'/'+settings.provider+'/callback';
    await query('DELETE FROM social_signin_states WHERE expires_at<=UTC_TIMESTAMP()');
    await query(`INSERT INTO social_signin_states(state_hash,browser_hash,provider,nonce,verifier,callback_url,next_path,session_hash,expires_at)
      VALUES(?,?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE))`,
      [digest(state),digest(browser),settings.provider,nonce,verifier,callback,nextPage(next),sessionHash]);
    const target=authorizationUrl(settings,state,nonce,verifier,callback);
    res.cookie('lc_social',browser,{...browserOptions(settings),maxAge:600000});
    if (!sessionHash) return res.redirect(303,target);
    // Chrome can apply form-action to a POST's redirect chain. Commit a same-origin page first.
    return res.page('Continue to '+settings.name,
      '<section class="section narrow"><h1>Continue to '+settings.name+'</h1>'+
      '<p>Authorize Laundry Center to use your '+settings.name+' account to sign in.</p>'+
      '<a class="button" data-social-handoff href="'+escape(target)+'">Continue to '+settings.name+'</a>'+
      '<script src="/social-handoff.js" defer></script></section>');
  }
  async function reauthenticate(req,db) {
    const [user]=await query('SELECT password_hash,account_status,totp_secret,totp_counter FROM users WHERE id=? FOR UPDATE',[req.user.id],db);
    const password=req.body?.password;
    if (!userMaySignIn(user)||typeof password!=='string'||password.length>512||
        !safeEqual(passwordHash(password,user.password_hash.split(':')[0]),user.password_hash)) return false;
    if (!user.totp_secret) return true;
    if (!totpConfigured()) return false;
    const step=totpMatch(unseal(user.totp_secret,req.user.id),req.body.code,user.totp_counter);
    if (step===null) return false;
    await query('UPDATE users SET totp_counter=? WHERE id=?',[step,req.user.id],db);
    return true;
  }

  app.use(root,(req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    next();
  });
  app.get(root+'/:provider/start',async(req,res)=>{
    const settings=config(req.params.provider);
    if (!settings) return res.sendStatus(404);
    if (!await withinLimit('social-start:'+req.ip,40,900)) return res.sendStatus(429);
    return begin(req,res,settings,req.query.next);
  });
  app.post(root+'/:provider/:action', (req,res,next)=>{
    if (req.params.action==='callback') return next('route');
    if (!Object.hasOwn(socialProviders,req.params.provider)||!['link','unlink'].includes(req.params.action)) return res.sendStatus(404);
    next();
  },privatePage,sameOrigin,protectedWrite,async(req,res)=>{
    const {provider,action}=req.params,settings=config(provider);
    if (action==='link'&&!settings) return res.sendStatus(404);
    if (!await withinLimit('social-change:'+req.user.id,8,900)) return res.sendStatus(429);
    const allowed=await transaction(async db=>{
      if (!await reauthenticate(req,db)) return false;
      if (action==='unlink') await query('DELETE FROM user_social_identities WHERE user_id=? AND provider=?',[req.user.id,provider],db);
      return true;
    });
    if (!allowed) return fail(res,true);
    return action==='unlink'?res.redirect(303,'/account/security?social=removed'):
      begin(req,res,settings,'/account/security',req.user.tokenHash);
  });

  const callback=async(req,res)=>{
    const settings=config(req.params.provider);
    if (!settings||req.method!==(settings.formPost?'POST':'GET')) return res.sendStatus(404);
    const source=settings.formPost?req.body:req.query;
    const state=source?.state;
    const browser=req.headers.cookie?.match(/(?:^|;\s*)lc_social=([a-f\d]{64})(?:;|$)/)?.[1];
    if (typeof state!=='string'||!opaque.test(state)||!browser) return fail(res);
    const record=await transaction(async db=>{
      const [row]=await query(`SELECT * FROM social_signin_states WHERE state_hash=? AND browser_hash=? AND provider=?
        AND callback_url=? AND expires_at>UTC_TIMESTAMP() FOR UPDATE`,
      [digest(state),digest(browser),settings.provider,origin+root+'/'+settings.provider+'/callback'],db);
      if (row) await query('DELETE FROM social_signin_states WHERE state_hash=?',[row.state_hash],db);
      return row;
    });
    if (!record) return fail(res);
    res.clearCookie('lc_social',browserOptions(settings));
    if (typeof source.code!=='string'||!source.code||source.code.length>4096||source.error) return fail(res,Boolean(record.session_hash));
    let identity;
    try { identity=await exchangeIdentity(settings,record,source.code); }
    catch { return fail(res,Boolean(record.session_hash)); }
    const subject=Buffer.from(identity.subject);
    if (record.session_hash) {
      try {
        const connected=await transaction(async db=>{
          const [session]=await query('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>UTC_TIMESTAMP()',[record.session_hash],db);
          if (!session) return false;
          const [user]=await query('SELECT account_status FROM users WHERE id=? FOR UPDATE',[session.user_id],db);
          const [active]=await query('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>UTC_TIMESTAMP() FOR UPDATE',[record.session_hash],db);
          if (!userMaySignIn(user)||active?.user_id!==session.user_id) return false;
          if (req.user&&req.user.id!==session.user_id) return false;
          const [existing]=await query('SELECT client_id,subject_id FROM user_social_identities WHERE user_id=? AND provider=?',[session.user_id,settings.provider],db);
          if (existing) return existing.client_id===settings.client&&existing.subject_id.equals(subject);
          await query('INSERT INTO user_social_identities(user_id,provider,client_id,subject_id,provider_email) VALUES(?,?,?,?,?)',
            [session.user_id,settings.provider,settings.client,subject,identity.email],db);
          return true;
        });
        return connected?res.redirect(303,'/account/security?social=connected'):fail(res,true);
      } catch(error) {
        if (error.code==='ER_DUP_ENTRY') return fail(res,true);
        throw error;
      }
    }
    const result=await transaction(async db=>{
      const [link]=await query('SELECT user_id FROM user_social_identities WHERE provider=? AND client_id=? AND subject_id=?',
        [settings.provider,settings.client,subject],db);
      if (!link) return null;
      const [account]=await query('SELECT id,account_status,totp_secret FROM users WHERE id=? FOR UPDATE',[link.user_id],db);
      if (!userMaySignIn(account)) return null;
      const [current]=await query('SELECT user_id FROM user_social_identities WHERE provider=? AND client_id=? AND subject_id=? FOR UPDATE',
        [settings.provider,settings.client,subject],db);
      if (current?.user_id!==account.id) return null;
      const [membership]=await query('SELECT org_id FROM memberships WHERE user_id=? ORDER BY org_id LIMIT 1',[account.id],db);
      if (!membership) return null;
      const next=nextPage(record.next_path);
      if (account.totp_secret) return {challenge:await mfaChallenge({...account,org_id:membership.org_id},next,db)};
      const session=random();
      await query('INSERT INTO sessions VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 12 HOUR))',
        [digest(session),account.id,membership.org_id,random()],db);
      return {session,next};
    });
    if (!result) return fail(res);
    if (result.challenge) return res.cookie('lc_mfa',result.challenge,{...cookie,maxAge:300000}).redirect(303,'/account/mfa');
    return startSession(res,null,null,result.next,result.session);
  };
  app.get(root+'/:provider/callback',callback);
  app.post(root+'/:provider/callback',callback);
  return {buttons,security};
}
