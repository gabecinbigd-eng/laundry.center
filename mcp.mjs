import { model, search } from './catalog.mjs';
import { safeEqual } from './auth.mjs';

const protocolVersions = ['2025-06-18', '2025-03-26'];
const tools = [
  { name: 'search_catalog', description: 'Search published commercial equipment by model, brand or part number.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 160 } }, required: ['query'], additionalProperties: false } },
  { name: 'get_model', description: 'Get a published model, verified parts fitment including serial restrictions, and source documentation.',
    inputSchema: { type: 'object', properties: { slug: { type: 'string', maxLength: 140 } }, required: ['slug'], additionalProperties: false } },
];

export async function handleMcp(req, res, origin) {
  if (req.headers.origin && req.headers.origin !== origin) return res.sendStatus(403);
  const token = process.env.MCP_TOKEN;
  if (!token || token.length < 32) return res.sendStatus(503);
  if (!safeEqual(req.headers.authorization, 'Bearer ' + token)) {
    return res.set('WWW-Authenticate', 'Bearer realm="LaundroCat"').sendStatus(401);
  }
  if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405);
  const protocol = req.get('MCP-Protocol-Version');
  if (protocol && !protocolVersions.includes(protocol)) return res.sendStatus(400);
  const { id, method, params, jsonrpc } = req.body || {};
  const reply = result => res.json({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => res.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (jsonrpc !== '2.0' || typeof method !== 'string') return fail(-32600, 'Invalid request');
  if (id === undefined) return res.sendStatus(202);
  if (method === 'initialize') {
    return reply({
      protocolVersion: protocolVersions.includes(params?.protocolVersion) ? params.protocolVersion : protocolVersions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'laundrocat-catalog', version: '0.1.0' },
    });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools });
  if (method !== 'tools/call') return fail(-32601, 'Method not found');
  const args = params?.arguments;
  let data;
  if (params?.name === 'search_catalog' && typeof args?.query === 'string' && args.query.length <= 160) {
    data = await search(args.query);
  } else if (params?.name === 'get_model' && typeof args?.slug === 'string' && args.slug.length <= 140) {
    data = await model(args.slug);
  } else {
    return fail(-32602, 'Invalid tool or arguments');
  }
  return reply({ content: [{ type: 'text', text: JSON.stringify(data) }] });
}
