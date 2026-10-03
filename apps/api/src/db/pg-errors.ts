/** Postgres SQLSTATE codes we map to API errors. */
export const PG = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
} as const;

export function pgCode(e: unknown): string | undefined {
  // drizzle wraps driver errors; the pg error is either the error itself or its `cause`.
  const err = e as { code?: unknown; cause?: { code?: unknown } };
  const code = typeof err?.code === 'string' ? err.code : err?.cause?.code;
  return typeof code === 'string' ? code : undefined;
}

export function pgConstraint(e: unknown): string | undefined {
  const err = e as { constraint?: unknown; cause?: { constraint?: unknown } };
  const c = err?.constraint ?? err?.cause?.constraint;
  return typeof c === 'string' ? c : undefined;
}
