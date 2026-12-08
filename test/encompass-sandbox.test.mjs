import assert from 'node:assert/strict';
import test from 'node:test';
import { encompassSandbox } from '../encompass-sandbox.mjs';

test('Encompass REST client stays on the documented test host and leaves freight unknown',async()=>{
  const calls=[];
  const adapter=encompassSandbox({jsonUser:'fixture',jsonPassword:'fixture',untrusted:'ignore'},{fetcher:async(url,options)=>{
    calls.push({url,options,body:JSON.parse(options.body)});
    return {ok:true,json:async()=>({status:{errorCode:'100'},data:{ok:true}})};
  }});
  await adapter.searchCatalog('70372702P');
  await adapter.modelFitment('EXACT','0001');
  await adapter.availability('123','75860','3');
  await adapter.submitSandbox('stable-fixture',{referenceNumber1:'ignored'});
  await adapter.tracking('stable-fixture');
  await adapter.eligibleReturns('123');
  await adapter.requestSandboxReturn('INV',[],'RET');
  assert.ok(calls.every(call=>call.url.startsWith('https://test.encompass.com/restfulservice/')&&call.options.redirect==='error'));
  assert.equal(calls[1].body.settings.programName,'JSON.MODEL.INFORMATION');
  assert.equal(calls[2].body.data.destinationZipCode,'75860');
  assert.equal(calls[3].body.data.referenceNumber1,'stable-fixture');
  assert.equal(calls[0].body.settings.untrusted,undefined);
  assert.equal(await adapter.freight(),null);
});
