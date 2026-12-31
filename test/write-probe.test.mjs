// The throwaway write probe (scripts/write-probe). A real Claude or Gemini web
// app is never contacted here: these tests speak MCP to the local server.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { HOST, MAX_BODY_BYTES, startProbe, summarize, summaryText } from '../scripts/write-probe/server.mjs';
import { LONG_SAMPLE_TEXT, MESSAGES, SAVE_SCHEMA, TOPIC } from '../scripts/write-probe/tools.mjs';

const script = fileURLToPath(new URL('../scripts/write-probe/server.mjs', import.meta.url));

async function started(t, options) {
  const probe = await startProbe(options);
  t.after(() => probe.stop());
  return probe;
}

function client(probe, name = 'test-app') {
  const url = `http://${HOST}:${probe.port}/mcp/${probe.secret}`;
  let session;
  let id = 0;
  const post = async (method, params, extra = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}), ...extra },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    session = response.headers.get('mcp-session-id') ?? session;
    const body = await response.text();
    return { status: response.status, ...(body ? JSON.parse(body) : {}) };
  };
  return {
    url,
    session: () => session,
    post,
    connect: () => post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1.0' } }),
    save: input => post('tools/call', { name: 'save_test_note', arguments: input }),
  };
}

const note = (overrides = {}) => ({
  operation_id: 'op-1',
  topic_key: TOPIC.topic_key,
  expected_revision: TOPIC.revision,
  records: [{
    op: 'upsert',
    key: 'probe/kebun-atap/decision/kemangi',
    kind: 'decision',
    title: 'Judul-rahasia-uji',
    summary: 'Ringkasan-rahasia-uji',
    body: LONG_SAMPLE_TEXT,
    evidence: [{ source_id: MESSAGES[0].source_id, message_id: MESSAGES[0].message_id, quote: MESSAGES[0].text.slice(0, 60) }],
  }],
  ...overrides,
});

