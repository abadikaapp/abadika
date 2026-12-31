// Throwaway MCP server over streamable HTTP, for one question: do the Claude and
// Gemini web apps really call a write tool? Fake data only. Plain Node, no
// dependency, no Abadika code. See PANDUAN.id.md.
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { READ_TOOL, SAVE_TOOL, copyCheck, readResult, validateSave } from './tools.mjs';

export const HOST = '127.0.0.1';
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_WAIT_SECONDS = 600;
export const MAX_MINUTES = 240;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_SESSIONS = 64;
const MAX_STREAMS = 8;
const MAX_RECORDS = 5000;
const DRAIN_LIMIT = 1024 * 1024;

const digest = value => createHash('sha256').update(value).digest();
const clean = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80) : '';

export async function startProbe({ port = 0, minutes = 90, runForMs, lateTool = false, recordPath, onStop } = {}) {
  const secret = randomBytes(24).toString('base64url');
  const secretDigest = digest(secret);
  const records = [];
  const sessions = new Map();
  const streams = new Set();
  const waiting = new Set();
  let waitSeconds = 0;
  let toolAddedAt = lateTool ? null : 0;
  let sequence = 0;
  let stopped = false;
  let resolveStopped;
  const done = new Promise(done => { resolveStopped = done; });

  if (recordPath) mkdirSync(dirname(recordPath), { recursive: true });
  // What goes into the record: when, who, which tool, how it went and how big
  // it was. Never a title, a body, a quote or a field name the client made up.
  function record(entry) {
    if (records.length >= MAX_RECORDS) return;
    const row = { at: new Date().toISOString(), ...entry };
    records.push(row);
    if (recordPath) appendFileSync(recordPath, `${JSON.stringify(row)}\n`, 'utf8');
  }

  function authorized(request, pathname) {
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    const offered = pathname.startsWith('/mcp/') ? pathname.slice('/mcp/'.length) : bearer;
    return typeof offered === 'string' && timingSafeEqual(digest(offered), secretDigest);
  }

  const sessionOf = request => sessions.get(request.headers['mcp-session-id']);
  const clientOf = request => sessionOf(request)?.client ?? (clean(request.headers['user-agent']) || 'unknown');

  function send(response, status, body, headers = {}) {
    if (response.destroyed || response.writableEnded) return;
    const payload = body === undefined ? '' : JSON.stringify(body);
    response.writeHead(status, {
      'cache-control': 'no-store',
      ...(payload ? { 'content-type': 'application/json' } : {}),
      'content-length': Buffer.byteLength(payload),
      ...headers,
    });
    response.end(payload);
  }
  const reply = (response, id, result, headers) => send(response, 200, { jsonrpc: '2.0', id, result }, headers);
  const refuse = (response, status, id, code, message) => send(response, status, { jsonrpc: '2.0', id, error: { code, message } });
  const toolText = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });

  function visibleTools() {
    return toolAddedAt === null ? [READ_TOOL] : [READ_TOOL, SAVE_TOOL];
  }

  function save(request, response, id, input, bytes) {
    const base = { kind: 'save', client: clientOf(request), bytes };
    if (toolAddedAt === null) {
      record({ ...base, schema: 'not_checked', result: 'tool_not_added_yet' });
      return refuse(response, 200, id, -32602, 'Unknown tool');
    }
    const problems = validateSave(input);
    if (problems.length) {
      record({ ...base, schema: 'invalid', problems: problems.map(({ path, rule }) => `${path} ${rule}`) });
      const lines = problems.map(({ path, rule, detail }) => `${path} ${rule}${detail ? `: ${detail}` : ''}`);
      return reply(response, id, toolText(`The note was not saved. Fix these and call save_test_note again:\n${lines.join('\n')}`, true));
    }
    const copied = copyCheck(input);
    const row = {
      ...base,
      schema: 'ok',
      records: input.records.length,
      quotes: copied.quotes,
      quotesExact: copied.quotesExact,
      bodies: copied.bodies,
      bodiesExact: copied.bodiesExact,
    };
    const answer = () => reply(response, id, toolText({
      proposal_id: `test-${++sequence}`,
      accepted: input.records.length - copied.rejected.length,
      rejected: copied.rejected.length,
      reasons: copied.rejected,
      status: 'waiting_for_owner',
    }));
    if (!waitSeconds) {
      answer();
      return record({ ...row, waitedMs: 0, delivered: true });
    }
    // Hold the answer to find out how long this client waits for one.
    const started = Date.now();
    const pending = {};
    const settle = delivered => {
      if (!waiting.delete(pending)) return;
      clearTimeout(pending.timer);
      record({ ...row, askedWaitSeconds: waitSeconds, waitedMs: Date.now() - started, delivered });
    };
    pending.timer = setTimeout(() => { answer(); settle(true); }, waitSeconds * 1000);
    waiting.add(pending);
    response.on('close', () => settle(false));
  }

  function handleMessage(request, response, message, bytes) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      record({ kind: 'bad_request', client: clientOf(request), bytes });
      return refuse(response, 400, null, -32600, 'Send one JSON-RPC message per request');
    }
    const { id, method } = message;
    // Notifications and answers from the client need no reply.
    if (id === undefined || id === null || typeof method !== 'string') return send(response, 202);
    const params = message.params && typeof message.params === 'object' ? message.params : {};
    if (method === 'initialize') {
      const protocol = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      const client = `${clean(params.clientInfo?.name)} ${clean(params.clientInfo?.version)}`.trim() || clientOf(request);
      const session = randomUUID();
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      sessions.set(session, { client, connectedAt: Date.now() });
      record({ kind: 'connect', client, protocolSent: clean(params.protocolVersion), userAgent: clean(request.headers['user-agent']) });
      return reply(response, id, {
        protocolVersion: protocol,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'write-probe', version: '1' },
        instructions: 'A test server with invented data. Read with read_test_notes before saving.',
      }, { 'mcp-session-id': session });
    }
    if (method === 'ping') return reply(response, id, {});
    if (method === 'tools/list') {
      const session = sessionOf(request);
      record({
        kind: 'list',
        client: clientOf(request),
        writeToolShown: toolAddedAt !== null,
        // True means this client saw the late tool without connecting again.
        connectedBeforeToolAdded: toolAddedAt && session ? session.connectedAt <= toolAddedAt : null,
      });
      return reply(response, id, { tools: visibleTools() });
    }
    if (method === 'tools/call') {
      if (params.name === READ_TOOL.name) {
        record({ kind: 'read', client: clientOf(request), bytes });
        return reply(response, id, toolText(readResult()));
      }
      if (params.name === SAVE_TOOL.name) return save(request, response, id, params.arguments, bytes);
      return refuse(response, 200, id, -32602, 'Unknown tool');
    }
    // A newer client that asks for something else falls back to `initialize`.
    record({ kind: 'other', client: clientOf(request), method: /^[a-z_/.]{1,60}$/i.test(method) ? method : 'other' });
    return refuse(response, 200, id, -32601, 'Method not found');
  }

  function receive(request, response) {
    if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
      request.resume();
      return refuse(response, 415, null, -32600, 'Content-Type must be application/json');
    }
    const chunks = [];
    let bytes = 0;
    request.on('data', chunk => {
      bytes += chunk.length;
      if (bytes <= MAX_BODY_BYTES) chunks.push(chunk);
      else chunks.length = 0;
      if (bytes > DRAIN_LIMIT && !request.destroyed) {
        record({ kind: 'too_large', client: clientOf(request), bytes });
        request.destroy();
      }
    });
    request.on('end', () => {
      if (bytes > MAX_BODY_BYTES) {
        record({ kind: 'too_large', client: clientOf(request), bytes });
        return refuse(response, 413, null, -32600, `The request is larger than ${MAX_BODY_BYTES} bytes`);
      }
      let message;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        record({ kind: 'not_json', client: clientOf(request), bytes });
        return refuse(response, 400, null, -32700, 'The body is not valid JSON');
      }
      try {
        handleMessage(request, response, message, bytes);
      } catch {
        refuse(response, 500, null, -32603, 'The probe server failed on this request');
      }
    });
    request.on('error', () => response.destroy());
  }

  function stream(request, response) {
    if (streams.size >= MAX_STREAMS) return send(response, 429);
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.write(': open\n\n');
    streams.add(response);
    record({ kind: 'stream', client: clientOf(request) });
    // Tunnels drop connections that stay quiet.
    const heartbeat = setInterval(() => response.write(': ping\n\n'), 25_000);
    response.on('close', () => { clearInterval(heartbeat); streams.delete(response); });
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => {
    const pathname = (request.url ?? '').split('?')[0];
    if (pathname !== '/mcp' && !pathname.startsWith('/mcp/')) { request.resume(); return send(response, 404); }
    if (!authorized(request, pathname)) { request.resume(); return send(response, 401); }
    if (request.method === 'POST') return receive(request, response);
    request.resume();
    if (request.method === 'GET' && (request.headers.accept ?? '').includes('text/event-stream')) return stream(request, response);
    if (request.method === 'DELETE') { sessions.delete(request.headers['mcp-session-id']); return send(response, 204); }
    return send(response, 405, undefined, { allow: 'POST, GET, DELETE' });
  });
  server.maxConnections = 32;

  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolveListen);
  });

  function stop(reason = 'stopped') {
    if (stopped) return done;
    stopped = true;
    clearTimeout(deadline);
    for (const pending of waiting) clearTimeout(pending.timer);
    waiting.clear();
    streams.clear();
    server.close(() => { resolveStopped(reason); onStop?.(reason); });
    server.closeAllConnections();
    return done;
  }

  const deadline = setTimeout(() => stop('time_is_up'), runForMs ?? Math.min(Math.max(minutes, 1), MAX_MINUTES) * 60_000);

  return {
    server,
    secret,
    port: server.address().port,
    records,
    done,
    stop,
    showWriteTool() {
      if (toolAddedAt !== null) return false;
      toolAddedAt = Date.now();
      record({ kind: 'tool_added', openStreams: streams.size });
      const notice = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      for (const open of streams) open.write(`event: message\ndata: ${notice}\n\n`);
      return true;
    },
    setWait(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_WAIT_SECONDS) return false;
      waitSeconds = seconds;
      record({ kind: 'wait_set', seconds });
      return true;
    },
  };
}

