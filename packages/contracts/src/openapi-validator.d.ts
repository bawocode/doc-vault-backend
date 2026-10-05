/** Throws if `data` doesn't satisfy `components.schemas[name]` in openapi.json ('#error' = error envelope). */
export function assertMatchesSchema(name: string, data: unknown): void;
/** Throws if a BullMQ job's data doesn't satisfy `$defs[def]` in schemas/queue-payloads.schema.json. */
export function assertQueuePayload(def: string, data: unknown): void;
/** Throws if one Ask SSE event's data doesn't satisfy schemas/ask-stream.schema.json. */
export function assertAskEvent(data: unknown): void;
