// Throwaway MCP server with a sign-in, for MP-WP39: can Claude and the Gemini web
// app connect through a given tunnel? Invented data only. Plain Node, no
// dependency, no Abadika code. The sign-in approves itself, so it protects
// nothing real. See docs/qualification/MP-WP39-probe.md.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST = '127.0.0.1';
export const CLIENT_ID = 'wp39-probe';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ENTRIES = 100;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const GOOGLE_HOSTS = ['', '-sandbox', '-test'].map(part => `oauth-redirect${part}.googleusercontent.com`);
const TOOL = {
  name: 'read_test_note',
  description: 'Returns one invented note and the time the test server started.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
};

const digest = value => createHash('sha256').update(String(value)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));
const token = () => randomBytes(24).toString('base64url');
const clean = value => String(value ?? '').replace(/[\r\n]/g, '').replace(/[^\x20-\x7e]/g, '').slice(0, 60);

// The same redirect rule as MP-ADR-018 D3, on the raw string: nothing is
// normalised first, so `..`, `%`, a port or a query cannot slip through.
const GOOGLE_REDIRECT = new RegExp(`^https://(?:${GOOGLE_HOSTS.join('|').replaceAll('.', '\\.')})/r/user_bound_custom-mcp-[A-Za-z0-9_-]{1,128}$`);
export const redirectAllowed = value => value === 'https://claude.ai/api/mcp/auth_callback' || GOOGLE_REDIRECT.test(String(value));

// Client ID and secret from a Basic header, split at the first colon. Null when malformed.
function basicCredentials(encoded) {
  const text = Buffer.from(encoded, 'base64').toString('utf8');
  const colon = text.indexOf(':');
  if (colon < 0) return null;
  try { return [decodeURIComponent(text.slice(0, colon)), decodeURIComponent(text.slice(colon + 1))]; } catch { return null; }
}

function remember(map, key, value) {
  if (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value);
  map.set(key, value);
}

