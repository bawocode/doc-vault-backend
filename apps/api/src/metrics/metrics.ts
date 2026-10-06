import { createServer, type Server } from 'node:http';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

/**
 * Prometheus metrics (Stage 11). One registry per process, served on an internal port (METRICS_PORT,
 * bound to METRICS_HOST) — never on the public API. Labels are low-cardinality by construction:
 * route templates, queue names, purposes, outcomes. Never ids, emails or document text (SEC-7).
 */
export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: 'docvault_' });

export const httpRequests = new Counter({
  name: 'docvault_http_requests_total',
  help: 'HTTP requests by route template and status class',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [registry],
});

export const httpDuration = new Histogram({
  name: 'docvault_http_request_duration_seconds',
  help: 'HTTP request latency by route template',
  labelNames: ['method', 'route'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5, 3, 6, 15, 60],
  registers: [registry],
});

export const queueJobs = new Counter({
  name: 'docvault_queue_jobs_total',
  help: 'Background jobs finished, by queue and outcome',
  labelNames: ['queue', 'outcome'] as const,
  registers: [registry],
});

export const queueJobDuration = new Histogram({
  name: 'docvault_queue_job_duration_seconds',
  help: 'Background job run time by queue',
  labelNames: ['queue'] as const,
  buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600],
  registers: [registry],
});

/** Filled in by the worker: reads queue counts when Prometheus scrapes. */
export const queueDepthSource: { read?: () => Promise<{ queue: string; state: string; n: number }[]> } = {};

export const queueDepth = new Gauge({
  name: 'docvault_queue_jobs',
  help: 'Jobs per queue and state (worker only, read at scrape)',
  labelNames: ['queue', 'state'] as const,
  registers: [registry],
  async collect() {
    for (const r of (await queueDepthSource.read?.()) ?? [])
      this.set({ queue: r.queue, state: r.state }, r.n);
  },
});

export const aiCalls = new Counter({
  name: 'docvault_ai_calls_total',
  help: 'Model and embedding calls by purpose, provider and outcome',
  labelNames: ['purpose', 'provider', 'outcome'] as const,
  registers: [registry],
});

export const aiDuration = new Histogram({
  name: 'docvault_ai_call_duration_seconds',
  help: 'Model and embedding call latency by purpose',
  labelNames: ['purpose'] as const,
  buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
  registers: [registry],
});

export const aiCost = new Counter({
  name: 'docvault_ai_cost_micro_usd_total',
  help: 'Provider cost in micro-dollars by purpose (0 for self-hosted and fake)',
  labelNames: ['purpose'] as const,
  registers: [registry],
});

export const rateLimited = new Counter({
  name: 'docvault_rate_limited_total',
  help: 'Requests refused by a rate limit, by bucket family',
  labelNames: ['bucket'] as const,
  registers: [registry],
});

export const auditEvents = new Counter({
  name: 'docvault_audit_events_total',
  help: 'Security-relevant events (sign-in, code failures, refresh reuse, deletes)',
  labelNames: ['action'] as const,
  registers: [registry],
});

/** Starts the metrics endpoint; null when METRICS_PORT is unset (tests, one-off CLIs). */
export function startMetricsServer(port: number | undefined, host: string): Server | null {
  if (!port) return null;
  const server = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => res.writeHead(200, { 'content-type': registry.contentType }).end(body))
      .catch(() => res.writeHead(500).end());
  });
  server.listen(port, host);
  return server;
}

/** "/v1/documents/:id" style template, or "unmatched" (so 404 probes can't explode cardinality). */
export function routeLabel(req: { baseUrl?: string; route?: { path?: unknown } }): string {
  const path = typeof req.route?.path === 'string' ? req.route.path : null;
  return path ? `${req.baseUrl ?? ''}${path}` : 'unmatched';
}
