/** Runs dependency probes concurrently, each bounded by a timeout, and never throws. */
export type ProbeResult = 'ok' | 'fail';
export type Probes = Record<string, () => Promise<unknown>>;

export async function runProbes(
  probes: Probes,
  timeoutMs: number,
): Promise<{ ready: boolean; checks: Record<string, ProbeResult> }> {
  const entries = await Promise.all(
    Object.entries(probes).map(async ([name, probe]): Promise<[string, ProbeResult]> => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      });
      try {
        await Promise.race([probe(), timeout]);
        return [name, 'ok'];
      } catch {
        return [name, 'fail'];
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  const checks = Object.fromEntries(entries);
  return { ready: entries.every(([, r]) => r === 'ok'), checks };
}
