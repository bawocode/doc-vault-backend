import type { FileType } from '../db/schema/index.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Declared type from MIME + extension. Advisory only: the worker sniffs magic bytes and fails a
 * mismatch with UNSUPPORTED_TYPE (security-architecture §5).
 */
export function declaredFileType(filename: string, mimeType: string): FileType {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (mimeType === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mimeType === DOCX_MIME || ext === 'docx') return 'docx';
  return 'other';
}

/** Default card title: the filename without its extension, trimmed to the column limit. */
export function titleFromFilename(filename: string): string {
  // The last path segment only: a name like "../../etc/x.pdf" or "C:\\docs\\x.pdf" displays as "x".
  const name = filename.split(/[\\/]/).pop() ?? filename;
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim();
  return (base || name || 'Untitled').slice(0, 200);
}
