import { model, search } from './catalog.mjs';
import { acquisitionMcp } from './provider-acquisition-admin.mjs';
import Ajv from 'ajv';
import { digest, safeEqual } from './auth.mjs';
import { query } from './db.mjs';
import { marketplaceTools, marketMcpActor } from './laundry-market-mcp.mjs';
import { workspaceMcpTools } from './workspace-mcp-tools.mjs';
import { scopedMcpAccess } from './workspace-mcp-access.mjs';
import { catalogInstructions, catalogTools } from './catalog-mcp.mjs';

const protocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const legacy = [
  { name: 'search_catalog', description: 'Search published commercial equipment by model, brand or part number.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 160 } }, required: ['query'], additionalProperties: false } },
  { name: 'get_model', description: 'Get a published model, verified parts fitment including serial restrictions, and source documentation.',
    inputSchema: { type: 'object', properties: { slug: { type: 'string', maxLength: 140 } }, required: ['slug'], additionalProperties: false } },
];

const ajv=new Ajv({allErrors:false});
const registered=new Map([
  ...legacy.map((definition,index)=>({definition,handler:index?args=>model(args.slug):args=>search(args.query),write:false})),
  ...catalogTools,
  ...acquisitionMcp,
  ...marketplaceTools.map(entry=>entry.definition.name==='find_laundry_services'?
    {...entry,visible:permission=>Boolean(permission.marketActor||permission.workspace)}:entry),
  ...workspaceMcpTools(),
].map(entry=>[entry.definition.name,{...entry,validate:ajv.compile(entry.definition.inputSchema)}]));

async function access(header){
  const readToken=process.env.MCP_TOKEN;
  if (readToken?.length>=32 && safeEqual(header,'Bearer '+readToken)) return 'read';
  const supplied=typeof header==='string'?header.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]:null;
  if (!supplied) return null;
  const [token]=await query(`SELECT t.user_id FROM catalog_mcp_tokens t JOIN users u ON u.id=t.user_id
    WHERE t.token_hash=? AND t.expires_at>UTC_TIMESTAMP() AND u.is_admin=1 AND u.account_status='active'`,[digest(supplied)]);
  if (token) return 'write';
  const marketActor=await marketMcpActor(supplied);
  return marketActor?{marketActor}:scopedMcpAccess(supplied);
}

export async function handleMcp(req,res,origin) {
  if (req.headers.origin && ![origin,'https://chatgpt.com'].includes(req.headers.origin)) return res.sendStatus(403);
  const permission=await access(req.headers.authorization);
  if (!permission) {
    return res.set('WWW-Authenticate', `Bearer realm="LaundroCat", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="catalog:edit"`).sendStatus(401);
  }
  res.set('Cache-Control','no-store');
  if (req.method!=='POST') return res.set('Allow','POST').sendStatus(405);
  const protocol=req.get('MCP-Protocol-Version');
  if (protocol && !protocolVersions.includes(protocol)) return res.sendStatus(400);
  const {id,method,params,jsonrpc}=req.body||{};
  const reply=result=>res.json({jsonrpc:'2.0',id,result});
  const fail=(code,message)=>res.json({jsonrpc:'2.0',id:id??null,error:{code,message}});
  if (jsonrpc!=='2.0' || typeof method!=='string') return fail(-32600,'Invalid request');
  if (id===undefined) return res.sendStatus(202);
  if (method==='initialize') return reply({
    protocolVersion:protocolVersions.includes(params?.protocolVersion)?params.protocolVersion:protocolVersions[0],
    capabilities:{tools:{}},serverInfo:{name:'laundrocat-catalog',version:'0.2.0'},instructions:permission.workspace||permission.customer?'Use only the tools listed for this credential. Bookings require authorization on the private quote page. Payments complete only at hosted checkout.':
      permission.marketActor?'Find local providers and submit quote inquiries for your workspace. Use the customer link to review a quote.':catalogInstructions,
  });
  if (method==='ping') return reply({});
  const visible=entry=>{
    if (entry.visible) return entry.visible(permission);
    if (permission.workspace||permission.customer) return false;
    return permission.marketActor?Boolean(entry.market):!entry.market&&(!entry.write||permission==='write');
  };
  if (method==='tools/list') return reply({tools:[...registered.values()].filter(visible).map(entry=>entry.definition)});
  if (method!=='tools/call') return fail(-32601,'Method not found');
  const entry=registered.get(params?.name);
  if (!entry) return fail(-32602,'Unknown catalog tool');
  if (!visible(entry)) return fail(-32602,entry.visible?'This tool is outside the credential’s authorized scope.':entry.market?'A marketplace credential is required':'An administrator editor credential is required');
  const args=params.arguments??{};
  if (!entry.validate(args)) return fail(-32602,'Invalid tool arguments: '+ajv.errorsText(entry.validate.errors));
  try {
    const data=await entry.handler(args,permission,origin);
    return reply({content:[{type:'text',text:JSON.stringify(data)}]});
  } catch(error) {
    if (!error.validation&&!error.marketInput&&!error.paymentInput&&!error.accounting) throw error;
    return reply({isError:true,content:[{type:'text',text:error.message}]});
  }
}
