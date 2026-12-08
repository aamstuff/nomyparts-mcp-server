// Read-only access to the site's open catalog for AI agents and developers: a JSON API (/api/…) and a remote MCP
// server (/mcp, Streamable HTTP, no authentication, no state). It serves from the files the site's build publishes
// (/data/components.json and /companies/<slug>.json), so it never touches the site's own PHP API, and answers from
// Cloudflare's cache. Every answer carries the profile's URL and the attribution text. Configuration (wrangler.toml
// [vars]): SITE_URL, SITE_NAME, DESCRIPTION, ATTRIBUTION ({url} = the profile's address), LICENSE.
// Public data only; limits per address (best effort per instance) keep it from being used as a crawler.

const VERSION = '1.0.0';
const MAX_RESULTS = 25;
const DATA_TTL = 3600;
const LIMIT = { window: 60_000, max: 60 };
const hits = new Map();

const cors = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version', 'Access-Control-Max-Age': '86400',
};
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors, ...extra } });

function limited(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const h = (hits.get(ip) ?? []).filter((t) => now - t < LIMIT.window);
  h.push(now);
  hits.set(ip, h);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < LIMIT.window)) hits.delete(k);
  return h.length > LIMIT.max;
}

async function load(env, path, ttl = DATA_TTL) {
  const url = `${env.SITE_URL.replace(/\/$/, '')}${path}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'open-data-worker', Accept: 'application/json' }, cf: { cacheTtl: ttl, cacheEverything: true } });
  if (!res.ok) return null;
  try { return await res.json(); } catch { return null; }
}

let catalogCache = { at: 0, data: null };
async function catalog(env) {
  if (catalogCache.data && Date.now() - catalogCache.at < 300_000) return catalogCache.data;
  const data = await load(env, '/data/components.json');
  if (!data?.products) { if (catalogCache.data) return catalogCache.data; throw new Error('catalog unavailable'); }
  const products = data.products;
  const categories = new Map();
  for (const p of products) {
    const c = categories.get(p.category.id) ?? { id: p.category.id, name: p.category.name, subcategories: new Map(), products: 0 };
    c.products++;
    const s = c.subcategories.get(p.subcategory.id) ?? { id: p.subcategory.id, name: p.subcategory.name, products: 0 };
    s.products++;
    c.subcategories.set(s.id, s);
    categories.set(c.id, c);
  }
  catalogCache = { at: Date.now(), data: { meta: data, products, byId: new Map(products.map((p) => [p.id, p]).concat(products.map((p) => [p.url, p]))), categories: [...categories.values()].map((c) => ({ ...c, subcategories: [...c.subcategories.values()] })) } };
  return catalogCache.data;
}

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const attribution = (env, url) => (env.ATTRIBUTION || 'Source: {url}').replace('{url}', url);
const note = (env) => ({ license: env.LICENSE || undefined, attribution: env.ATTRIBUTION ? attribution(env, '<profile URL>') : undefined });

/** A product as the API answers it: its record plus the attribution for its profile. */
const productOut = (env, p, full = true) => {
  const base = { id: p.id, name: p.fullName || p.name, manufacturer: p.manufacturer.name, manufacturerId: p.manufacturer.id, category: p.category.name, subcategory: p.subcategory.name, url: p.url, updated: p.updated };
  if (!full) return { ...base, summary: p.description };
  return { ...base, description: p.description, certifications: p.certifications, specifications: p.specifications, sources: p.sources, data: `${p.url.replace(/\/$/, '')}.json`, attribution: attribution(env, p.url) };
};

/** Specification filters: {"specId": value | {min, max}} against a product's value (number, range or text). */
function matchesSpec(p, id, want) {
  const s = p.specifications.find((x) => x.id === id);
  if (!s) return false;
  const v = s.si && typeof s.si.value === 'number' ? s.si.value : s.value;
  if (want && typeof want === 'object' && !Array.isArray(want)) {
    const lo = typeof v === 'number' ? v : v?.min;
    const hi = typeof v === 'number' ? v : v?.max;
    if (typeof lo !== 'number' || typeof hi !== 'number') return false;
    return (want.min === undefined || hi >= want.min) && (want.max === undefined || lo <= want.max);
  }
  return norm(Array.isArray(s.value) ? s.value.join(' ') : typeof s.value === 'object' ? '' : s.value).includes(norm(want));
}

async function search(env, a) {
  const c = await catalog(env);
  const q = norm(a.query).split(/\s+/).filter(Boolean);
  const limit = Math.min(Math.max(parseInt(a.limit ?? 10, 10) || 10, 1), MAX_RESULTS);
  const specs = a.specs && typeof a.specs === 'object' ? Object.entries(a.specs) : [];
  const scored = [];
  for (const p of c.products) {
    if (a.category && p.category.id !== a.category && norm(p.category.name) !== norm(a.category)) continue;
    if (a.subcategory && p.subcategory.id !== a.subcategory && norm(p.subcategory.name) !== norm(a.subcategory)) continue;
    if (a.manufacturer && p.manufacturer.id !== a.manufacturer && !norm(p.manufacturer.name).includes(norm(a.manufacturer))) continue;
    if (specs.some(([id, want]) => !matchesSpec(p, id, want))) continue;
    const hay = norm(`${p.name} ${p.fullName ?? ''} ${p.manufacturer.name} ${p.subcategory.name} ${p.category.name} ${p.description ?? ''}`);
    const score = q.reduce((n, w) => n + (hay.includes(w) ? 1 : -100), 0);
    if (q.length && score < 0) continue;
    scored.push([score + (norm(p.name).includes(q.join(' ')) && q.length ? 2 : 0), p]);
  }
  scored.sort((x, y) => y[0] - x[0] || x[1].id.localeCompare(y[1].id));
  return { total: scored.length, results: scored.slice(0, limit).map(([, p]) => productOut(env, p, false)), ...note(env), catalog: `${env.SITE_URL}/data/` };
}

async function product(env, id) {
  const c = await catalog(env);
  const p = c.byId.get(id) ?? [...c.byId.values()].find((x) => norm(x.name) === norm(id));
  return p ? productOut(env, p) : null;
}

async function company(env, slug) {
  const r = await load(env, `/companies/${encodeURIComponent(slug)}.json`);
  if (!r) return null;
  return { ...r, attribution: attribution(env, r.url) };
}

async function categories(env) {
  const c = await catalog(env);
  return { categories: c.categories, ...note(env) };
}

async function compare(env, ids) {
  const list = (await Promise.all((Array.isArray(ids) ? ids : []).slice(0, 5).map((i) => product(env, String(i))))).filter(Boolean);
  if (list.length < 2) return null;
  const specIds = [...new Set(list.flatMap((p) => p.specifications.map((s) => s.id)))];
  const rows = specIds.map((id) => {
    const first = list.flatMap((p) => p.specifications).find((s) => s.id === id);
    return { id, name: first.name, unit: first.unit, values: Object.fromEntries(list.map((p) => { const s = p.specifications.find((x) => x.id === id); return [p.id, s ? s.value : null]; })) };
  });
  return { products: list.map((p) => ({ id: p.id, name: p.name, manufacturer: p.manufacturer, url: p.url, attribution: p.attribution })), specifications: rows, ...note(env) };
}

// ---------------------------------------------------------------- MCP (Streamable HTTP, JSON answers, no sessions)

const TOOLS = [
  { name: 'search_components', title: 'Search components', description: 'Search the catalog of components by text, category, subcategory, manufacturer and specification filters. Returns the total number of matches and, for each of the first results, the product id, name, manufacturer, category, key specifications and the URL of its profile.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words to look for (name, manufacturer, type).' }, category: { type: 'string', description: 'Category id or name (see list_categories).' }, subcategory: { type: 'string', description: 'Subcategory id or name.' }, manufacturer: { type: 'string', description: 'Manufacturer id or part of its name.' },
      specs: { type: 'object', description: 'Specification filters by specification id: a number range {"min": 10, "max": 50} (in the SI unit when the specification has one) or a text that must be contained.', additionalProperties: true }, limit: { type: 'integer', minimum: 1, maximum: MAX_RESULTS, default: 10, description: `Maximum number of results to return (1 to ${MAX_RESULTS}, default 10).` } } }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'get_product', title: 'Get product', description: 'The full record of one product: manufacturer, category, every specification with its unit and the source page of each value, the date each was checked, and its profile URL.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Product id, as returned by search_components.' } }, required: ['id'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'get_company', title: 'Get company', description: 'The record of one manufacturer: description, country, website, certifications and the list of its products with their ids and profile URLs.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Manufacturer id (manufacturerId of a product).' } }, required: ['id'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'list_categories', title: 'List categories', description: 'The categories and subcategories of the catalog (ids and names, to use as filters in search_components), with the number of products of each.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'compare_products', title: 'Compare products', description: 'Compare two to five products side by side, specification by specification: returns each product and, for every specification they state, the value of each one with its unit.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string', description: 'A product id, as returned by search_components.' }, minItems: 2, maxItems: 5, description: 'Ids of the products to compare side by side, as returned by search_components (2 to 5; any further ids are ignored).' } }, required: ['ids'] }, annotations: { readOnlyHint: true, openWorldHint: false } },
];

async function callTool(env, name, a = {}) {
  const out = name === 'search_components' ? await search(env, a) : name === 'get_product' ? await product(env, String(a.id ?? ''))
    : name === 'get_company' ? await company(env, String(a.id ?? '')) : name === 'list_categories' ? await categories(env)
    : name === 'compare_products' ? await compare(env, a.ids) : undefined;
  if (out === undefined) return null;
  if (out === null) return { isError: true, content: [{ type: 'text', text: 'Not found.' }] };
  return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: undefined };
}

async function rpc(env, m) {
  const id = m.id ?? null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (m.method) {
    case 'initialize': return ok({ protocolVersion: ['2025-06-18', '2025-03-26', '2024-11-05'].includes(m.params?.protocolVersion) ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: { listChanged: false } },
      serverInfo: { name: `${env.SITE_NAME || 'catalog'} open data`, title: `${env.SITE_NAME || 'Catalog'} open data`, version: VERSION, ...(env.DOCS_URL ? { websiteUrl: env.DOCS_URL } : {}), ...(env.ICON_URL ? { icons: [{ src: env.ICON_URL, mimeType: 'image/png', sizes: ['512x512'] }] } : {}) }, instructions: `${env.DESCRIPTION || 'Read-only access to the catalog.'} Cite the profile URL of every product you use. ${env.ATTRIBUTION ? `Attribution: "${attribution(env, '<profile URL>')}".` : ''}` });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call': {
      try {
        const r = await callTool(env, m.params?.name, m.params?.arguments);
        return r ? ok(r) : err(-32602, `Unknown tool: ${m.params?.name}`);
      } catch (e) { return ok({ isError: true, content: [{ type: 'text', text: 'The catalog is not available right now; try again in a moment.' }] }); }
    }
    default: return m.id === undefined ? null : err(-32601, `Method not found: ${m.method}`);
  }
}

async function handleMcp(request, env) {
  if (request.method === 'GET') return new Response('This server answers JSON-RPC by POST (Streamable HTTP, no server-initiated stream).', { status: 405, headers: { Allow: 'POST, OPTIONS', ...cors } });
  if (request.method === 'DELETE') return new Response(null, { status: 405, headers: { Allow: 'POST, OPTIONS', ...cors } });
  let body;
  try { body = await request.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  const batch = Array.isArray(body);
  const answers = (await Promise.all((batch ? body : [body]).map((m) => (m && m.jsonrpc === '2.0' && typeof m.method === 'string' ? rpc(env, m) : { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid request' } })))).filter(Boolean);
  if (!answers.length) return new Response(null, { status: 202, headers: cors });
  return json(batch ? answers : answers[0]);
}

// ---------------------------------------------------------------- JSON API

async function handleApi(url, env) {
  const p = url.pathname.replace(/\/$/, '');
  const q = url.searchParams;
  let out;
  if (p === '/api/search') {
    const specs = {};
    for (const [k, v] of q) if (k.startsWith('spec.')) { const [lo, hi] = v.split('..'); specs[k.slice(5)] = hi !== undefined ? { ...(lo ? { min: Number(lo) } : {}), ...(hi ? { max: Number(hi) } : {}) } : v; }
    out = await search(env, { query: q.get('q'), category: q.get('category'), subcategory: q.get('subcategory'), manufacturer: q.get('manufacturer'), limit: q.get('limit'), specs });
  } else if (p === '/api/categories') out = await categories(env);
  else if (p.startsWith('/api/products/')) out = await product(env, decodeURIComponent(p.slice(14)));
  else if (p.startsWith('/api/companies/')) out = await company(env, decodeURIComponent(p.slice(15)));
  else return json({ error: 'not found', endpoints: ['/api/search?q=&category=&subcategory=&manufacturer=&spec.<id>=<min>..<max>&limit=', '/api/products/{id}', '/api/companies/{id}', '/api/categories', '/mcp'] }, 404);
  return out ? json(out, 200, { 'Cache-Control': 'public, max-age=300' }) : json({ error: 'not found' }, 404);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '') return json({ name: `${env.SITE_NAME || 'Catalog'} open data`, mcp: `${url.origin}/mcp`, api: `${url.origin}/api/categories`, docs: env.DOCS_URL || env.SITE_URL, license: env.LICENSE || undefined });
    if (limited(request)) return json({ error: 'rate limit: 60 requests a minute' }, 429, { 'Retry-After': '30' });
    try {
      if (url.pathname === '/mcp') return await handleMcp(request, env);
      if (url.pathname.startsWith('/api/') && request.method === 'GET') return await handleApi(url, env);
    } catch (e) { return json({ error: 'the catalog is not available right now' }, 503, { 'Retry-After': '30' }); }
    return json({ error: 'not found' }, 404);
  },
};
