import { userMaySignIn } from './user-subscriptions.mjs';
import { query, transaction } from './db.mjs';
import { digest, passwordHash, random, safeEqual, withinLimit } from './auth.mjs';
import { accountToken, issueAccountToken, mailConfigured, newTotpSecret, seal, sendAccountMail,
  totpConfigured, totpMatch, unseal, validEmail, validPassword } from './account-security.mjs';
import { escape, nextPage } from './views.mjs';

const field = (name, label, type = 'text', attributes = '') =>
  `<label>${label}<input name="${name}" type="${type}" ${attributes} required></label>`;
const password = field('password','Password','password','autocomplete="current-password" maxlength="512"');
const newPassword = field('password','New password','password','autocomplete="new-password" minlength="12" maxlength="512"');
const otp = field('code','Authenticator code','text','inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"');
const hidden = (key,value) => `<input type="hidden" name="${key}" value="${escape(value)}">`;
const form = (action, fields, label) =>
  `<form class="panel stack" method="post" action="${action}">${fields}<button>${label}</button></form>`;
function page(res,title,body,status=200) {
  return res.status(status).page(title,`<section class="section narrow"><h1>${title}</h1>${body}</section>`);
}

export async function emailVerification(user, origin, next) {
  if (!mailConfigured()) return false;
  const code = await issueAccountToken(user.id,'verify',86400,nextPage(next));
  return sendAccountMail(user.email,'Verify your Laundry Center email',
    'Verify your email using this link within 24 hours:\n'+origin+'/account/verify/'+code);
}

async function consume(code,purpose,work) {
  const token = await accountToken(code,purpose);
  if (!token) return null;
  return transaction(async db => {
    const [user] = await query('SELECT * FROM users WHERE id=? FOR UPDATE',[token.user_id],db);
    const locked = await accountToken(code,purpose,db);
    if (!userMaySignIn(user) || !locked) return null;
    const result = await work(user,locked,db);
    if (result) await query('DELETE FROM account_tokens WHERE token_hash=?',[locked.token_hash],db);
    return result;
  });
}

export const mfaChallenge = (user,next,db) =>
  issueAccountToken(user.id,'mfa',300,JSON.stringify([user.org_id,next]),db);

