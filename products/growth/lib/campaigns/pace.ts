/**
 * The provider's limit is per account, not per campaign, so every send in the process shares one pace, spread evenly
 * rather than in bursts. A 429 holds every slot for as long as it asks. One sending process per box: the pace is that
 * process's own.
 */
export interface Pace {
  setRate(perSecond: number): void;
  take(): Promise<void>;
  hold(ms: number): void;
}

export function createPace(clock: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Pace {
  let gap = 1000 / 8;
  let next = 0;
  let heldUntil = 0;
  return {
    setRate(perSecond) {
      gap = 1000 / Math.max(1, perSecond);
    },
    async take() {
      const now = clock();
      const at = Math.max(now, next, heldUntil);
      next = at + gap;
      if (at > now) await sleep(at - now);
    },
    hold(ms) {
      heldUntil = Math.max(heldUntil, clock() + ms);
    },
  };
}

export const processPace: Pace = createPace();
