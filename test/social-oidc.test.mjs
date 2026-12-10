import { generateKeyPairSync,sign } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorizationUrl,exchangeIdentity,socialConfig,verifiedIdentity } from '../social-oidc.mjs';

const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'fixture',use:'sig'};
const now=Math.floor(Date.now()/1000);
const env=Object.fromEntries(['GOOGLE','LINKEDIN','APPLE'].flatMap(provider=>
  [['AUTH_'+provider+'_CLIENT_ID','test-client'],['AUTH_'+provider+'_CLIENT_SECRET','test-secret']]));
const token=(values={},header={})=>{
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const content=encode({alg:'RS256',kid:'fixture',...header})+'.'+encode({
    iss:'https://accounts.google.com',sub:'provider-subject',aud:'test-client',iat:now,exp:now+300,nonce:'nonce',...values
  });
  return content+'.'+sign('RSA-SHA256',Buffer.from(content),privateKey).toString('base64url');
};

test('Google uses PKCE and Apple uses form_post, LinkedIn uses its OpenID scopes',()=>{
  assert.equal(socialConfig('missing',env),null);
  for (const provider of ['google','linkedin','apple']) {
    const settings=socialConfig(provider,env);
    const url=new URL(authorizationUrl(settings,'opaque','nonce','verifier','https://laundry.center/callback'));
    assert.equal(url.searchParams.get('state'),'opaque');
    assert.equal(url.searchParams.get('nonce'),'nonce');
    assert.equal(url.searchParams.get('response_type'),'code');
    assert.equal(url.searchParams.get('code_challenge_method'),provider==='google'?'S256':null);
    assert.equal(url.searchParams.get('response_mode'),provider==='apple'?'form_post':null);
  }
});

test('provider identities require valid signatures and client, issuer, nonce and lifetime binding',()=>{
  const google=socialConfig('google',env);
  assert.deepEqual(verifiedIdentity(token({email:'example@example.com',email_verified:true}),[jwk],google,'nonce',now),
    {subject:'provider-subject',email:'example@example.com'});
  assert.equal(verifiedIdentity(token({email:'example@example.com'}),[jwk],google,'nonce',now).email,null);
  for (const wrong of [{aud:'other'},{aud:['test-client','other']},{iss:'https://other.example'},{nonce:'other'},
    {exp:now},{iat:now+120},{nbf:now+120},{sub:''}]) {
    assert.throws(()=>verifiedIdentity(token(wrong),[jwk],google,'nonce',now),/Invalid identity claims/);
  }
  assert.throws(()=>verifiedIdentity(token({}, {alg:'none'}),[jwk],google,'nonce',now),/signature/);
  assert.throws(()=>verifiedIdentity(token().replace(/\.[^.]+$/,'.invalid'),[jwk],google,'nonce',now),/signature/);
  const linkedin=socialConfig('linkedin',env);
  assert.equal(verifiedIdentity(token({iss:'https://www.linkedin.com/oauth',nonce:undefined}),[jwk],linkedin,'nonce',now).subject,'provider-subject');
  assert.throws(()=>verifiedIdentity(token({iss:'https://www.linkedin.com/oauth',nonce:'wrong'}),[jwk],linkedin,'nonce',now),/claims/);
});

test('token exchange is pinned to provider endpoints and sends only the code bound to stored callback',async()=>{
  const settings=socialConfig('google',env);
  const calls=[];
  const result=await exchangeIdentity(settings,{callback_url:'https://laundry.center/account/social/google/callback',verifier:'pkce',nonce:'nonce'},'code',async(url,options)=>{
    calls.push([url,options]);
    return Response.json(url===settings.token?{id_token:token()}:{keys:[jwk]});
  });
  assert.equal(result.subject,'provider-subject');
  assert.deepEqual(calls.map(([url,options])=>[url,options.redirect]),[[settings.token,'error'],[settings.keys,'error']]);
  assert.equal(calls[0][1].body.get('redirect_uri'),'https://laundry.center/account/social/google/callback');
  assert.equal(calls[0][1].body.get('code_verifier'),'pkce');
});

test('Apple key configuration signs a short-lived ES256 client secret and uses the registered callback',async t=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {verify}=await import('node:crypto');
  const dir=mkdtempSync(join(tmpdir(),'laundry-apple-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const path=join(dir,'test.p8');
  writeFileSync(path,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  const settings=socialConfig('apple',{AUTH_APPLE_CLIENT_ID:'center.laundry.web',AUTH_APPLE_KEY_FILE:path,
    AUTH_APPLE_TEAM_ID:'ABCDE12345',AUTH_APPLE_KEY_ID:'ABCDE67890'});
  const callback='https://laundry.center/account/social/apple/callback';
  const result=await exchangeIdentity(settings,{callback_url:callback,nonce:'nonce'},'test-code',async(url,options)=>{
    if (url===settings.keys) return Response.json({keys:[jwk]});
    assert.equal(url,'https://appleid.apple.com/auth/token');
    assert.equal(options.body.get('redirect_uri'),callback);
    const [header,payload,signature]=options.body.get('client_secret').split('.');
    const claims=JSON.parse(Buffer.from(payload,'base64url'));
    assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{alg:'ES256',kid:'ABCDE67890'});
    assert.equal(claims.iss,'ABCDE12345');
    assert.equal(claims.sub,'center.laundry.web');
    assert.equal(claims.aud,'https://appleid.apple.com');
    assert.equal(claims.exp-claims.iat,600);
    assert.ok(verify('sha256',Buffer.from(header+'.'+payload),{key:pair.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
    return Response.json({id_token:token({iss:'https://appleid.apple.com',aud:'center.laundry.web'})});
  });
  assert.equal(result.subject,'provider-subject');
});