// One line per client, for the result table in the guide.
export function summarize(records) {
  const clients = new Map();
  for (const row of records) {
    if (!row.client) continue;
    const item = clients.get(row.client) ?? {
      client: row.client, saves: 0, schemaOk: 0, largestOkBytes: 0, quotes: 0, quotesExact: 0,
      bodies: 0, bodiesExact: 0, tooLarge: 0, longestWaitMs: 0, gaveUpAtMs: 0, sawLateTool: 'belum terlihat',
    };
    clients.set(row.client, item);
    if (row.kind === 'too_large') item.tooLarge += 1;
    if (row.kind === 'list' && row.connectedBeforeToolAdded === true) item.sawLateTool = 'tanpa sambung ulang';
    if (row.kind === 'list' && row.connectedBeforeToolAdded === false && item.sawLateTool === 'belum terlihat') item.sawLateTool = 'setelah sambung ulang';
    if (row.kind !== 'save') continue;
    item.saves += 1;
    if (row.schema !== 'ok') continue;
    item.schemaOk += 1;
    item.largestOkBytes = Math.max(item.largestOkBytes, row.bytes);
    item.quotes += row.quotes;
    item.quotesExact += row.quotesExact;
    item.bodies += row.bodies;
    item.bodiesExact += row.bodiesExact;
    if (row.delivered) item.longestWaitMs = Math.max(item.longestWaitMs, row.waitedMs);
    else item.gaveUpAtMs = item.gaveUpAtMs ? Math.min(item.gaveUpAtMs, row.waitedMs) : row.waitedMs;
  }
  return [...clients.values()];
}

