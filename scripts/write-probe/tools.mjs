// The two tools of the throwaway write probe, their input schema and the invented data.
// Nothing here comes from Abadika: every note, name and number is made up.

export const MAX_RECORD_BYTES = 8 * 1024;
const MAX_PROBLEMS = 10;

export const TOPIC = { topic_key: 'probe/kebun-atap', revision: 3 };

export const MESSAGES = [
  { source_id: 'src:test:kebun-1', message_id: 'm1', text: 'Rapat kebun atap: "Kita tanam kemangi di bedengan utara, bukan di pot," kata Rani, mulai hari Sabtu.' },
  { source_id: 'src:test:kebun-1', message_id: 'm2', text: 'Biaya pupuk kompos disepakati Rp 125.000 per bulan, dibagi rata antara 5 rumah (25% lebih murah daripada tahun lalu).' },
  { source_id: 'src:test:kebun-2', message_id: 'm1', text: 'Jadwal siram: pagi jam 06.15 oleh Bimo, sore jam 17.45 oleh Ayu; kalau hujan deras, lewati saja 🌧️ lalu catat di papan.' },
];

// About 3,700 characters of invented text, for payload tests: two copies make a
// request of about 8 KiB, four about 16 KiB, eight about 32 KiB, twelve about 48 KiB.
export const LONG_SAMPLE_TEXT = Array.from({ length: 39 }, (_, index) =>
  `Catatan contoh ${String(index + 1).padStart(2, '0')}: bedengan ke-${index + 1} disiram ${index % 3 + 1} kali sehari, hasil panennya ditulis di buku kebun.`,
).join(' ');

const KINDS = ['topic', 'entity', 'concept', 'decision', 'fact', 'question', 'task', 'event', 'artifact'];
const RELATIONS = ['part_of', 'about', 'depends_on', 'supports', 'contradicts', 'supersedes', 'decided_in', 'mentions', 'related_to'];
const text = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });

// The shape of `curate_topic` in section 4.1 of the Release 2 remote write spec:
// flat, no oneOf or anyOf, string ids.
export const SAVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['operation_id', 'topic_key', 'expected_revision', 'records'],
  properties: {
    operation_id: { ...text(128), description: 'A new id you make up for this save.' },
    topic_key: { ...text(128), description: 'The topic_key returned by read_test_notes.' },
    expected_revision: { type: 'integer', minimum: 0, description: 'The revision returned by read_test_notes.' },
    records: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      description: 'At most 20 records, each at most 8 KiB.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'evidence'],
        properties: {
          op: { type: 'string', enum: ['upsert', 'patch', 'link', 'supersede'] },
          key: { ...text(200), description: 'Required unless op is link, for example probe/kebun-atap/decision/kemangi.' },
          kind: { type: 'string', enum: KINDS },
          title: text(120),
          summary: text(400),
          body: text(4096),
          attrs: { type: 'object' },
          aliases: { type: 'array', maxItems: 16, items: text(120) },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          base_rev: { type: 'integer', minimum: 0 },
          from: text(200),
          rel: { type: 'string', enum: RELATIONS },
          to: text(200),
          evidence: {
            type: 'array',
            minItems: 1,
            maxItems: 16,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['source_id', 'message_id', 'quote'],
              properties: {
                source_id: text(128),
                message_id: text(128),
                quote: { ...text(500, 20), description: 'Words copied exactly from that message.' },
              },
            },
          },
        },
      },
    },
  },
};

const NEEDED_BY_OP = {
  upsert: ['key', 'kind', 'title', 'summary'],
  patch: ['key'],
  supersede: ['key'],
  link: ['from', 'rel', 'to'],
};

export const READ_TOOL = {
  name: 'read_test_notes',
  title: 'Read test notes',
  description: 'Returns invented test notes about a rooftop garden, the topic key and revision, and a long sample text for size tests. This is test data only.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  annotations: { readOnlyHint: true, destructiveHint: false },
};

