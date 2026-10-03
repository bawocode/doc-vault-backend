import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AppModule } from './app.module.js';

/**
 * Code-first OpenAPI (api-contract.md §3): generated from controllers/DTOs into
 * packages/contracts/openapi.json. `--check` fails if the committed file is stale (CI gate).
 * Preview mode builds the module graph without instantiating providers, so no DB/Redis needed.
 */
const OUT = fileURLToPath(new URL('../../../packages/contracts/openapi.json', import.meta.url));

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

const app = await NestFactory.create(AppModule, { preview: true, logger: false, abortOnError: false });
const config = new DocumentBuilder()
  .setTitle('DocVault API')
  .setVersion('1')
  .setDescription('Generated from the NestJS controllers. Rules and error codes: docs/api-contract.md')
  .addBearerAuth()
  .build();
const document = SwaggerModule.createDocument(app, config);
const json = `${JSON.stringify(sortKeys(document), null, 2)}\n`;

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(OUT, 'utf8');
  } catch {
    /* missing file counts as drift */
  }
  if (current !== json) {
    console.error('packages/contracts/openapi.json is out of date. Run: pnpm --filter @docvault/api openapi');
    process.exit(1);
  }
  console.log('openapi.json is up to date');
} else {
  writeFileSync(OUT, json);
  console.log(`wrote ${OUT}`);
}
await app.close();
