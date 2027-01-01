// The WP39 tunnel probe (scripts/tunnel-probe): the sign-in and one tool, on the
// local port. No tunnel and no AI app is contacted here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { CLIENT_ID, HOST, redirectAllowed, startProbe } from '../scripts/tunnel-probe/server.mjs';

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

test('only the Claude and Gemini redirect addresses are accepted', () => {
  assert.ok(redirectAllowed(REDIRECT));
  const gemini = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-';
  assert.ok(redirectAllowed(`${gemini}1`));
  for (const bad of ['http://claude.ai/api/mcp/auth_callback', 'https://claude.ai.example/api/mcp/auth_callback',
    `${REDIRECT}?a=1`, 'https://oauth-redirect.googleusercontent.com/r/other', 'nonsense',
    `${gemini}a.b`, `${gemini}a%2Fb`, `${gemini}${'a'.repeat(129)}`,
    'https://oauth-redirect.googleusercontent.com/r/../r/user_bound_custom-mcp-1']) assert.equal(redirectAllowed(bad), false, bad);
});

test('sign in, call the tool, refresh once', async t => {
  const probe = await startProbe();
  t.after(() => probe.stop());
  const base = `http://${HOST}:${probe.port}`;
  const rpc = (token, method, params) => fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });

  const refused = await rpc(undefined, 'tools/list');
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get('www-authenticate'), /resource_metadata="https:\/\/127\.0\.0\.1/);
  const metadata = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(metadata.token_endpoint, `https://${HOST}:${probe.port}/token`);

  const verifier = 'v'.repeat(43);
  const query = new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT, state: 's1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const approved = await fetch(`${base}/authorize?${query}`, { redirect: 'manual' });
  assert.equal(approved.status, 302);
  const back = new URL(approved.headers.get('location'));
  assert.equal(back.searchParams.get('state'), 's1');

  const post = form => fetch(`${base}/token`, { method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: probe.clientSecret, ...form }) });
  assert.equal((await post({ client_secret: 'wrong', grant_type: 'authorization_code' })).status, 401);
  const grant = { grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: verifier };
  const tokens = await (await post(grant)).json();
  assert.equal((await post(grant)).status, 400, 'a code works once');

  const called = await (await rpc(tokens.access_token, 'tools/call', { name: 'read_test_note' })).json();
  assert.match(called.result.content[0].text, /basil/);
  const renew = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  assert.equal((await post(renew)).status, 200);
  assert.equal((await post(renew)).status, 400, 'a refresh token works once');
});

test('refusals: registration, wrong method, bad proof, large body, Basic auth', async t => {
  const probe = await startProbe({ clientSecret: 'a:b%c' });
  t.after(() => probe.stop());
  const base = `http://${HOST}:${probe.port}`;
  assert.equal((await fetch(`${base}/register`, { method: 'POST', body: '{}' })).status, 403);

  const basic = text => fetch(`${base}/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(text).toString('base64')}` },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'none' }),
  });
  assert.equal((await basic(`${CLIENT_ID}:${encodeURIComponent('a:b%c')}`)).status, 400, 'signed in, unknown token');
  assert.equal((await basic(`${CLIENT_ID}:%`)).status, 401);
  assert.equal((await basic('no-colon')).status, 401);

  const verifier = 'v'.repeat(43);
  const query = new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const approved = await fetch(`${base}/authorize?${query}`, { redirect: 'manual' });
  const form = { client_id: CLIENT_ID, client_secret: 'a:b%c', grant_type: 'authorization_code', redirect_uri: REDIRECT };
  const code = new URL(approved.headers.get('location')).searchParams.get('code');
  const post = extra => fetch(`${base}/token`, { method: 'POST', body: new URLSearchParams({ ...form, ...extra }) });
  assert.equal((await post({ code, code_verifier: 'w'.repeat(43) })).status, 400);

  const tokens = await (async () => {
    const again = await fetch(`${base}/authorize?${query}`, { redirect: 'manual' });
    return (await post({ code: new URL(again.headers.get('location')).searchParams.get('code'), code_verifier: verifier })).json();
  })();
  assert.equal((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status, 405);
  await assert.rejects(fetch(`${base}/mcp`, { method: 'POST', body: 'x'.repeat(70 * 1024) }));
});

test('the command line refuses a hidden secret and a bad port', () => {
  const script = fileURLToPath(new URL('../scripts/tunnel-probe/server.mjs', import.meta.url));
  const run = (args, env) => spawnSync(process.execPath, [script, ...args], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(run([], { PROBE_CLIENT_SECRET: '' }).status, 2);
  for (const bad of [['--port'], ['--port', 'abc'], ['--port', '70000']]) assert.equal(run(bad, { PROBE_CLIENT_SECRET: 'x' }).status, 2, bad.join(' '));
});
