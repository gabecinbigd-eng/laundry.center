import { createInterface } from 'node:readline';
import { addCenter,openStore } from './store.mjs';

const project=process.argv[2];
const db=openStore();
if (!db.prepare('SELECT slug FROM projects WHERE slug=?').get(project)) throw Error('Unknown project');
const ids=new Set();
let accepted=0, missing=0;
for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  if (!line.trim()) continue;
  const row=JSON.parse(line);
  const id=addCenter(db,project,row);
  if (!id) { missing++; continue; }
  ids.add(id);
  accepted++;
}
console.log(JSON.stringify({accepted,addresses:ids.size,skipped_incomplete_addresses:missing}));
