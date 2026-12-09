import { createHmac } from 'node:crypto';

export const deliveryOperations=['quote','availability','schedule','cancel','track','proof'];
const fail=message=>Object.assign(new Error(message),{marketInput:true});
export function deliveryAdapter(name,operations) {
  const capabilities=Object.freeze(Object.fromEntries(deliveryOperations.map(key=>[key,typeof operations[key]==='function'])));
  return Object.freeze({name,capabilities,run(key,input){
    if (!Object.hasOwn(capabilities,key)||!capabilities[key]) throw fail('This delivery operation is unavailable.');
    return operations[key](input);
  }});
}
export const manualDelivery=deliveryAdapter('manual',{
  quote:({expense})=>({fee:expense,currency:'USD',source:'Operator estimate'}),
  availability:({start,end})=>({available:start<end,source:'Operator-confirmed window'}),
  schedule:({start,end})=>({start,end,status:'scheduled'}),
  cancel:({state})=>{if (state!=='scheduled') throw fail('A shipment already in custody cannot be canceled.');return {status:'canceled'};},
  track:row=>({status:row.state,reference:row.provider_reference}),
  proof:({proof})=>{if (!proof) throw fail('Record the handoff or proof reference.');return {reference:proof};}
});

const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const deliveryId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,80}$/.test(id)?id:null;
export function doordashSandboxAdapter({environment,developerId,keyId,secret,transport=fetch,now=Date.now}={}) {
  if (environment!=='sandbox'||!developerId||!keyId||!secret) return null;
  const request=async(method,path,body)=>{
    const time=Math.floor(now()/1000);
    const token=encode({alg:'HS256',typ:'JWT','dd-ver':'DD-JWT-V1'})+'.'+
      encode({aud:'doordash',iss:developerId,kid:keyId,iat:time,exp:time+120});
    const signed=token+'.'+createHmac('sha256',Buffer.from(secret,'base64url')).update(token).digest('base64url');
    const response=await transport('https://openapi.doordash.com/drive/v2/'+path,{
      redirect:'error',method,headers:{Authorization:'Bearer '+signed,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(10000),body:body?JSON.stringify(body):undefined
    });
    if (!response.ok) throw fail('Delivery provider returned HTTP '+response.status+'. Verify the stable delivery reference before retrying.');
    return response.json();
  };
  const normalized=row=>({
    id:deliveryId(row.external_delivery_id),status:typeof row.delivery_status==='string'?row.delivery_status:null,
    usdFee:Number.isInteger(row.fee)&&row.currency==='USD'?row.fee:null,pickup:row.pickup_time_estimated??null,
    dropoff:row.dropoff_time_estimated??null,
    proof:typeof row.dropoff_verification_image_url==='string'&&row.dropoff_verification_image_url.startsWith('https://')?
      row.dropoff_verification_image_url:null
  });
  const resource=(id,collection)=>{
    if (!deliveryId(id)) throw fail('Invalid delivery identifier.');
    return collection+'/'+id;
  };
  const quote=async({id,pickupAddress,dropoffAddress,pickupPhone,dropoffPhone,pickupTime})=>{
    if (!deliveryId(id)||!pickupAddress||!dropoffAddress||!pickupPhone||!dropoffPhone) throw fail('Sandbox quote requires two complete stops.');
    return normalized(await request('POST','quotes',{external_delivery_id:id,pickup_address:pickupAddress,
      dropoff_address:dropoffAddress,pickup_phone_number:pickupPhone,dropoff_phone_number:dropoffPhone,pickup_time:pickupTime}));
  };
  const track=async({id})=>normalized(await request('GET',resource(id,'deliveries')));
  return deliveryAdapter('doordash_sandbox',{
    quote, availability:async input=>{const result=await quote(input);return {...result,available:result.status==='quote'};},
    schedule:async({id})=>normalized(await request('POST',resource(id,'quotes')+'/accept',{})),
    cancel:async({id})=>normalized(await request('PUT',resource(id,'deliveries')+'/cancel')),
    track,proof:async input=>({reference:(await track(input)).proof})
  });
}
