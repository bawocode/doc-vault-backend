import { customType } from 'drizzle-orm/pg-core';

/** Case-insensitive text (emails, category and tag names). Extension created by infra bootstrap. */
export const citext = customType<{ data: string }>({ dataType: () => 'citext' });

/** Transaction id used as the delta-sync cursor (ADR-0008). Read as a decimal string. */
export const xid8 = customType<{ data: string; driverData: string }>({ dataType: () => 'xid8' });

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/** Generated full-text vector (read-only from the app). */
export const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** Postgres text-search configuration name ('english', 'simple', …). */
export const regconfig = customType<{ data: string }>({ dataType: () => 'regconfig' });
