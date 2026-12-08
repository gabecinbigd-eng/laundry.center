import { createHash, createHmac } from 'node:crypto';
import { query, transaction } from './db.mjs';
import { digest, random, safeEqual, withinLimit } from './auth.mjs';
import { escape } from './views.mjs';
import { csrf, hidden } from './user-admin.mjs';

const accessPath='/catalog/mcp-access';
const scope='catalog:edit';
const stableCallback='https://chatgpt.com/connector_platform_oauth_redirect';
const opaque=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const pkce=value=>typeof value==='string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value);
const admin=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
const callback=value=>{
  if (value===stableCallback) return stableCallback;
  const url=typeof value==='string' && value.length<=700?URL.parse(value):null;
  return url && ['https://chatgpt.com','https://chat.openai.com'].includes(url.origin) &&
    /^\/connector\/oauth(?:\/[a-zA-Z0-9_-]+)?\/?$/.test(url.pathname) &&
    !url.username && !url.password && !url.hash && !url.search ? url.href : null;
};

export function registerMcpAccess(app,origin,privatePage,protectedWrite){
  const resource=origin+'/mcp';
  const resourceMetadata={
    resource,authorization_servers:[origin],scopes_supported:[scope],bearer_methods_supported:['header'],
  };
  app.get(['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'],(req,res)=>res.json(resourceMetadata));
  app.get('/.well-known/oauth-authorization-server',(req,res)=>res.json({
    issuer:origin,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',
    response_types_supported:['code'],grant_types_supported:['authorization_code'],
    token_endpoint_auth_methods_supported:['client_secret_basic','client_secret_post'],code_challenge_methods_supported:['S256'],
    scopes_supported:[scope],authorization_response_iss_parameter_supported:true,
  }));
  app.get(accessPath,privatePage,admin,async(req,res)=>{
    const [clients,tokens]=await Promise.all([
      query('SELECT client_id,label,redirect_uri FROM catalog_mcp_clients ORDER BY label'),
      query('SELECT token_hash,label,expires_at FROM catalog_mcp_tokens WHERE expires_at>UTC_TIMESTAMP() AND client_id IS NULL ORDER BY created_at DESC'),
    ]);
    res.page('MCP access',`<section class="section"><h1>MCP access</h1><p><a href="/catalog">Catalog</a></p>
      <p>Server URL <code>${escape(resource)}</code></p>
      <div class="grid two"><section class="panel"><h2>ChatGPT OAuth</h2>
        <p>Use the prefilled ChatGPT callback URL unless your connector supplies a different one. Copy the client ID and secret into the connector’s OAuth settings, then sign in as a LaundroCat Admin to approve catalog access.</p>
        <form class="stack" method="post" action="${accessPath}">${csrf(req.user)}${hidden('action','client')}
        <label>Connection name<input name="label" maxlength="100" required></label>
        <label>ChatGPT callback URL<input type="url" name="redirect" maxlength="700" value="${stableCallback}" required></label><button>Register connection</button></form>
        ${clients.length?`<ul>${clients.map(client=>`<li>${escape(client.label)}<small>${escape(client.redirect_uri)}</small>
          <form method="post" action="${accessPath}">${csrf(req.user)}${hidden('action','revoke-client')}${hidden('key',client.client_id)}<button>Revoke connection</button></form></li>`).join('')}</ul>`:''}
      </section><section class="panel"><h2>Bearer-token clients</h2><p>Create a 30-day catalog editor token for Codex or the Responses API.</p>
        <form class="stack" method="post" action="${accessPath}">${csrf(req.user)}${hidden('action','token')}
        <label>Token name<input name="label" maxlength="100" required></label><button>Create token</button></form>
        ${tokens.length?`<ul>${tokens.map(token=>`<li>${escape(token.label)}<small>Expires ${escape(token.expires_at)} UTC</small>
         <form method="post" action="${accessPath}">${csrf(req.user)}${hidden('action','revoke-token')}${hidden('key',token.token_hash)}<button>Revoke token</button></form></li>`).join('')}</ul>`:''}
      </section></div></section>`);
  });

  app.post(accessPath,protectedWrite,admin,async(req,res)=>{
    const label=typeof req.body.label==='string'?req.body.label.trim():'';
    const key=req.body.key;
    const oneTime=(title,fields)=>res.page(title,`<section class="section narrow"><h1>${title}</h1><p>Copy these credentials now. The secret is shown once.</p>
      ${fields.map(([label,value])=>`<label>${label}<input readonly value="${escape(value)}"></label>`).join('')}<p><a href="${accessPath}">Back to MCP access</a></p></section>`);
    switch(req.body.action){
      case 'client': {
        const redirect=callback(req.body.redirect);
        if (!redirect || !label || label.length>100) return res.status(422).page('Check connection details','<h1>Check connection details</h1><p>Enter a connection name and the ChatGPT OAuth callback URL.</p><a href="'+accessPath+'">Back to MCP access</a>');
        const client=random(),secret=random();
        await query('INSERT INTO catalog_mcp_clients(client_id,secret_hash,label,redirect_uri,created_by) VALUES (?,?,?,?,?)',[client,digest(secret),label,redirect,req.user.id]);
        return oneTime('ChatGPT OAuth credentials',[['Client ID',client],['Client secret',secret]]);
      }
      case 'token': {
        if (!label || label.length>100) return res.sendStatus(422);
        const token=random();
        await query('INSERT INTO catalog_mcp_tokens(token_hash,label,user_id,expires_at) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 DAY))',[digest(token),label,req.user.id]);
        return oneTime('Catalog editor token',[['Token',token]]);
      }
      case 'revoke-client':
        if (!opaque(key)) return res.sendStatus(422);
        await transaction(async db=>{
          await query('SELECT client_id FROM catalog_mcp_clients WHERE client_id=? FOR UPDATE',[key],db);
          await query('DELETE FROM catalog_mcp_tokens WHERE client_id=?',[key],db);
          await query('DELETE FROM catalog_mcp_authorizations WHERE client_id=?',[key],db);
          await query('DELETE FROM catalog_mcp_clients WHERE client_id=?',[key],db);
        });
        break;
      case 'revoke-token':
        if (!opaque(key)) return res.sendStatus(422);
        await query('DELETE FROM catalog_mcp_tokens WHERE token_hash=? AND client_id IS NULL',[key]);
        break;
      default: return res.sendStatus(422);
    }
    res.redirect(303,accessPath);
  });

  app.get('/oauth/authorize',async(req,res)=>{
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    const {client_id,redirect_uri,response_type,code_challenge,code_challenge_method,state='',resource:target,scope:requested}=req.query;
    if (!opaque(client_id) || response_type!=='code' || code_challenge_method!=='S256' ||
      !/^[A-Za-z0-9_-]{43}$/.test(typeof code_challenge==='string'?code_challenge:'') || typeof state!=='string' || state.length>512 ||
      (target!==undefined && target!==resource) || (requested!==undefined && requested!==scope)) return res.sendStatus(400);
    const [client]=await query('SELECT redirect_uri FROM catalog_mcp_clients WHERE client_id=?',[client_id]);
    if (!client || redirect_uri!==client.redirect_uri) return res.sendStatus(400);
    if (!(await withinLimit('catalog-mcp-authorize:'+client_id,120,3600))) return res.sendStatus(429);
    const request=random();
    await query('INSERT INTO catalog_mcp_authorizations(request_hash,client_id,challenge,state,expires_at) VALUES (?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE))',
      [digest(request),client_id,code_challenge,state]);
    const path='/catalog/mcp-consent/'+request;
    res.redirect(303,req.user?path:'/login?next='+encodeURIComponent(path));
  });
  const unavailable=res=>res.status(410).page('Authorization request ended',
    '<section class="section narrow"><h1>Authorization request ended</h1><p>Return to ChatGPT and reconnect LaundroCat to start a fresh authorization.</p></section>');
  const authorizationQuery=`SELECT a.state,a.code_hash,a.user_id,c.redirect_uri,c.secret_hash,c.label
    FROM catalog_mcp_authorizations a JOIN catalog_mcp_clients c ON c.client_id=a.client_id
    WHERE a.request_hash=? AND a.expires_at>UTC_TIMESTAMP()`;
  const codeFor=(request,user,secret)=>createHmac('sha256',secret).update('laundrocat-oauth:'+request+':'+user).digest('hex');
  const callbackFor=(row,code)=>{
    const uri=new URL(row.redirect_uri);
    if (row.state) uri.searchParams.set('state',row.state);
    uri.searchParams.set('iss',origin);
    if (code) uri.searchParams.set('code',code);
    else uri.searchParams.set('error','access_denied');
    return uri.href;
  };
  const approvedCallback=(row,req)=>{
    if (row.user_id!==req.user.id) return null;
    const code=codeFor(req.params.request,req.user.id,row.secret_hash);
    return safeEqual(row.code_hash,digest(code))?callbackFor(row,code):null;
  };
  app.get('/catalog/mcp-consent/:request',privatePage,admin,async(req,res)=>{
    res.set('Referrer-Policy','no-referrer');
    if (!opaque(req.params.request)) return unavailable(res);
    const [row]=await query(authorizationQuery,[digest(req.params.request)]);
    if (!row) return unavailable(res);
    if (row.code_hash) {
      const redirect=approvedCallback(row,req);
      return redirect?res.redirect(303,redirect):unavailable(res);
    }
    // Chromium applies form-action to the redirect after the consent POST.
    const redirect = callback(row.redirect_uri);
    if (!redirect) return unavailable(res);
    const policy = res.get('Content-Security-Policy');
    res.set('Content-Security-Policy', policy.replace("form-action 'self'", "form-action 'self' " + redirect));
    res.page('Authorize catalog access',`<section class="section narrow"><h1>Authorize catalog access</h1>
      <p>${escape(row.label)} can read and edit LaundroCat catalog records for 30 days.</p>
      <form method="post" action="/catalog/mcp-consent/${req.params.request}">${csrf(req.user)}
        <button name="decision" value="allow">Allow catalog access</button> <button class="outline" name="decision" value="deny">Deny</button></form></section>`);
  });
  app.post('/catalog/mcp-consent/:request',protectedWrite,admin,async(req,res)=>{
    if (!opaque(req.params.request) || !['allow','deny'].includes(req.body.decision)) return res.sendStatus(400);
    const requestHash=digest(req.params.request);
    const uri=await transaction(async db=>{
      const [row]=await query(authorizationQuery+' FOR UPDATE',[requestHash],db);
      if (!row) return null;
      if (row.code_hash) return req.body.decision==='allow'?approvedCallback(row,req):null;
      if (req.body.decision==='deny'){
        await query('DELETE FROM catalog_mcp_authorizations WHERE request_hash=?',[requestHash],db);
        return callbackFor(row,null);
      }
      const code=codeFor(req.params.request,req.user.id,row.secret_hash);
      await query('UPDATE catalog_mcp_authorizations SET user_id=?,code_hash=?,expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 MINUTE) WHERE request_hash=?',
        [req.user.id,digest(code),requestHash],db);
      return callbackFor(row,code);
    });
    if (!uri) return unavailable(res);
    res.set('Referrer-Policy','no-referrer').redirect(303,uri);
  });

  app.post('/oauth/token',async(req,res)=>{
    res.set({ 'Cache-Control':'no-store',Pragma:'no-cache' });
    const fail=(status,error)=>res.status(status).json({error});
    const {code,grant_type,redirect_uri,code_verifier,resource:target}=req.body||{};
    const basic=req.headers.authorization?.match(/^Basic ([A-Za-z0-9+/=]+)$/i);
    const credentials=basic?Buffer.from(basic[1],'base64').toString('ascii').split(':'):[req.body?.client_id,req.body?.client_secret];
    const [clientId,secret]=credentials;
    if (!opaque(clientId) || !opaque(secret)) return fail(401,'invalid_client');
    if (grant_type!=='authorization_code' || !opaque(code) || !pkce(code_verifier) || (target!==undefined && target!==resource)) return fail(400,'invalid_grant');
    const token=random();
    const result=await transaction(async db=>{
      const [client]=await query('SELECT * FROM catalog_mcp_clients WHERE client_id=? FOR UPDATE',[clientId],db);
      if (!client || !safeEqual(client.secret_hash,digest(secret))) return 'invalid_client';
      const [authorization]=await query(`SELECT a.user_id,a.challenge FROM catalog_mcp_authorizations a JOIN users u ON u.id=a.user_id
        WHERE a.code_hash=? AND a.client_id=? AND a.expires_at>UTC_TIMESTAMP() AND u.is_admin=1 FOR UPDATE`,[digest(code),clientId],db);
      const challenge=createHash('sha256').update(code_verifier).digest('base64url');
      if (!authorization || redirect_uri!==client.redirect_uri || !safeEqual(authorization.challenge,challenge)) return 'invalid_grant';
      await query('DELETE FROM catalog_mcp_authorizations WHERE code_hash=?',[digest(code)],db);
      await query('INSERT INTO catalog_mcp_tokens(token_hash,label,user_id,expires_at,client_id) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 DAY),?)',
        [digest(token),client.label,authorization.user_id,clientId],db);
      return null;
    });
    if (result) return fail(result==='invalid_client'?401:400,result);
    res.json({access_token:token,token_type:'Bearer',expires_in:2592000,scope});
  });
}
