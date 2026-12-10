import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalRedirect,laundryOrigin,legacyOrigin,publicOrigin } from '../public-origin.mjs';

test('Laundry Center is the production origin even with the legacy deployment setting',()=>{
  assert.equal(publicOrigin(legacyOrigin,true),laundryOrigin);
  assert.equal(publicOrigin('https://www.laundry.center',true),laundryOrigin);
  assert.equal(publicOrigin('https://example.com',true),'https://example.com');
  assert.equal(publicOrigin(null,false),'http://localhost:3000');
});

test('public aliases redirect toward Laundry Center and preserve queries and legacy callbacks',()=>{
  const redirect=(host,method,path)=>canonicalRedirect(host,method,path,laundryOrigin);
  assert.equal(redirect('laundry.center','GET','/catalog?q=washer'),null);
  assert.equal(redirect('www.laundry.center','GET','/catalog?q=washer'),laundryOrigin+'/catalog?q=washer');
  assert.equal(redirect('laundrocat.4dfw.biz','GET','/equipment/sample?item=1'),laundryOrigin+'/equipment/sample?item=1');
  assert.equal(redirect('laundrocat.4dfw.biz','POST','/billing/stripe/webhook'),null);
  assert.equal(redirect('laundrocat.4dfw.biz','GET','/workspace/accounting/qbo/callback'),null);
  assert.equal(new URL(redirect('www.laundry.center','GET','//other.example')).hostname,'laundry.center');
});