export function registerAccountRoutes(app, {origin,cookie,privatePage,protectedWrite,startSession,social}) {
  const sameOrigin = (req,res,next) => req.headers.origin === origin ? next() : res.sendStatus(403);
  const limited = (req,action,max=20) => withinLimit('account:'+action+':'+req.ip,max,900);
  const challenge = req => req.headers.cookie?.match(/(?:^|;\s*)lc_mfa=([a-f0-9]{64})(?:;|$)/)?.[1];
  app.use('/account',(req,res,next) => {
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    next();
  });

  app.get('/account/security',privatePage,async (req,res) => {
    res.set('Referrer-Policy','same-origin');
    const [user] = await query('SELECT totp_secret FROM users WHERE id=?',[req.user.id]);
    page(res,'Account security',
      (req.user.email_verified_at ? '<p>Email verified.</p>' :
        form('/account/verify',hidden('csrf',req.user.csrf)+hidden('next',nextPage(req.query.next)),'Send verification email')) +
      `<h2>Authenticator app</h2><p>${user.totp_secret?'Two-factor authentication is enabled.':'Add a time-based code to your sign-in.'}</p>` +
      (totpConfigured() ? form(user.totp_secret?'/account/mfa/disable':'/account/mfa/setup',
        hidden('csrf',req.user.csrf)+password+(user.totp_secret?otp:''),user.totp_secret?'Disable MFA':'Set up MFA') :
        '<p>Authenticator setup is currently unavailable.</p>')+
      (social?await social.security(req.user,Boolean(user.totp_secret),req.query.social):''));
  });

  app.post('/account/verify',sameOrigin,protectedWrite,async (req,res) => {
    if (!(await withinLimit('verify:user:'+req.user.id,3,900))) return res.sendStatus(429);
    if (req.user.email_verified_at) return res.redirect(303,nextPage(req.body.next));
    const sent = await emailVerification(req.user,origin,req.body.next);
    return page(res,'Verify your email',sent ? '<p>Check your inbox for the verification link.</p>' :
      '<p>Email delivery is unavailable. Try again from Account security.</p>',sent?200:503);
  });
  app.get('/account/verify/:code',async (req,res) => {
    const token = await accountToken(req.params.code,'verify');
    if (!token) return res.sendStatus(404);
    if (!req.user) return res.redirect(303,'/login?next='+encodeURIComponent('/account/verify/'+req.params.code));
    if (req.user.id!==token.user_id) return res.sendStatus(403);
    return page(res,'Verify your email',form('/account/verify/'+req.params.code,'','Verify email'));
  });
  app.post('/account/verify/:code',sameOrigin,async (req,res) => {
    if (!req.user) return res.sendStatus(403);
    if (!await limited(req,'verify')) return res.sendStatus(429);
    const result = await consume(req.params.code,'verify',async (user,token,db) => {
      if (user.id!==req.user.id) return null;
      await query('UPDATE users SET email_verified_at=COALESCE(email_verified_at,UTC_TIMESTAMP()) WHERE id=?',[user.id],db);
      await query("DELETE FROM account_tokens WHERE user_id=? AND purpose='verify'",[user.id],db);
      return {user:user.id,next:nextPage(token.context)};
    });
    if (!result) return res.sendStatus(404);
    return res.redirect(303,result.next);
  });

  app.get('/account/reset',(req,res) => page(res,'Reset password',form('/account/reset',
    field('email','Email','email','autocomplete="email" maxlength="254"'),'Send reset link')));
  app.post('/account/reset',sameOrigin,async (req,res) => {
    if (!await limited(req,'reset')) return res.sendStatus(429);
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (validEmail(email) && await withinLimit('reset:email:'+email,3,900) && mailConfigured()) {
      const [user] = await query("SELECT id FROM users WHERE email=? AND account_status<>'inactive'",[email]);
      if (user) {
        const code = await issueAccountToken(user.id,'reset',1800);
        await sendAccountMail(email,'Reset your Laundry Center password',
          'Use this link within 30 minutes to reset your password:\n'+origin+'/account/reset/'+code);
      }
    }
    return page(res,'Check your email','<p>If an account matches that email, we’ll send a password reset link.</p>');
  });
  app.get('/account/reset/:code',async (req,res) => {
    if (!await accountToken(req.params.code,'reset')) return res.sendStatus(404);
    return page(res,'Choose a new password',form('/account/reset/'+req.params.code,newPassword,'Save password'));
  });
  app.post('/account/reset/:code',sameOrigin,async (req,res) => {
    if (!await limited(req,'reset-confirm')) return res.sendStatus(429);
    if (!validPassword(req.body?.password)) return res.sendStatus(422);
    const result = await consume(req.params.code,'reset',async (user,token,db) => {
      await query('UPDATE users SET password_hash=?,totp_pending=NULL WHERE id=?',[passwordHash(req.body.password),user.id],db);
      await query('DELETE FROM sessions WHERE user_id=?',[user.id],db);
      await query("DELETE FROM account_tokens WHERE user_id=? AND purpose IN ('reset','mfa')",[user.id],db);
      return true;
    });
    if (!result) return res.sendStatus(404);
    res.clearCookie('lc_session',cookie).clearCookie('lc_mfa',cookie).redirect(303,'/login');
  });

  app.get('/account/mfa',async (req,res) => {
    res.set('Referrer-Policy','same-origin');
    if (!await accountToken(challenge(req),'mfa')) return res.redirect(303,'/login');
    return page(res,'Enter your authenticator code',form('/account/mfa',otp,'Sign in'));
  });
  app.post('/account/mfa',sameOrigin,async (req,res) => {
    const code = challenge(req);
    const token = await accountToken(code,'mfa');
    if (!token) return res.redirect(303,'/login');
    if (!await limited(req,'mfa') || !await withinLimit('mfa:user:'+token.user_id,8,300)) return res.sendStatus(429);
    const result = await consume(code,'mfa',async (user,locked,db) => {
      if (!user.totp_secret || !totpConfigured()) return null;
      const counter = totpMatch(unseal(user.totp_secret,user.id),req.body?.code,user.totp_counter);
      if (counter === null) return null;
      const [org,next] = JSON.parse(locked.context);
      const [membership] = await query('SELECT role FROM memberships WHERE user_id=? AND org_id=?',[user.id,org],db);
      if (!membership) return null;
      await query('UPDATE users SET totp_counter=? WHERE id=?',[counter,user.id],db);
      const session = random();
      await query('INSERT INTO sessions VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 12 HOUR))',
        [digest(session),user.id,org,random()],db);
      return {session,next};
    });
    if (!result) {
      res.set('Referrer-Policy','same-origin');
      return page(res,'Enter your authenticator code',
        '<p role="alert">The code was invalid or already used.</p>'+form('/account/mfa',otp,'Sign in'),422);
    }
    res.clearCookie('lc_mfa',cookie);
    return startSession(res,null,null,nextPage(result.next),result.session);
  });

  app.post('/account/mfa/:action',sameOrigin,protectedWrite,async (req,res) => {
    const action = req.params.action;
    if (!['setup','enable','disable'].includes(action)) return res.sendStatus(404);
    if (!totpConfigured()) return res.sendStatus(503);
    if (!req.user.email_verified_at) return res.sendStatus(403);
    if (!await withinLimit('mfa-change:user:'+req.user.id,8,900)) return res.sendStatus(429);
    const result = await transaction(async db => {
      const [user] = await query('SELECT * FROM users WHERE id=? FOR UPDATE',[req.user.id],db);
      const [session] = await query('SELECT token_hash FROM sessions WHERE token_hash=? AND expires_at>UTC_TIMESTAMP()',
        [req.user.tokenHash],db);
      if (!session || !user.email_verified_at) return null;
      if (action !== 'enable' && (!validPassword(req.body?.password) ||
        !safeEqual(passwordHash(req.body.password,user.password_hash.split(':')[0]),user.password_hash))) return null;
      if (action === 'setup' && !user.totp_secret) {
        const secret = newTotpSecret();
        await query('UPDATE users SET totp_pending=? WHERE id=?',
          [Date.now()+':'+seal(secret,req.user.tokenHash),user.id],db);
        return {secret};
      }
      const [issued, pending] = user.totp_pending?.split(':') || [];
      let secret;
      if (action==='enable' && !user.totp_secret && pending && Date.now()-Number(issued)<600000) {
        try { secret = unseal(pending,req.user.tokenHash); } catch { return null; }
      }
      if (action==='disable' && user.totp_secret) secret = unseal(user.totp_secret,user.id);
      if (!secret) return null;
      const counter = totpMatch(secret,req.body?.code,user.totp_counter);
      if (counter === null) return null;
      await query('UPDATE users SET totp_pending=NULL,totp_secret=?,totp_counter=? WHERE id=?',
        [action==='enable'?seal(secret,user.id):null,action==='enable'?counter:null,user.id],db);
      await query('DELETE FROM sessions WHERE user_id=?',[user.id],db);
      await query("DELETE FROM account_tokens WHERE user_id=? AND purpose='mfa'",[user.id],db);
      return {};
    });
    if (!result) return page(res,'Authenticator setup','<p role="alert">Check your password or enter a fresh code.</p><a href="/account/security">Account security</a>',422);
    if (result.secret) return page(res,'Add an authenticator',
      `<p>Add a time-based account named Laundry Center in your authenticator app. Enter this setup key within ten minutes, then enter the current six-digit code.</p><p><code>${result.secret}</code></p>`+
      form('/account/mfa/enable',hidden('csrf',req.user.csrf)+otp,'Enable MFA'));
    return res.clearCookie('lc_session',cookie).redirect(303,'/login');
  });
}
