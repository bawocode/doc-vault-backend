/**
 * Stage 0 spike (ADR-0005, R-07): can the Python worker be a first-class BullMQ consumer next to
 * Node? Drives apps/worker/spikes/bullmq_interop_worker.py as a real subprocess against real Redis.
 *
 * Lock/stall timings are scaled down (lock 5 s, stalled check 2 s) so the suite runs in about a
 * minute; the mechanisms are identical at production values (lock 60 s, check 30 s).
 */
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Job, Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { RedisContainer, StartedRedisContainer } from '@testcontainers/redis';
import { QUEUE_PREFIX } from '../src/jobs/queues.js';
import { IMAGES } from './support/containers.js';

const WORKER_DIR = fileURLToPath(new URL('../../worker', import.meta.url));
const UV = process.env.UV_BIN ?? 'uv';
// Spawn the venv interpreter directly (as the container does). `uv run` forks Python as a child,
// so signals and PIDs would target uv instead of the worker — and SIGKILL would orphan it.
const PYTHON = `${WORKER_DIR}/.venv/bin/python`;
const LOCK_MS = 5_000;
const STALLED_MS = 2_000;

interface PyWorker {
  proc: ChildProcess;
  pid: number;
  exited: Promise<number | null>;
  output: () => string;
}

describe('BullMQ interop: Node producer ↔ Python consumer', () => {
  let redisC: StartedRedisContainer;
  let redisUrl: string;
  let queue: Queue;
  let events: QueueEvents;
  const conns: Redis[] = [];
  const procs: PyWorker[] = [];

  const conn = () => {
    const r = new Redis(redisUrl, { maxRetriesPerRequest: null });
    conns.push(r);
    return r;
  };

  async function startPython(): Promise<PyWorker> {
    const proc = spawn(PYTHON, ['spikes/bullmq_interop_worker.py'], {
      cwd: WORKER_DIR,
      env: {
        ...process.env,
        REDIS_URL: redisUrl,
        QUEUE_PREFIX,
        WORKER_CONCURRENCY: '2',
        LOCK_DURATION_MS: String(LOCK_MS),
        STALLED_INTERVAL_MS: String(STALLED_MS),
        HEARTBEAT_FILE: `/tmp/dv-spike-${Date.now()}-${Math.random()}.hb`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    proc.stderr!.on('data', (d: Buffer) => (out += d.toString()));
    const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
    const started = Date.now();
    while (!out.includes('worker.started')) {
      if (proc.exitCode !== null || Date.now() - started > 60_000) {
        throw new Error(`python worker failed to start:\n${out}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const w = { proc, pid: proc.pid!, exited, output: () => out };
    procs.push(w);
    return w;
  }

  const waitActive = (jobId: string) =>
    new Promise<void>((resolve) => {
      const onActive = ({ jobId: id }: { jobId: string }) => {
        if (id === jobId) {
          events.off('active', onActive);
          resolve();
        }
      };
      events.on('active', onActive);
    });

  beforeAll(async () => {
    execFileSync(UV, ['sync', '--project', WORKER_DIR, '--frozen'], { stdio: 'ignore' });
    redisC = await new RedisContainer(IMAGES.redis)
      .withCommand(['redis-server', '--maxmemory-policy', 'noeviction'])
      .start();
    redisUrl = redisC.getConnectionUrl();
    queue = new Queue('spike', { connection: conn(), prefix: QUEUE_PREFIX });
    events = new QueueEvents('spike', { connection: conn(), prefix: QUEUE_PREFIX });
    await events.waitUntilReady();
  });

  afterEach(async () => {
    for (const w of procs.splice(0)) {
      if (w.proc.exitCode === null) w.proc.kill('SIGKILL');
      await w.exited;
    }
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await events?.close();
    await queue?.close();
    for (const c of conns) c.disconnect();
    await redisC?.stop();
  });

  it('consumes a job and validates the payload with the generated contract model', async () => {
    const py = await startPython();
    const ok = await queue.add('t', {
      behaviour: 'ok',
      payload: { v: 1, userId: '0192a3b4-0000-7000-8000-00000000000a', kind: 'documents_ready' },
    });
    await expect(ok.waitUntilFinished(events, 20_000)).resolves.toEqual({ pid: py.pid, attempt: 1 });

    const bad = await queue.add(
      't',
      { behaviour: 'ok', payload: { v: 2, kind: 'documents_ready' } },
      { attempts: 1 },
    );
    await expect(bad.waitUntilFinished(events, 20_000)).rejects.toThrow(/validation error/i);
  });

  it('retries transient failures with exponential backoff', async () => {
    await startPython();
    const job = await queue.add(
      't',
      { behaviour: 'fail-until-3' },
      { attempts: 3, backoff: { type: 'exponential', delay: 1000 } },
    );
    await expect(job.waitUntilFinished(events, 30_000)).resolves.toEqual({ attempt: 3 });
    const done = (await Job.fromId(queue, job.id!))!;
    expect(done.attemptsMade).toBe(3);
    // Backoff 1 s then 2 s: at least ~3 s from first enqueue to completion.
    expect(done.finishedOn! - done.timestamp).toBeGreaterThanOrEqual(2_900);
  });

  it('fails UnrecoverableError immediately without consuming retries', async () => {
    await startPython();
    const job = await queue.add(
      't',
      { behaviour: 'unrecoverable' },
      { attempts: 5, backoff: { type: 'fixed', delay: 500 } },
    );
    await expect(job.waitUntilFinished(events, 20_000)).rejects.toThrow('PDF_ENCRYPTED');
    const failed = (await Job.fromId(queue, job.id!))!;
    expect(failed.attemptsMade).toBe(1);
  });

  it('renews the lock so a job running 3× the lock duration is not treated as stalled', async () => {
    const py = await startPython();
    const stalled: string[] = [];
    events.on('stalled', ({ jobId }) => stalled.push(jobId));
    const job = await queue.add('t', { behaviour: 'sleep', seconds: (LOCK_MS * 3) / 1000 });
    await expect(job.waitUntilFinished(events, 40_000)).resolves.toEqual({ pid: py.pid, slept: 15 });
    expect(stalled).not.toContain(job.id);
    expect((await Job.fromId(queue, job.id!))!.attemptsMade).toBe(1);
  });

  it('recovers a job from a worker killed with SIGKILL (stalled-job check on another worker)', async () => {
    const a = await startPython();
    const job = await queue.add('t', { behaviour: 'sleep', seconds: 6 }, { attempts: 2 });
    await waitActive(job.id!);
    a.proc.kill('SIGKILL');
    await a.exited;

    const b = await startPython();
    const result = (await job.waitUntilFinished(events, 60_000)) as { pid: number };
    expect(result.pid).toBe(b.pid); // finished by the surviving worker
    expect(result.pid).not.toBe(a.pid);
  });

  it('finishes the in-flight job on SIGTERM before exiting cleanly', async () => {
    const py = await startPython();
    const job = await queue.add('t', { behaviour: 'sleep', seconds: 4 });
    await waitActive(job.id!);
    const sentAt = Date.now();
    py.proc.kill('SIGTERM');
    const code = await py.exited;
    expect(code).toBe(0);
    expect(Date.now() - sentAt).toBeGreaterThanOrEqual(2_500); // waited for the job, didn't abandon it
    const finished = (await Job.fromId(queue, job.id!))!;
    expect(await finished.getState()).toBe('completed');
    expect(finished.returnvalue).toEqual({ pid: py.pid, slept: 4 });
    expect(py.output()).toContain('worker.stopped');
  });

  it('lets Python enqueue work that a Node worker consumes (stage advancement across languages)', async () => {
    await startPython();
    const received = new Promise<unknown>((resolve) => {
      const nodeWorker = new Worker(
        'spike-reply',
        async (j) => {
          resolve(j.data);
          await nodeWorker.close();
        },
        { connection: conn(), prefix: QUEUE_PREFIX },
      );
    });
    const job = await queue.add('t', { behaviour: 'reply', echo: 'hello from node' });
    await job.waitUntilFinished(events, 20_000);
    await expect(received).resolves.toEqual({ echo: 'hello from node' });
  });
});
