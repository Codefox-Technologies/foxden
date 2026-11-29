/**
 * A pass that runs beside the heartbeat tick, never inside it (DB A4): provider
 * reads can take their full timeout, and a tick that awaited them could let the
 * engine and executor leases expire. One pass at a time — a kick while one is
 * running starts nothing — and a failure is reported, never thrown into the
 * tick. Every decision the pass makes still takes the current lease checks.
 *
 * `stop()` refuses further kicks, tells the running pass to stop between steps,
 * and waits for it: shutdown must not stop the leases under a pass still using
 * them.
 */
export interface BackgroundPass { kick(): boolean; stop(): Promise<void> }

export function backgroundPass(run: (stopped: () => boolean) => Promise<unknown>, onError: (error: unknown) => void): BackgroundPass {
  let current: Promise<void> | null = null;
  let stopped = false;
  return {
    kick() {
      if (current || stopped) return false;
      current = run(() => stopped).then(() => {}, onError).finally(() => { current = null; });
      return true;
    },
    async stop() {
      stopped = true;
      await current;
    },
  };
}