export function summaryText(records) {
  const rows = summarize(records);
  if (!rows.length) return 'Belum ada aplikasi yang tersambung.';
  return rows.map(row => [
    row.client,
    `  simpan: ${row.saves} kali, lolos skema ${row.schemaOk}; terlalu besar ${row.tooLarge}`,
    `  ukuran terbesar yang lolos: ${(row.largestOkBytes / 1024).toFixed(1)} KiB`,
    `  kutipan persis: ${row.quotesExact}/${row.quotes}; teks panjang persis: ${row.bodiesExact}/${row.bodies}`,
    `  tunggu terlama yang sampai: ${(row.longestWaitMs / 1000).toFixed(0)} detik; menyerah paling cepat: ${row.gaveUpAtMs ? `${(row.gaveUpAtMs / 1000).toFixed(0)} detik` : '-'}`,
    `  tool tulis yang muncul belakangan: ${row.sawLateTool}`,
  ].join('\n')).join('\n');
}

function options(argv) {
  const value = name => { const at = argv.indexOf(name); return at < 0 ? undefined : argv[at + 1]; };
  return {
    port: Number(value('--port') ?? 8765),
    minutes: Number(value('--minutes') ?? 90),
    lateTool: argv.includes('--late-tool'),
  };
}

async function main() {
  // The address holds the secret. A redirected output is a log file, so refuse.
  if (!process.stdout.isTTY) {
    console.error('Jalankan perintah ini langsung di jendela terminal, tanpa mengalihkan output: alamat rahasianya tidak boleh tersimpan di berkas.');
    process.exitCode = 2;
    return;
  }
  const { port, minutes, lateTool } = options(process.argv.slice(2));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !(minutes >= 1 && minutes <= MAX_MINUTES)) {
    console.error(`Pakai --port 1..65535 dan --minutes 1..${MAX_MINUTES}.`);
    process.exitCode = 2;
    return;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const recordPath = join(here, 'record', `probe-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  let input;
  const probe = await startProbe({
    port,
    minutes,
    lateTool,
    recordPath,
    onStop: reason => {
      console.log(`\nServer uji berhenti (${reason === 'time_is_up' ? 'waktunya habis' : 'diminta'}).\n`);
      console.log(summaryText(probe.records));
      console.log(`\nCatatan lengkap: ${recordPath}`);
      input?.close();
      process.stdin.pause();
    },
  });
  console.log(`Server uji hidup selama ${minutes} menit, hanya di komputer ini (${HOST}:${probe.port}).`);
  console.log(`Alamat untuk aplikasi AI: <alamat-tunnel>/mcp/${probe.secret}`);
  console.log('Siapa pun yang punya alamat lengkap itu bisa membaca data palsu selama server hidup.\n');
  console.log(`Perintah: ringkasan, tunggu <detik>, ${lateTool ? 'muncul, ' : ''}selesai`);
  input = createInterface({ input: process.stdin });
  input.on('line', line => {
    const [command, argument] = line.trim().split(/\s+/);
    if (command === 'selesai') probe.stop();
    else if (command === 'ringkasan') console.log(summaryText(probe.records));
    else if (command === 'muncul') console.log(probe.showWriteTool() ? 'Tool tulis sekarang ada. Lihat apakah aplikasinya langsung tahu.' : 'Tool tulis sudah ada.');
    else if (command === 'tunggu' && probe.setWait(Number(argument))) console.log(`Jawaban simpan sekarang ditahan ${Number(argument)} detik.`);
    else if (command) console.log(`Tidak dikenal. Perintah: ringkasan, tunggu <0-${MAX_WAIT_SECONDS}>, muncul, selesai`);
  });
  process.once('SIGINT', () => probe.stop());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
