/**
 * One AudioContext per console run, created or woken inside a gesture. An automatic re-attach after a reload has no gesture, so
 * no context is made until the page has had one; the call itself is unaffected. It is suspended whenever there is nothing to
 * play: a running context costs about 1.7 % of a core doing nothing.
 */
export type ConsoleAudio = {
  /** The context, or null before `wake` or after `close`. */
  get(): AudioContext | null;
  /** Create the context if needed and ask it to run. Only a user gesture can make that ask succeed. */
  wake(): void;
  running(): boolean;
  /**
   * The ring and the chime play on the speaker she picked (an `enumerateDevices` id; null = the system default). Where the browser
   * cannot move a context (`AudioContext.setSinkId`, Chromium 110+) or refuses the device, it stays put.
   */
  speaker(id: string | null): void;
  sleep(): void;
  close(): void;
};

const pageActivated = () => typeof navigator === "undefined" || !("userActivation" in navigator) || navigator.userActivation.hasBeenActive;

export function createConsoleAudio(make: () => AudioContext = () => new AudioContext(), activated: () => boolean = pageActivated): ConsoleAudio {
  let context: AudioContext | null = null;
  let closed = false;
  /** Asked to sleep: a wake must resume even while that suspend is still settling (its state still reads "running"). */
  let asleep = false;
  let sinkId: string | null = null;
  const sink = () => {
    const out = context as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    try { void out?.setSinkId?.(sinkId ?? "").catch(() => {}); } catch { }
  };
  return {
    get: () => context,
    wake() {
      if (closed || (!context && !activated())) return;
      try {
        if (!context) { context = make(); if (sinkId) sink(); }
        if (context.state !== "running" || asleep) void context.resume().catch(() => {});
        asleep = false;
      } catch { }
    },
    speaker(id) {
      if (id === sinkId) return;
      sinkId = id;
      sink();
    },
    running: () => context?.state === "running" && !asleep,
    sleep() {
      if (!context || asleep || context.state === "closed") return;
      asleep = true;
      void context.suspend().catch(() => {});
    },
    close() {
      closed = true;
      const open = context;
      context = null;
      if (open) void open.close().catch(() => {});
    },
  };
}
