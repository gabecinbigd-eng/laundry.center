import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const qboSandboxHost='https://sandbox-quickbooks.api.intuit.com';
const authorizationHost='https://appcenter.intuit.com/connect/oauth2';
const tokenHost='https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const revokeHost='https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
export const qboId=value=>typeof value==='string'&&/^\d{1,40}$/.test(value)?value:null;
export const accountingError=(message,permanent=true)=>Object.assign(new Error(message),{accounting:true,permanent});
const objectNames=new Set(['CompanyInfo','Account','Customer','Item','Invoice','SalesReceipt','Payment','CreditMemo','RefundReceipt','Deposit','JournalEntry','TaxCode']);
const lower=Object.fromEntries([...objectNames].map(name=>[name,name.toLowerCase()]));

export function qboSandboxConfig(origin) {
  const key=process.env.QBO_SANDBOX_TOKEN_KEY;
  const client=process.env.QBO_SANDBOX_CLIENT_ID,secret=process.env.QBO_SANDBOX_CLIENT_SECRET;
  return origin?.startsWith('https://')&&client&&secret&&/^[a-f0-9]{64}$/i.test(key??'')?
    {client,secret,key:Buffer.from(key,'hex'),redirect:origin+'/workspace/accounting/qbo/callback'}:null;
}
export function authorizeQbo(config,state) {
  if (!config||!/^[a-f0-9]{64}$/.test(state)) throw accountingError('QuickBooks sandbox credentials are unavailable.');
  const url=new URL(authorizationHost);
  url.search=new URLSearchParams({client_id:config.client,response_type:'code',
    scope:'com.intuit.quickbooks.accounting',redirect_uri:config.redirect,state}).toString();
  return url.href;
}
const aad=(org,realm)=>Buffer.from('laundrocat:qbo:sandbox:'+org+':'+realm);
export function sealQbo(tokens,org,realm,key) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(aad(org,realm));
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(tokens),'utf8'),cipher.final()]);
  return {encrypted,iv,tag:cipher.getAuthTag()};
}
export function openQbo(row,key) {
  const cipher=createDecipheriv('aes-256-gcm',key,row.token_iv);
  cipher.setAAD(aad(row.org_id,row.realm_id));
  cipher.setAuthTag(row.token_tag);
  return JSON.parse(Buffer.concat([cipher.update(row.token_cipher),cipher.final()]).toString('utf8'));
}
export function qboClient(config,transport=fetch) {
  if (!config) return null;
  const request=async(url,{method='GET',token,form,data,basic=false}={})=>{
    const result=await transport(url,{
      method,redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{Accept:'application/json',
        ...(token?{Authorization:'Bearer '+token}:{}),
        ...(basic?{Authorization:'Basic '+Buffer.from(config.client+':'+config.secret).toString('base64')}:{}),
        ...(form?{'Content-Type':'application/x-www-form-urlencoded'}:{}),
        ...(data?{'Content-Type':'application/json'}:{})},
      body:form?new URLSearchParams(form):data?JSON.stringify(data):undefined
    });
    const payload=await result.json().catch(()=>null);
    if (!result.ok||payload?.Fault) {
      const code=payload?.Fault?.Error?.[0]?.code;
      const safeCode=/^\d{1,10}$/.test(String(code))?String(code):null;
      const error=accountingError(`QuickBooks HTTP ${result.status}${safeCode?' · fault '+safeCode:''}.`,
        result.status>=400&&result.status<500&&![401,408,429].includes(result.status));
      error.http=result.status;
      if (payload?.error==='invalid_grant') error.reauthorize=true;
      throw error;
    }
    return payload;
  };
  const validateTokens=obj=>{
    if (!obj||typeof obj.access_token!=='string'||typeof obj.refresh_token!=='string'||!obj.access_token||!obj.refresh_token||
      obj.access_token.length>7000||obj.refresh_token.length>7000||!Number.isInteger(obj.expires_in)||obj.expires_in<60||obj.expires_in>86400) {
      throw accountingError('QuickBooks returned invalid token data.');
    }
    return {access:obj.access_token,refresh:obj.refresh_token,expires:obj.expires_in};
  };
  const base=(realm,path)=>{
    if (!qboId(realm)) throw accountingError('Unknown QuickBooks company.');
    return new URL(qboSandboxHost+'/v3/company/'+realm+'/'+path);
  };
  return {
    exchange:async(code)=>validateTokens(await request(tokenHost,{method:'POST',basic:true,
      form:{grant_type:'authorization_code',code,redirect_uri:config.redirect}})),
    refresh:async(refresh)=>validateTokens(await request(tokenHost,{method:'POST',basic:true,
      form:{grant_type:'refresh_token',refresh_token:refresh}})),
    revoke:token=>request(revokeHost,{method:'POST',basic:true,data:{token}}),
    async get(realm,token,type,id) {
      if (!objectNames.has(type)||!qboId(id)) throw accountingError('Invalid QuickBooks reference.');
      const result=await request(base(realm,lower[type]+'/'+id),{token});
      if (!result?.[type]||type!=='CompanyInfo'&&String(result[type].Id)!==id) throw accountingError('QuickBooks did not return the requested record.');
      return result[type];
    },
    async find(realm,token,type,predicate,start=1) {
      if (!objectNames.has(type)||!Number.isInteger(start)||start<1) throw accountingError('Unsupported QuickBooks entity.');
      const url=base(realm,'query');
      url.searchParams.set('query',`SELECT * FROM ${type}${predicate?' WHERE '+predicate:''} STARTPOSITION ${start} MAXRESULTS 100`);
      const result=await request(url,{token});
      const rows=result?.QueryResponse?.[type];
      return Array.isArray(rows)?rows:[];
    },
    async create(realm,token,type,fields,key) {
      if (!objectNames.has(type)||!/^lc[a-z0-9]{20,48}$/.test(key)) throw accountingError('Invalid QuickBooks transaction key.');
      const url=base(realm,lower[type]);
      url.searchParams.set('requestid',key);
      const result=await request(url,{method:'POST',token,data:fields});
      const object=result?.[type];
      if (!qboId(String(object?.Id))) throw accountingError('QuickBooks did not return an accounting reference.',false);
      return object;
    }
  };
}
