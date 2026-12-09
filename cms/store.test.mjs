import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addCenter,addressKey,checkPassword,hashPassword,openStore } from './store.mjs';

test('address identity preserves suites and normalizes postal abbreviations',()=>{
  const address={street:'40 North Main Street Ste 2',city:'Dallas',region:'US-TX',postal:'75201-1234'};
  assert.equal(addressKey(address),addressKey({...address,street:'40 N. Main St. #2',postal:'75201'}));
  assert.notEqual(addressKey(address),addressKey({...address,street:'40 N Main St Unit 3'}));
  assert.equal(addressKey({...address,street:'PO Box 2'}),null);
});
test('source reruns and multiple services preserve one address within each project',()=>{
  const root=mkdtempSync(join(tmpdir(),'cms-test-'));
  const db=openStore(join(root,'test.sqlite'));
  try {
    db.exec("INSERT INTO projects VALUES('laundrocat','LaundroCat','gabe@4dfw.biz'),('other','Other','other@example.com')");
    const row={name:'Example Laundry',street:'40 Main St',city:'Dallas',region:'TX',postal:'75201',country:'US',
      source:'test',source_id:'a',source_url:'https://example.com',observed:'2026-12-09',services:['self service']};
    const first=addCenter(db,'laundrocat',row);
    assert.equal(addCenter(db,'laundrocat',{...row,source_id:'b',street:'40 Main Street',services:['dry cleaning']}),first);
    assert.equal(addCenter(db,'laundrocat',row),first);
    const other=addCenter(db,'other',row);
    assert.notEqual(other,first);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM services WHERE project=? AND center=?').get('laundrocat',first).n,2);
    assert.throws(()=>db.prepare('INSERT INTO services VALUES(?,?,?)').run('other',first,'private'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sources WHERE project=?').get('laundrocat').n,2);
  } finally { db.close(); rmSync(root,{recursive:true,force:true}); }
});
test('a generated password hash verifies only the supplied password',()=>{
  const encoded=hashPassword('example password');
  assert.ok(checkPassword('example password',encoded));
  assert.ok(!checkPassword('wrong password',encoded));
});
