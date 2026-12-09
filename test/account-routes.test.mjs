import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { pool } from '../db.mjs';
import { digest, passwordHash } from '../auth.mjs';
import { registerAccountRoutes } from '../account-routes.mjs';

test('verification requires the matching signed-in account and password reset revokes sessions without removing MFA', async () => {
  const verify = 'a'.repeat(64);
  const reset = 'b'.repeat(64);
  const tokens = new Map([
    [digest(verify),{token_hash:digest(verify),user_id:7,purpose:'verify',context:'/workspace'}],
    [digest(reset),{token_hash:digest(reset),user_id:7,purpose:'reset'}],
  ]);
  const user = {id:7,email_verified_at:null,password_hash:passwordHash('an old password'),totp_secret:'encrypted'};
  let sessions = 2;
  async function execute(sql,[first,second] = []) {
    if (sql.startsWith('SELECT * FROM account_tokens')) {
      const token = tokens.get(first);
      return [[...(token?.purpose===second?[token]:[])]];
    }
    if (sql.startsWith('SELECT * FROM users')) return [[user]];
    if (sql.startsWith('INSERT INTO rate_limits')) return [{}];
    if (sql.startsWith('SELECT hits')) return [[{hits:1}]];
    if (sql.includes('SET email_verified_at=')) user.email_verified_at = 'now';
    else if (sql.includes('SET password_hash=')) user.password_hash = first;
    else if (sql.startsWith('DELETE FROM sessions')) sessions = 0;
    else if (sql.includes('WHERE token_hash=?')) tokens.delete(first);
    else if (sql.startsWith('DELETE FROM account_tokens WHERE user_id=?')) {
      for (const [id,token] of tokens) {
        if (token.user_id===first && (sql.includes("purpose='verify'") ? token.purpose==='verify' : token.purpose!=='verify')) {
          tokens.delete(id);
        }
      }
    } else assert.fail('Unexpected account query');
    return [{}];
  }
  const save = {execute:pool.execute,getConnection:pool.getConnection};
  pool.execute = execute;
  pool.getConnection = async () => ({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}});
  const app = express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    req.user = req.get('Test-Account') ? {id:Number(req.get('Test-Account'))} : null;
    res.page = (_,html)=>res.send(html);
    next();
  });
  const origin = 'https://laundrocat.example';
  registerAccountRoutes(app,{origin,cookie:{},privatePage:(_req,_res,next)=>next(),
    protectedWrite:(_req,_res,next)=>next(),startSession:()=>assert.fail('Unexpected session creation')});
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const post = (path,account,fields={}) => fetch('http://127.0.0.1:'+server.address().port+path,{
    method:'POST',redirect:'manual',headers:{Origin:origin,...(account?{'Test-Account':account}:{})},
    body:new URLSearchParams(fields),
  });
  try {
    assert.equal((await post('/account/verify/'+verify)).status,403);
    assert.equal((await post('/account/verify/'+verify,8)).status,404);
    assert.equal(user.email_verified_at,null);
    assert.equal((await post('/account/verify/'+verify,7)).status,303);
    assert.equal((await post('/account/verify/'+verify,7)).status,404);
    assert.equal(user.email_verified_at,'now');
    assert.equal((await post('/account/reset/'+reset,null,{password:'a new secure password'})).status,303);
    assert.equal((await post('/account/reset/'+reset,null,{password:'another secure password'})).status,404);
    assert.equal(user.password_hash,passwordHash('a new secure password',user.password_hash.split(':')[0]));
    assert.equal(user.totp_secret,'encrypted');
    assert.equal(sessions,0);
  } finally {
    Object.assign(pool,save);
    await new Promise(resolve=>server.close(resolve));
  }
});
