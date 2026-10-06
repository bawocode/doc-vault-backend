import type { ResearchDto, ResearchPartDto } from './research.dto.js';

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** One part as paragraphs; citation chips become page references "(Lease Agreement, p. 3)" (RES-6). */
function partHtml(p: ResearchPartDto): string {
  if (p.status === 'not_found') return '<p class="gap">Not found in your documents.</p>';
  const byIndex = new Map(p.citations.map((c) => [c.index, c]));
  let html = '';
  for (const s of p.segments) {
    if (s.type === 'text') html += esc(s.text ?? '');
    else if (s.type === 'gap') html += `</p><p class="gap">${esc(s.text ?? '')}`;
    else {
      const c = byIndex.get(s.index ?? 0);
      if (!c) continue;
      html += c.deleted
        ? ' <span class="ref">(source deleted)</span>'
        : ` <span class="ref">(${esc(c.documentTitle ?? 'Untitled')}, p.&nbsp;${c.page ?? '?'})</span>`;
    }
  }
  return `<p>${html.trim()}</p>`.replace(/<p>\s*<\/p>/g, '');
}

/**
 * The report as a self-contained HTML page for Gotenberg (no scripts, no external fonts or images):
 * question, date, overview, a section per sub-question and the sources list. Original documents are
 * never attached (RES-6).
 */
export function renderReportHtml(r: ResearchDto): string {
  const report = r.report!;
  const date = new Date(r.completedAt ?? r.createdAt).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const sources = report.sources
    .map(
      (s) =>
        `<li>${esc(s.title ?? 'Deleted document')} — ${s.passages} ${s.passages === 1 ? 'passage' : 'passages'}</li>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.question)}</title>
<style>
  body { font-family: -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: #1b1f2a; font-size: 11pt; line-height: 1.5; }
  h1, h2 { font-family: -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  h1 { font-size: 18pt; margin: 0 0 4pt; }
  .meta { color: #5b6170; font-size: 9pt; margin-bottom: 18pt; }
  h2 { font-size: 13pt; margin: 18pt 0 6pt; }
  .ref { color: #3157d5; font-size: 9pt; }
  .gap { color: #5b6170; font-style: italic; }
  ol { padding-left: 16pt; }
  footer { margin-top: 24pt; color: #5b6170; font-size: 8.5pt; border-top: 1px solid #e3e6ee; padding-top: 6pt; }
</style></head><body>
<h1>${esc(r.question)}</h1>
<div class="meta">Research report · ${esc(date)} · based on ${report.sources.length} ${report.sources.length === 1 ? 'document' : 'documents'}</div>
<h2>Overview</h2>
${partHtml(report.overview)}
${report.sections.map((s) => `<h2>${esc(s.heading)}</h2>\n${partHtml(s)}`).join('\n')}
<h2>Sources</h2>
<ol>${sources}</ol>
<footer>Written by DocVault only from your own documents. Each reference gives the document and page it came from.</footer>
</body></html>`;
}
