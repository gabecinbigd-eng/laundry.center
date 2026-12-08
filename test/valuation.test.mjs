import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, expenseFields, estimateValuation, amortization, readValuation } from '../valuation.mjs';

const scenario={...defaults,...Object.fromEntries(Object.keys(expenseFields).map(k=>[k,0])),
  recordedRevenue:10000,otherRevenue:0,variableRate:10,rent:5000,propertyNoi:0,
  includeProperty:false,offer:200000,workingCapital:20000,fees:5000,monthlyReserve:0,monthlyTax:0,cashTarget:0,
  quotedRate:0,equipmentLoanBudget:20000,equipmentRate:0,startMonth:'2026-12-01',
  washers:0,washerTurns:0,washerPrice:0,dryers:0,dryerTurns:0,dryerPrice:0,
  equipment:[{name:'Washers',quantity:10,resale:5000,condition:80,repair:500}],
  expansions:[{name:'Delivery',start:'2027-01-16',revenue:3100,cost:620,startup:8000}]};
test('separate equipment financing reconciles sources and uses without double-counting equipment',()=>{
  const r=estimateValuation(scenario);
  assert.equal(r.equipmentValue,40000);
  assert.equal(r.includedEquipment,0);
  assert.equal(r.repairs,5000);
  assert.equal(r.sbaPrincipal+r.equipmentPrincipal+r.sbaEquity+r.equipmentEquity,r.project);
  assert.equal(r.cashAtClose,r.sbaEquity+r.equipmentEquity+scenario.fees);
  assert.equal(r.equipmentPayment,amortization(16000,0,5));
  assert.equal(estimateValuation({...scenario,equipmentMode:'excluded'}).repairs,0);
});
test('expansions forecast no early revenue, prorate launch month, charge startup once and roll cash forward',()=>{
  const {months}=estimateValuation(scenario);
  assert.equal(months[0].addRevenue,0);
  assert.equal(months[1].addRevenue,1600);
  assert.equal(months[1].addCost,320);
  assert.equal(months[1].startup,8000);
  assert.equal(months[2].addRevenue,3100);
  assert.equal(months[2].startup,0);
  assert.equal(months[2].opening,months[1].cash);
  assert.ok(months[1].needed>months[0].needed);
});
test('an expansion with revenue requires an identified service and a real start date',()=>{
  const {errors}=readValuation({serviceRevenue:'500',startMonth:'2026-12',sbaYears:'10',equipmentYears:'5'});
  assert.match(errors.join(' '),/service name and start date/);
});