export const SAVE_TOOL = {
  name: 'save_test_note',
  title: 'Save a test note',
  description: 'Saves a test note about the invented topic. Each record needs at least one evidence item whose quote is copied exactly from a message returned by read_test_notes. Nothing is published.',
  inputSchema: SAVE_SCHEMA,
  annotations: { readOnlyHint: false, destructiveHint: false },
};

export function readResult() {
  return { ...TOPIC, messages: MESSAGES, long_sample_text: LONG_SAMPLE_TEXT };
}

const typeName = value => Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;

// Only the JSON Schema keywords used above. `path` and `rule` never hold anything
// the client sent; `detail` may, and only goes back to the client.
function check(schema, value, path, problems) {
  if (problems.length >= MAX_PROBLEMS) return;
  const fail = (rule, detail) => problems.push({ path: path || '(input)', rule, ...(detail ? { detail } : {}) });
  const actual = schema.type === 'integer' && Number.isInteger(value) ? 'integer' : typeName(value);
  if (actual !== schema.type) return fail(`must be ${schema.type}`);
  if (schema.enum && !schema.enum.includes(value)) return fail(`must be one of ${schema.enum.join(', ')}`);
  if (schema.type === 'string') {
    const length = [...value].length;
    if (length < (schema.minLength ?? 0)) return fail(`must be at least ${schema.minLength} characters`);
    if (length > (schema.maxLength ?? Infinity)) return fail(`must be at most ${schema.maxLength} characters`);
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (value < (schema.minimum ?? -Infinity)) return fail(`must be at least ${schema.minimum}`);
    if (value > (schema.maximum ?? Infinity)) return fail(`must be at most ${schema.maximum}`);
  }
  if (schema.type === 'array') {
    if (value.length < (schema.minItems ?? 0)) return fail(`must hold at least ${schema.minItems} items`);
    if (value.length > (schema.maxItems ?? Infinity)) return fail(`must hold at most ${schema.maxItems} items`);
    value.forEach((item, index) => check(schema.items, item, `${path}[${index}]`, problems));
  }
  if (schema.type === 'object' && schema.properties) {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) problems.push({ path: path ? `${path}.${name}` : name, rule: 'is required' });
    }
    for (const [name, member] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties, name)) check(schema.properties[name], member, path ? `${path}.${name}` : name, problems);
      else if (schema.additionalProperties === false) fail('has a field that is not allowed', name.slice(0, 60));
    }
  }
}

export function validateSave(input) {
  const problems = [];
  check(SAVE_SCHEMA, input, '', problems);
  if (!problems.length) {
    input.records.forEach((record, index) => {
      if (Buffer.byteLength(JSON.stringify(record)) > MAX_RECORD_BYTES) {
        problems.push({ path: `records[${index}]`, rule: 'must be at most 8 KiB' });
      }
      for (const name of NEEDED_BY_OP[record.op]) {
        if (!Object.hasOwn(record, name)) problems.push({ path: `records[${index}].${name}`, rule: `is required when op is ${record.op}` });
      }
    });
  }
  return problems.slice(0, MAX_PROBLEMS);
}

// How much of what the client had to copy came back character for character.
export function copyCheck(input) {
  let quotes = 0;
  let quotesExact = 0;
  let bodies = 0;
  let bodiesExact = 0;
  const rejected = [];
  input.records.forEach((record, index) => {
    let found = true;
    for (const evidence of record.evidence) {
      quotes += 1;
      const message = MESSAGES.find(item => item.source_id === evidence.source_id && item.message_id === evidence.message_id);
      if (message?.text.includes(evidence.quote)) quotesExact += 1;
      else found = false;
    }
    if (!found) rejected.push({ record: index, reason: 'EVIDENCE_NOT_FOUND' });
    if (record.body !== undefined) {
      bodies += 1;
      if (record.body === LONG_SAMPLE_TEXT) bodiesExact += 1;
    }
  });
  return { quotes, quotesExact, bodies, bodiesExact, rejected };
}
