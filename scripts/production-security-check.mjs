import {pathToFileURL} from 'node:url';

// Check the existing application contract on the public health response only.
export function checkBaseline(headers,health){
  const policy=(headers.get('content-security-policy')||'').split(';').map(rule=>rule.trim());
  return {
    healthy:health?.status==='ok' && health?.service==='laundrocat',
    contentPolicy:["default-src 'self'","object-src 'none'","base-uri 'none'","frame-ancestors 'none'","form-action 'self'"]
      .every(rule=>policy.includes(rule)),
    noSniff:headers.get('x-content-type-options')==='nosniff',
    referrerPolicy:headers.get('referrer-policy')==='strict-origin-when-cross-origin',
    frameworkHidden:!headers.has('x-powered-by')
  };
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const response=await fetch('https://laundry.center/healthz',{
    redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000)
  });
  if(response.status!==200) throw Error('Health check unavailable');
  const checks=checkBaseline(response.headers,await response.json());
  console.log(JSON.stringify({observedAt:new Date().toISOString(),checks}));
  if(!Object.values(checks).every(Boolean)) process.exitCode=1;
}
