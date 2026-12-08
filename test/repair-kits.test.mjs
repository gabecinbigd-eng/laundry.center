import assert from 'node:assert/strict';
import test from 'node:test';
import { assessFitment, impact, componentCosts } from '../repair-kits.mjs';

test('market estimates require all components to match and apply warranty percentages separately',()=>{
  const components=[{part_id:1},{part_id:2}];
  const target={basis:'sales',coverage_low:'50.00',coverage_high:'80.00',warranty_low:'25.00',warranty_high:'75.00'};
  const sales={units_sold:100000};
  assert.equal(impact(target,sales,assessFitment(components,[{part_id:1}])),null);
  const fit=assessFitment(components,[{part_id:1},{part_id:2,serial_from:'1000'}]);
  assert.equal(fit.restricted.length,1);
  assert.deepEqual(impact(target,sales,fit),{low:50000,high:80000,outOfWarranty:{low:12500,high:60000}});
  assert.equal(impact({...target,warranty_low:null},sales,fit).outOfWarranty,null);
  assert.equal(impact(target,null,fit),null);
});
test('kit costs honor active vendors, latest quotes, quantities, and batch minimums',()=>{
  const components=[{part_id:1,quantity:2},{part_id:2,quantity:1}];
  const quotes=[
    {part_id:1,vendor_id:1,active:1,unit_cost:'12.30',min_order:10},
    {part_id:1,vendor_id:1,active:1,unit_cost:'1.00',min_order:1},
    {part_id:1,vendor_id:2,active:1,unit_cost:'16.35'},
    {part_id:2,vendor_id:2,active:0,unit_cost:'1.00'},
  ];
  assert.equal(componentCosts(components,quotes).known,32.70);
  assert.equal(componentCosts(components,quotes,5).known,24.60);
  assert.equal(componentCosts(components,quotes,5).missing,1);
});
