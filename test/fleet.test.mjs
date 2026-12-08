import assert from 'node:assert/strict';
import test from 'node:test';
import { dateOnly, readPurchase, scheduleTask, maintenanceAlert } from '../fleet.mjs';

test('purchase amounts preserve zero and reject invalid money and calendar dates',()=>{
  const {record,errors}=readPurchase({price_paid:'1299.95',tax_paid:'0',purchase_currency:'usd',purchased_on:'2024-02-29'});
  assert.deepEqual(errors,[]);
  assert.deepEqual(record,{price_paid:'1299.95',tax_paid:'0',purchase_currency:'USD',purchased_on:'2024-02-29'});
  assert.equal(readPurchase({price_paid:'-1',tax_paid:'1.001'}).errors.length,1);
  assert.equal(dateOnly('2025-02-29'),null);
});

test('maintenance uses the last completion, caps month ends, and leaves conditional cadences unscheduled',()=>{
  const task={cadence:'Monthly',maintenance_start:'2025-02-04',purchased_on:'2025-01-30',completed_on:'2026-01-31'};
  assert.equal(scheduleTask(task).due,'2026-02-28');
  assert.equal(scheduleTask({...task,next_due:'2026-04-01'}).due,'2026-04-01');
  assert.equal(scheduleTask({...task,cadence:'Weekly, if equipped'}).due,null);
  assert.equal(scheduleTask({...task,cadence:'Annually or every 2,000 cycles'}).due,'2027-01-31');
  assert.deepEqual(maintenanceAlert([{due:'2026-02-28'},{due:'2026-03-01'},{due:'2026-04-01'},{due:null}],'2026-02-28'),
    {due:1,upcoming:1});
});
