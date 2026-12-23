/**
 * Runs beside the heartbeat tick, never inside it: a tick that awaited provider reads could let the leases expire.
 * One pass at a time, and a failure is reported, never thrown into the tick. `stop()` waits for the running pass:
 * shutdown must not stop the leases under it.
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