export async function startProbe({ port = 0, clientSecret = token(), log = () => {} } = {}) {
  const startedAt = new Date().toISOString();
  const codes = new Map();
  const access = new Map();
  const refresh = new Map();

  const send = (response, status, body, headers = {}) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    response.writeHead(status, {
      'cache-control': 'no-store',
      ...(payload ? { 'content-type': 'application/json' } : {}),
      'content-length': Buffer.byteLength(payload),
      ...headers,
    });
    response.end(payload);
  };

  function issue(response) {
    const accessToken = token();
    const refreshToken = token();
    remember(access, accessToken, Date.now() + 15 * 60_000);
    remember(refresh, refreshToken, true);
    send(response, 200, { access_token: accessToken, token_type: 'Bearer', expires_in: 900, refresh_token: refreshToken });
  }

  function authorize(response, query, issuer) {
    const redirect = query.get('redirect_uri') ?? '';
    const challenge = query.get('code_challenge') ?? '';
    if (query.get('client_id') !== CLIENT_ID || !redirectAllowed(redirect) || query.get('response_type') !== 'code'
      || query.get('code_challenge_method') !== 'S256' || !challenge) return send(response, 400, { error: 'invalid_request' });
    const code = token();
    remember(codes, code, { redirect, challenge, until: Date.now() + 60_000 });
    const back = new URL(redirect);
    back.searchParams.set('code', code);
    back.searchParams.set('iss', issuer);
    if (query.has('state')) back.searchParams.set('state', query.get('state'));
    send(response, 302, undefined, { location: back.href });
  }

  function exchange(request, response, form) {
    const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const [id, secret] = (basic ? basicCredentials(basic) : [form.get('client_id'), form.get('client_secret')]) ?? [];
    if (id !== CLIENT_ID || !same(secret ?? '', clientSecret)) return send(response, 401, { error: 'invalid_client' });
    if (form.get('grant_type') === 'refresh_token') {
      return refresh.delete(form.get('refresh_token')) ? issue(response) : send(response, 400, { error: 'invalid_grant' });
    }
    const grant = codes.get(form.get('code'));
    codes.delete(form.get('code'));
    const proof = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (form.get('grant_type') !== 'authorization_code' || !grant || grant.until < Date.now()
      || grant.redirect !== form.get('redirect_uri') || grant.challenge !== proof) return send(response, 400, { error: 'invalid_grant' });
    issue(response);
  }

  function rpc(response, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return send(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not JSON' } }); }
    const { id, method, params } = message ?? {};
    if (id === undefined || id === null) return send(response, 202);
    const reply = result => send(response, 200, { jsonrpc: '2.0', id, result });
    if (method === 'initialize') {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'wp39-tunnel-probe', version: '1' },
      });
    }
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: [TOOL] });
    if (method === 'tools/call' && params?.name === TOOL.name) {
      return reply({ content: [{ type: 'text', text: `Invented note: the roof garden grows basil. Server started ${startedAt}.` }] });
    }
    send(response, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }

  function route(request, response, url, body) {
    // Tunnels keep the public name in Host. It only shapes this fake server's metadata.
    const host = /^[a-z0-9.-]+(:\d+)?$/i.test(request.headers.host ?? '') ? request.headers.host : HOST;
    const issuer = `https://${host}`;
    const path = url.pathname;
    const get = request.method === 'GET';
    const post = request.method === 'POST';
    if (get && (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp')) {
      return send(response, 200, { resource: `${issuer}/mcp`, authorization_servers: [issuer], bearer_methods_supported: ['header'] });
    }
    if (get && (path === '/.well-known/oauth-authorization-server' || path === '/.well-known/openid-configuration')) {
      return send(response, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
        authorization_response_iss_parameter_supported: true,
      });
    }
    // Advertised for the Gemini app, always refused, as in the real gateway.
    if (post && path === '/register') return send(response, 403, { error: 'invalid_client_metadata' });
    if (get && path === '/authorize') return authorize(response, url.searchParams, issuer);
    if (post && path === '/token') return exchange(request, response, new URLSearchParams(body));
    if (path !== '/mcp') return send(response, 404);
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!((access.get(bearer) ?? 0) > Date.now())) {
      return send(response, 401, undefined, { 'www-authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"` });
    }
    if (post) return rpc(response, body);
    send(response, 405, undefined, { allow: 'POST' });
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => {
    const chunks = [];
    let bytes = 0;
    request.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) return request.destroy();
      chunks.push(chunk);
    });
    request.on('error', () => response.destroy());
    request.on('end', () => {
      try {
        const url = new URL(request.url, 'http://probe.invalid');
        // Never the query, a header value that holds a secret, or a body.
        response.on('finish', () => log(`${new Date().toISOString()} ${clean(request.method)} ${clean(url.pathname)} ${response.statusCode} "${clean(request.headers['user-agent'])}"`));
        route(request, response, url, Buffer.concat(chunks).toString('utf8'));
      } catch {
        if (!response.headersSent) send(response, 400);
      }
    });
  });
  server.maxConnections = 32;
  await new Promise((done, fail) => { server.once('error', fail); server.listen(port, HOST, done); });
  // A later failure leaves a line, so an unexpected stop can be explained.
  server.on('error', error => log(`${new Date().toISOString()} server error ${clean(error.code)}`));
  return {
    port: server.address().port,
    clientSecret,
    stop: () => new Promise(done => { server.close(done); server.closeAllConnections(); }),
  };
}

async function main() {
  const given = process.env.PROBE_CLIENT_SECRET;
  // A generated secret is shown once on screen, so never into a redirected log.
  if (!given && !process.stdout.isTTY) {
    console.error('Run this in a terminal window, or set PROBE_CLIENT_SECRET.');
    process.exitCode = 2;
    return;
  }
  const at = process.argv.indexOf('--port');
  const port = at < 0 ? 8765 : Number(process.argv[at + 1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('--port needs a number from 1 to 65535.');
    process.exitCode = 2;
    return;
  }
  // Only a value made here is printed, never one from the environment.
  const oneTime = given ? undefined : token();
  const probe = await startProbe({ port, clientSecret: given || oneTime, log: console.log });
  console.log(`Test server on ${HOST}:${probe.port}, invented data only. It stops by itself after 2 hours, or with Ctrl+C.`);
  console.log(`Address for the AI app: <tunnel address>/mcp\nClient ID: ${CLIENT_ID}`);
  if (oneTime) console.log(`Client secret: ${oneTime}`);
  const stop = async why => {
    console.log(`${new Date().toISOString()} stopping: ${why}`);
    await probe.stop();
  };
  setTimeout(() => stop('the 2 hour limit'), 120 * 60_000).unref();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => stop(signal));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
