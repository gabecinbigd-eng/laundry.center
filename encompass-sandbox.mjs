import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const endpoint='https://test.encompass.com/restfulservice/';
const programs={
  modelPartList:'JSON.MODEL.INFORMATION',partsInformation:'JSON.ITEM.INFORMATION',
  createOrder:'JSON.ORDER.CREATE',orderStatus:'JSON.ORDER.STATUS',
  AvailableReturns:'JSONAvailableReturns',returnRequest:'JSON.RETURN.REQUEST',
};

export async function loadSupplierSecret(reference,env=process.env){
  if(!/^[A-Za-z0-9_-]{1,120}$/.test(reference||'')) throw new Error('A valid supplier secret reference is required.');
  let raw=env['SUPPLIER_SECRET_'+reference];
  if(!raw&&env.SUPPLIER_SECRET_DIR) raw=await readFile(resolve(env.SUPPLIER_SECRET_DIR,reference+'.json'),'utf8');
  if(!raw) throw new Error('Supplier sandbox credentials have not been provisioned.');
  try { return JSON.parse(raw); } catch { throw new Error('Supplier secret must be a JSON object.'); }
}

export function encompassSandbox(credentials,{fetcher=fetch}={}){
  if(!credentials||typeof credentials.jsonUser!=='string'||!credentials.jsonUser||
    typeof credentials.jsonPassword!=='string'||!credentials.jsonPassword) throw new Error('Encompass REST sandbox credentials are required.');
  const settings=Object.fromEntries(['jsonUser','jsonPassword','customerNumber','customerPassword']
    .filter(key=>typeof credentials[key]==='string'&&credentials[key]).map(key=>[key,credentials[key]]));
  const call=async(operation,data)=>{
    const response=await fetcher(endpoint+operation,{method:'POST',redirect:'error',
      headers:{Accept:'application/json','Content-Type':'application/json'},
      signal:AbortSignal.timeout(15000),body:JSON.stringify({settings:{...settings,...(programs[operation]?{programName:programs[operation]}:{})},data})});
    if(!response.ok) throw new Error('Encompass sandbox HTTP request failed.');
    const payload=await response.json();
    const code=String(payload?.status?.errorCode??'');
    if(code!=='100') throw new Error('Encompass sandbox response was not successful'+(/^-?\d{1,5}$/.test(code)?' ('+code+')':'')+'.');
    return payload.data??{};
  };
  return {
    environment:'sandbox',
    searchCatalog:searchTerm=>call('search',{searchTerm}),
    modelFitment:(modelID,modelVariation)=>call('modelPartList',{modelID,modelVariation}),
    availability:(basePN,destinationZipCode,serviceLevel)=>call('partsInformation',{basePN,destinationZipCode,serviceLevel,destinationCountry:'US'}),
    freight:async()=>null,
    submitSandbox:(referenceNumber1,sandboxFixture)=>call('createOrder',{...sandboxFixture,referenceNumber1}),
    tracking:referenceNumber=>call('orderStatus',{referenceNumber}),
    eligibleReturns:basePN=>call('AvailableReturns',{basePN}),
    requestSandboxReturn:(invoiceNumber,parts,returnReferenceNumber)=>call('returnRequest',{invoiceNumber,parts,returnReferenceNumber}),
  };
}
