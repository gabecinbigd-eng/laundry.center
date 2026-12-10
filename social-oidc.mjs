import { createHash,createPrivateKey,createPublicKey,sign,verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname,join } from 'node:path';

export const socialProviders={
  google:{name:'Google',authorization:'https://accounts.google.com/o/oauth2/v2/auth',token:'https://oauth2.googleapis.com/token',
    keys:'https://www.googleapis.com/oauth2/v3/certs',issuers:['https://accounts.google.com','accounts.google.com'],scope:'openid email',pkce:true},
  linkedin:{name:'LinkedIn',authorization:'https://www.linkedin.com/oauth/v2/authorization',token:'https://www.linkedin.com/oauth/v2/accessToken',
    keys:'https://www.linkedin.com/oauth/openid/jwks',issuers:['https://www.linkedin.com','https://www.linkedin.com/oauth'],scope:'openid profile email'},
  apple:{name:'Apple',authorization:'https://appleid.apple.com/auth/authorize',token:'https://appleid.apple.com/auth/token',
    keys:'https://appleid.apple.com/auth/keys',issuers:['https://appleid.apple.com'],scope:'email',formPost:true}
};
function readClientCredentials(path,provider) {
  if (!path) return {};
  try {
    const document=JSON.parse(readFileSync(path,'utf8'));
    const web=provider==='google'?document.web:document;
    const appleKey=provider==='apple'&&/^[A-Z0-9]{10}$/.test(document.team_id||'')&&
      /^[A-Z0-9]{10}$/.test(document.key_id||'')
      ?{path:join(dirname(path),'AuthKey_'+document.key_id+'.p8'),team:document.team_id,id:document.key_id}:null;
    return {client:web?.client_id,secret:web?.client_secret,appleKey};
  } catch (error) {
    if (error.code!=='ENOENT') console.error(provider+' OAuth credential file could not be loaded.');
    return {};
  }
}
const hostedCredentials=new Map();
function serverCredentials(provider,prefix) {
  if (!hostedCredentials.has(provider)) {
    const path=process.env[prefix+'_CONFIG_FILE']||(process.env.NODE_ENV==='production'
      ?join(homedir(),'private','laundrocat-auth',provider+'-client.json'):null);
    hostedCredentials.set(provider,readClientCredentials(path,provider));
  }
  return hostedCredentials.get(provider);
}

export function socialConfig(provider,env=process.env) {
  if (!Object.hasOwn(socialProviders,provider)) return null;
  const prefix='AUTH_'+provider.toUpperCase();
  const hosted=env===process.env?serverCredentials(provider,prefix):{};
  const hasExplicit=env[prefix+'_CLIENT_ID']||env[prefix+'_CLIENT_SECRET']||(provider==='apple'&&env.AUTH_APPLE_KEY_FILE);
  const client=hasExplicit?env[prefix+'_CLIENT_ID']:hosted.client;
  const secret=hasExplicit?env[prefix+'_CLIENT_SECRET']:hosted.secret;
  if (!client||client.length>255||! /^[\x21-\x7e]+$/.test(client)) return null;
  const appleKey=provider==='apple'&&env.AUTH_APPLE_KEY_FILE&&env.AUTH_APPLE_TEAM_ID&&env.AUTH_APPLE_KEY_ID
    ?{path:env.AUTH_APPLE_KEY_FILE,team:env.AUTH_APPLE_TEAM_ID,id:env.AUTH_APPLE_KEY_ID}:hasExplicit?null:hosted.appleKey;
  return secret||appleKey?{...socialProviders[provider],provider,client,secret,appleKey}:null;
}
const encoded=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function clientSecret(settings) {
  if (!settings.appleKey) return settings.secret;
  const now=Math.floor(Date.now()/1000),{path,team,id}=settings.appleKey;
  const header=encoded({alg:'ES256',kid:id});
  const claims=encoded({iss:team,sub:settings.client,aud:'https://appleid.apple.com',iat:now,exp:now+600});
  const request=header+'.'+claims;
  const signature=sign('sha256',Buffer.from(request),{key:createPrivateKey(readFileSync(path)),dsaEncoding:'ieee-p1363'});
  return request+'.'+signature.toString('base64url');
}
export function authorizationUrl(settings,state,nonce,verifier,callback) {
  const target=new URL(settings.authorization);
  target.search=new URLSearchParams({response_type:'code',client_id:settings.client,redirect_uri:callback,scope:settings.scope,state,nonce,
    ...(settings.formPost?{response_mode:'form_post'}:{}),
    ...(settings.pkce?{code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}:{})});
  return target.href;
}
export function verifiedIdentity(token,keys,settings,nonce,now=Math.floor(Date.now()/1000)) {
  if (typeof token!=='string'||token.length>20000||!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error('Invalid identity token.');
  const [header,payload,signature]=token.split('.');
  const h=JSON.parse(Buffer.from(header,'base64url'));
  const jwk=Array.isArray(keys)&&keys.find(key=>key.kid===h.kid&&key.kty==='RSA'&&(!key.use||key.use==='sig')&&(!key.alg||key.alg==='RS256'));
  if (h.alg!=='RS256'||typeof h.kid!=='string'||h.crit||!jwk||
      !verify('RSA-SHA256',Buffer.from(header+'.'+payload),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(signature,'base64url')))
    throw Error('Unverified identity signature.');
  const claims=JSON.parse(Buffer.from(payload,'base64url'));
  const audience=Array.isArray(claims.aud)?claims.aud:[claims.aud];
  const nonceMismatch=claims.nonce!==nonce&&(settings.provider!=='linkedin'||claims.nonce!==undefined);
  if (!settings.issuers.includes(claims.iss)||!audience.includes(settings.client)||
      ((audience.length>1||claims.azp!==undefined)&&claims.azp!==settings.client)||
      !Number.isSafeInteger(claims.exp)||claims.exp<=now||!Number.isSafeInteger(claims.iat)||claims.iat>now+60||claims.iat<now-900||
      (claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>now+60))||nonceMismatch||
      typeof claims.sub!=='string'||!claims.sub||Buffer.byteLength(claims.sub)>255)
    throw Error('Invalid identity claims.');
  const email=(claims.email_verified===true||claims.email_verified==='true')&&typeof claims.email==='string'&&
    claims.email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)?claims.email:null;
  return {subject:claims.sub,email};
}

const cache=new Map();
export async function exchangeIdentity(settings,state,code,request=fetch) {
  const body=new URLSearchParams({grant_type:'authorization_code',code,client_id:settings.client,
    client_secret:clientSecret(settings),redirect_uri:state.callback_url,...(settings.pkce?{code_verifier:state.verifier}:{})});
  const response=await request(settings.token,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw Error('Identity provider rejected the code.');
  const {id_token:token}=await response.json();
  async function signingKeys() {
    const response=await request(settings.keys,{redirect:'error',signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error('Identity signing keys unavailable.');
    const {keys}=await response.json();
    if (!Array.isArray(keys)) throw Error('Invalid identity signing keys.');
    cache.set(settings.provider,{keys,until:Date.now()+300000});
    return keys;
  }
  const cached=cache.get(settings.provider);
  if (cached?.until>Date.now()) {
    try { return verifiedIdentity(token,cached.keys,settings,state.nonce); }
    catch { /* Refresh after a possible provider key rotation. */ }
  }
  return verifiedIdentity(token,await signingKeys(),settings,state.nonce);
}
