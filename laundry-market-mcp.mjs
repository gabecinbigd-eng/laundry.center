import { digest, withinLimit } from './auth.mjs';
import { query } from './db.mjs';
import { marketListings, marketListing, submitMarketRequest, marketInput, segments } from './laundry-market.mjs';
import { fulfillmentModes } from './location-services.mjs';

const string=maxLength=>({type:'string',maxLength});
export const marketplaceTools=[
  {market:true,write:false,definition:{name:'find_laundry_services',description:'Find published local laundry service providers by city, ZIP, coverage, or service.',
    inputSchema:{type:'object',properties:{query:string(100)},additionalProperties:false}},
    handler:async(args,_access,origin)=>(await marketListings(args.query)).map(p=>({
      name:p.name,city:p.city,region:p.region,services:p.service_types,coverage:p.coverage,availablePounds:p.available_lb,
      turnaroundHours:p.turnaround_hours,url:origin+'/laundry-services/'+p.slug
    }))},
  {market:true,write:false,definition:{name:'get_laundry_listing',description:'Get the public service options, prices and template IDs for a listed laundry.',
    inputSchema:{type:'object',properties:{slug:string(120)},required:['slug'],additionalProperties:false}},
    handler:async(args)=>{
      const p=await marketListing(args.slug);
      return p?{slug:p.slug,name:p.name,services:p.templates,turnaroundHours:p.turnaround_hours,coverage:p.coverage}:null;
    }},
  {market:true,write:true,definition:{name:'request_laundry_quote',
    description:'Submit an authorized workspace quote inquiry to a published laundry location. Does not book a service, sign a contract, or collect payment.',
    inputSchema:{type:'object',additionalProperties:false,properties:{
      slug:string(120),template:{type:'integer',minimum:1,maximum:2147483647},customer:string(150),phone:string(40),
      segment:{type:'string',enum:Object.keys(segments)},units:string(15),fulfillment:{type:'string',enum:Object.keys(fulfillmentModes)},
      address:string(300),pickup_date:string(10),delivery_date:string(10),notes:string(1000),ordinary_laundry:{type:'boolean',const:true},delivery_consent:{type:'boolean'},
      request_key:{type:'string',minLength:16,maxLength:100}
    },required:['slug','template','segment','units','fulfillment','request_key','ordinary_laundry']}},
    handler:async(args,access,origin)=>{
      if (!access?.marketActor) throw marketInput('Use an authorized workspace marketplace credential.');
      const actor=access.marketActor;
      if (!await withinLimit('market-mcp:'+actor.user,12,900)) throw marketInput('Marketplace request limit reached.');
      const code=await submitMarketRequest(args.slug,{...args,customer:args.customer||actor.name,email:actor.email,business:actor.business,
        template:String(args.template),ordinary_laundry:args.ordinary_laundry?'yes':'',delivery_consent:args.delivery_consent?'yes':'',
        submission:digest(args.request_key)},actor);
      return {status:'requested',trackingUrl:origin+'/laundry-request/'+code};
    }}
];
export async function marketMcpActor(token) {
  const [row]=await query(`SELECT u.id AS user,u.email,COALESCE(NULLIF(u.display_name,''),u.email) AS name,o.id AS org,o.name AS business
    FROM laundry_market_mcp_keys k JOIN users u ON u.id=k.user_id JOIN organizations o ON o.id=k.org_id
    JOIN memberships m ON m.user_id=k.user_id AND m.org_id=k.org_id
    WHERE k.token_hash=? AND k.expires_at>UTC_TIMESTAMP() AND m.role='owner' AND m.location_scope='all'
      AND u.account_status='active' AND u.email_verified_at IS NOT NULL
      AND (o.plan_status='legacy' OR o.plan_status='active' AND o.setup_paid=1)`,[digest(token)]);
  return row?{...row,source:'mcp'}:null;
}
