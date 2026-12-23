import {readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {createPublicKey,verify} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

// The independent issuer writes evidence outside the app. Browser fields cannot issue approvals.
export function evidenceReader(directory) {
  if(!directory || !isAbsolute(directory)) return ()=>false;
  return expected=>{
    try {
      const {ticket,version,role,action}=expected;
      if(!Number.isSafeInteger(ticket)||!Number.isSafeInteger(version)||
         !['dev','qa','ops','pdm','sec'].includes(role)||!/^[a-z]+$/.test(action)) return false;
      const key=createPublicKey(readFileSync(join(directory,role+'.pub')));
      const file=join(directory,'LC-'+ticket+'-v'+version+'-'+action+'.json');
      return validReceipt(key,expected,readFileSync(file,'utf8'));
    }catch{return false;}
  };
}

function validReceipt(key,expected,receipt) {
  const {payload,signature}=JSON.parse(receipt);
  if(key.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64'))) return false;
  const {expires,claim}=JSON.parse(payload);
  return Number.isSafeInteger(expires)&&Date.now()<expires&&expires<=Date.now()+300000 &&
    isDeepStrictEqual(claim,JSON.parse(JSON.stringify(expected)));
}
