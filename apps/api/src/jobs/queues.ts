/**
 * Queue registry (docs/background-processing.md §1). Names are shared with the Python worker;
 * payload shapes live in packages/contracts/schemas/queue-payloads.schema.json.
 */
export const QUEUES = {
  ingestRead: 'ingest-read',
  ingestSummarise: 'ingest-summarise',
  ingestEmbed: 'ingest-embed',
  ingestExtract: 'ingest-extract',
  notify: 'notify',
  documentPurge: 'document-purge',
  accountPurge: 'account-purge',
  export: 'export',
  research: 'research',
  reprocess: 'reprocess',
  maintenance: 'maintenance',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** BullMQ key prefix; one Redis can host several environments without collisions. */
export const QUEUE_PREFIX = 'dv';