test('it listens on this computer only and refuses a wrong or missing secret', async t => {
  const probe = await started(t);
  assert.equal(probe.server.address().address, '127.0.0.1');
  const base = `http://${HOST}:${probe.port}`;
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
  const json = { 'content-type': 'application/json' };
  for (const [path, headers] of [['/mcp', json], ['/mcp/wrong', json], [`/mcp/${probe.secret}x`, json], ['/mcp', { ...json, authorization: 'Bearer wrong' }]]) {
    assert.equal((await fetch(`${base}${path}`, { method: 'POST', headers, body })).status, 401, path);
  }
  assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource`)).status, 404);
  assert.equal(probe.records.length, 0);
  const bearer = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...json, authorization: `Bearer ${probe.secret}` }, body });
  assert.equal(bearer.status, 200);
});

test('the save tool has a flat schema with honest annotations', async t => {
  const probe = await started(t);
  const app = client(probe);
  await app.connect();
  const { result } = await app.post('tools/list', {});
  assert.deepEqual(result.tools.map(tool => tool.name), ['read_test_notes', 'save_test_note']);
  assert.deepEqual(result.tools[1].annotations, { readOnlyHint: false, destructiveHint: false });
  assert.deepEqual(SAVE_SCHEMA.required, ['operation_id', 'topic_key', 'expected_revision', 'records']);
  assert.doesNotMatch(JSON.stringify(SAVE_SCHEMA), /oneOf|anyOf/);
});

test('a valid note is counted and its text is never recorded', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'write-probe-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const recordPath = join(folder, 'record.jsonl');
  const probe = await started(t, { recordPath });
  const app = client(probe);
  await app.connect();
  const read = await app.post('tools/call', { name: 'read_test_notes', arguments: {} });
  assert.equal(JSON.parse(read.result.content[0].text).long_sample_text, LONG_SAMPLE_TEXT);

  const saved = await app.save(note());
  assert.equal(saved.result.isError, undefined);
  assert.deepEqual(JSON.parse(saved.result.content[0].text), { proposal_id: 'test-1', accepted: 1, rejected: 0, reasons: [], status: 'waiting_for_owner' });
  const row = probe.records.find(item => item.kind === 'save');
  assert.equal(row.client, 'test-app 1.0');
  assert.equal(row.schema, 'ok');
  assert.ok(row.bytes > LONG_SAMPLE_TEXT.length);
  assert.deepEqual([row.quotes, row.quotesExact, row.bodies, row.bodiesExact, row.delivered], [1, 1, 1, 1, true]);

  const file = readFileSync(recordPath, 'utf8');
  for (const secretText of ['rahasia-uji', 'kemangi', 'Catatan contoh', probe.secret]) {
    assert.ok(!file.includes(secretText), secretText);
  }
  assert.equal(file.trim().split('\n').length, probe.records.length);
});

test('a changed quote is accepted by the schema but reported as not found', async t => {
  const probe = await started(t);
  const app = client(probe);
  await app.connect();
  const changed = note();
  changed.records[0].evidence[0].quote = changed.records[0].evidence[0].quote.toUpperCase();
  const { result } = await app.save(changed);
  assert.deepEqual(JSON.parse(result.content[0].text).reasons, [{ record: 0, reason: 'EVIDENCE_NOT_FOUND' }]);
  const row = probe.records.at(-1);
  assert.deepEqual([row.quotes, row.quotesExact], [1, 0]);
});

test('invalid input gets a clear answer and records field paths only', async t => {
  const probe = await started(t);
  const app = client(probe);
  await app.connect();
  // Without the long body, so that 21 records stay under the size limit.
  const record = { ...note().records[0], body: undefined };
  const cases = [
    [note({ operation_id: undefined }), /operation_id is required/],
    [note({ 'isi-rahasia-pelanggan': 1 }), /not allowed: isi-rahasia-pelanggan/],
    [note({ records: [] }), /records must hold at least 1 items/],
    [note({ records: [{ ...record, op: 'retire' }] }), /records\[0\]\.op must be one of/],
    [note({ records: [{ ...record, evidence: [{ source_id: 'a', message_id: 'b', quote: 'pendek' }] }] }), /quote must be at least 20 characters/],
    [note({ records: [{ ...record, title: 'x'.repeat(121) }] }), /title must be at most 120 characters/],
    [note({ records: [{ op: 'link', from: 'a', evidence: record.evidence }] }), /records\[0\]\.rel is required when op is link/],
    [note({ records: Array(21).fill(record) }), /at most 20 items/],
    [note({ records: [{ ...record, attrs: { big: 'y'.repeat(9000) } }] }), /records\[0\] must be at most 8 KiB/],
  ];
  for (const [input, expected] of cases) {
    const { result } = await app.save(input);
    assert.equal(result.isError, true, String(expected));
    assert.match(result.content[0].text, expected);
  }
  const rows = probe.records.filter(item => item.kind === 'save');
  assert.equal(rows.length, cases.length);
  assert.ok(rows.every(row => row.schema === 'invalid' && row.problems.length));
  assert.ok(!JSON.stringify(probe.records).includes('isi-rahasia-pelanggan'));
  assert.ok(!JSON.stringify(probe.records).includes('yyyy'));
});

test('a request over the size limit is refused and its size recorded', async t => {
  const probe = await started(t);
  const app = client(probe);
  await app.connect();
  const big = await app.save(note({ operation_id: 'z'.repeat(MAX_BODY_BYTES) }));
  assert.equal(big.status, 413);
  const row = probe.records.at(-1);
  assert.equal(row.kind, 'too_large');
  assert.ok(row.bytes > MAX_BODY_BYTES);
  // Twelve copies of the long sample, about 48 KiB, still fit.
  const fits = await app.save(note({ records: Array(12).fill(note().records[0]) }));
  assert.equal(fits.status, 200);
  assert.ok(probe.records.at(-1).bytes > 46 * 1024 && probe.records.at(-1).bytes < MAX_BODY_BYTES);
});

test('a write tool added after connecting is announced and the record says who saw it', async t => {
  const probe = await started(t, { lateTool: true });
  const app = client(probe);
  await app.connect();
  let listed = await app.post('tools/list', {});
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['read_test_notes']);
  assert.equal((await app.save(note())).error.code, -32602);

  const events = await new Promise((resolve, reject) => {
    const open = request(app.url, { headers: { accept: 'text/event-stream', 'mcp-session-id': app.session() } }, response => {
      let text = '';
      response.on('data', chunk => {
        text += chunk;
        if (text.startsWith(': open') && !text.includes('event:')) assert.equal(probe.showWriteTool(), true);
        if (text.includes('list_changed')) { open.destroy(); resolve(text); }
      });
    });
    open.on('error', reject);
    open.end();
  });
  assert.match(events, /notifications\/tools\/list_changed/);
  listed = await app.post('tools/list', {});
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['read_test_notes', 'save_test_note']);
  assert.equal(probe.records.at(-1).connectedBeforeToolAdded, true);
  assert.equal(probe.showWriteTool(), false);
  assert.equal(summarize(probe.records)[0].sawLateTool, 'tanpa sambung ulang');

  const later = client(probe, 'second-app');
  await new Promise(resolve => setTimeout(resolve, 20));
  await later.connect();
  await later.post('tools/list', {});
  assert.equal(probe.records.at(-1).connectedBeforeToolAdded, false);
});

test('a held answer records how long the client waited, and when it gave up', async t => {
  const probe = await started(t);
  const app = client(probe);
  await app.connect();
  assert.equal(probe.setWait(601), false);
  assert.equal(probe.setWait(0.2), true);
  await app.save(note());
  let row = probe.records.at(-1);
  assert.equal(row.delivered, true);
  assert.ok(row.waitedMs >= 150, String(row.waitedMs));

  probe.setWait(30);
  await assert.rejects(fetch(app.url, {
    method: 'POST',
    signal: AbortSignal.timeout(200),
    headers: { 'content-type': 'application/json', 'mcp-session-id': app.session() },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'save_test_note', arguments: note() } }),
  }));
  for (let tries = 0; tries < 100 && probe.records.at(-1).delivered !== false; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  row = probe.records.at(-1);
  assert.deepEqual([row.delivered, row.askedWaitSeconds], [false, 30]);
  assert.match(summaryText(probe.records), /menyerah paling cepat: 0 detik/);
});

test('it stops by itself after the set time, even while an answer is held', async t => {
  const probe = await started(t, { runForMs: 400 });
  const app = client(probe);
  await app.connect();
  probe.setWait(60);
  const held = assert.rejects(app.save(note()));
  assert.equal(await probe.done, 'time_is_up');
  await held;
  await assert.rejects(app.post('ping', {}));
});

test('the command refuses to run when its output would go to a file', () => {
  const run = spawnSync(process.execPath, [script, '--port', '8799'], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(run.status, 2);
  assert.doesNotMatch(`${run.stdout}${run.stderr}`, /\/mcp\//);
});
