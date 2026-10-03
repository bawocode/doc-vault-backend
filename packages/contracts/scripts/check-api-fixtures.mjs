// Every example API payload satisfies its OpenAPI schema (and declares no extra fields).
import { readFileSync } from 'node:fs';
import { assertMatchesSchema } from '../src/openapi-validator.js';

const dir = new URL('../fixtures/api/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8'));
let failed = 0;
for (const [file, schema] of Object.entries(index)) {
  if (file.startsWith('_')) continue;
  try {
    assertMatchesSchema(schema, JSON.parse(readFileSync(new URL(file, dir), 'utf8')));
    console.log(`api fixture ok  ${file} → ${schema}`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${file}: ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
