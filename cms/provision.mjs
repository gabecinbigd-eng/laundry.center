import { mkdirSync,writeFileSync } from 'node:fs';
import { dirname,isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { hashPassword,openStore } from './store.mjs';

const [email,project,name,credentialFile,sender=email] = process.argv.slice(2);
if (!email || !/^[a-z0-9_-]+$/.test(project||'') || !name || !isAbsolute(credentialFile||'')) {
  throw new Error('Usage: provision.mjs email project-slug project-name absolute-private-credential-file [sender]');
}
const db = openStore();
const existing=db.prepare('SELECT email FROM accounts WHERE email=?').get(email);
if (!existing) {
  const password=randomBytes(24).toString('base64url');
  mkdirSync(dirname(credentialFile),{recursive:true,mode:0o700});
  writeFileSync(credentialFile,password+'\n',{flag:'wx',mode:0o600});
  db.prepare('INSERT INTO accounts VALUES(?,?)').run(email,hashPassword(password));
}
db.prepare('INSERT OR IGNORE INTO projects VALUES(?,?,?)').run(project,name,sender);
db.prepare('INSERT OR IGNORE INTO memberships VALUES(?,?)').run(project,email);
console.log(existing?'Existing account retained.':'Account created. Credential saved to the requested private file.');
