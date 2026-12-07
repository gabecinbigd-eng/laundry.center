import { execFileSync } from 'node:child_process';

const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
for (const path of paths) {
  if (/(^|\/)(node_modules|\.ssh|\.data)(\/|$)/.test(path) ||
      /(^|\/)\.env(?!\.example$)/.test(path) || /\.(pem|key|log|db|sqlite)$/i.test(path)) {
    throw new Error('Private or generated file staged: ' + path);
  }
}
