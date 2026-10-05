// Validates payloads against packages/contracts/openapi.json (OpenAPI 3.0) with Ajv.
// Used by the fixtures check here and by the API integration tests on real responses.
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';

const spec = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));

/** OpenAPI 3.0 `nullable: true` → JSON Schema `type: [T, "null"]`; drop OpenAPI-only keywords. */
function toJsonSchema(node) {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'nullable' || k === 'example' || k === 'examples') continue;
    out[k] = toJsonSchema(v);
  }
  if (node.nullable === true) {
    // A nullable reference (Swagger emits `type`+`allOf:[$ref]`+`nullable`): either the object or null.
    if (out.$ref || out.allOf) {
      const { type: _t, ...rest } = out;
      return { anyOf: [rest, { type: 'null' }] };
    }
    if (out.type) out.type = [out.type, 'null'];
  }
  return out;
}

/** The error envelope from docs/api-contract.md §1 (not a component in the spec). */
const ERROR_ENVELOPE = {
  type: 'object',
  required: ['error'],
  additionalProperties: false,
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      additionalProperties: false,
      properties: {
        code: { type: 'string', pattern: '^[A-Z][A-Z0-9_]+$' },
        message: { type: 'string', minLength: 1 },
        details: { type: 'object' },
        requestId: { type: 'string' },
      },
    },
  },
};

const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ components: toJsonSchema(spec.components) }, 'openapi');

/** Throws with a readable message if `data` doesn't satisfy the component schema (or '#error'). */
export function assertMatchesSchema(name, data) {
  const validate =
    name === '#error'
      ? ajv.compile(ERROR_ENVELOPE)
      : ajv.compile({
          $ref: `openapi#/components/schemas/${name}`,
        });
  // Responses must not carry undeclared fields (catches server/client drift both ways).
  if (!validate(data)) {
    throw new Error(`${name}: ${ajv.errorsText(validate.errors, { dataVar: 'payload' })}`);
  }
  if (name !== '#error') assertNoExtraProps(name, data);
}

function assertNoExtraProps(name, data, path = 'payload') {
  const schema = resolve(spec.components.schemas[name]);
  if (!schema?.properties || !data || typeof data !== 'object' || Array.isArray(data)) return;
  for (const key of Object.keys(data)) {
    if (!(key in schema.properties)) throw new Error(`${name}: ${path}.${key} is not declared in the OpenAPI schema`);
    const prop = schema.properties[key];
    const ref = prop.$ref ?? prop.items?.$ref ?? prop.allOf?.[0]?.$ref;
    const child = ref?.split('/').pop();
    if (child) {
      const value = data[key];
      if (Array.isArray(value)) value.forEach((v, i) => assertNoExtraProps(child, v, `${path}.${key}[${i}]`));
      else assertNoExtraProps(child, value, `${path}.${key}`);
    }
  }
}

function resolve(schema) {
  return schema?.$ref ? spec.components.schemas[schema.$ref.split('/').pop()] : schema;
}

// --- queue payloads (schemas/queue-payloads.schema.json)
const queueSchema = JSON.parse(readFileSync(new URL('../schemas/queue-payloads.schema.json', import.meta.url), 'utf8'));
const queueAjv = new Ajv2020({ strict: false, allErrors: true }); // the queue schema is JSON Schema 2020-12
addFormats(queueAjv);
queueAjv.addSchema(queueSchema, 'queue');

/** Throws if a BullMQ job's data doesn't satisfy `$defs[def]` (e.g. 'IngestRead'). */
export function assertQueuePayload(def, data) {
  const validate = queueAjv.compile({ $ref: `queue#/$defs/${def}` });
  if (!validate(data)) throw new Error(`${def}: ${queueAjv.errorsText(validate.errors, { dataVar: 'job.data' })}`);
}

// --- Ask stream events (schemas/ask-stream.schema.json)
const askSchema = JSON.parse(readFileSync(new URL('../schemas/ask-stream.schema.json', import.meta.url), 'utf8'));
const askValidate = queueAjv.compile(askSchema);

/** Throws if one Ask SSE event's data doesn't satisfy ask-stream.schema.json. */
export function assertAskEvent(data) {
  if (!askValidate(data)) throw new Error(`ask event: ${queueAjv.errorsText(askValidate.errors, { dataVar: 'event' })}`);
}
