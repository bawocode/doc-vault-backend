import { v7 } from 'uuid';

/** Time-ordered UUIDv7 for every server-generated id (system-architecture §6). */
export const newId = (): string => v7();
