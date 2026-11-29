/**
 * One AudioContext per console run (EC §3): the ringer, the hold reminder chime
 * and the meters' taps share it. It is created when the
 * agent goes available and woken inside a gesture (Go available, Accept, Hold,
 * or any click while it sleeps); the run's `stop()` closes it. An automatic
 * re-attach after a reload has no gesture: no context is made until the page
 * has had one (making it earlier only gets a suspended context and a console
 * warning), the meters say "Click anywhere to turn the meters on", and the call
 * itself is unaffected (the SDK plays the caller through its own element).
 * It sleeps (suspended) whenever there is nothing to play — waiting for a call,
 * wrap-up — because a running context costs about 1.7 % of a core doing nothing
 * (EC 1b, M4); a ring or a call wakes it, which needs no new gesture once the
 * page has had one.
 */
export type ConsoleAudio = {
  /** The context, or null before `wake` or after `close`. */
  get(): AudioContext | null;
  /** Create the context if needed and ask it to run. Only a user gesture can make that ask succeed. */
  wake(): void;
  running(): boolean;
  /** Suspend it until the next `wake`: nothing is playing. */
  sleep(): void;
  close(): void;
};

const pageActivated = () => typeof navigator === "undefined" || !("userActivation" in navigator) || navigator.userActivation.hasBeenActive;

export function createConsoleAudio(make: () => AudioContext = () => new AudioContext(), activated: () => boolean = pageActivated): ConsoleAudio {
  let context: AudioContext | null = null;
  let closed = false;
  /** Asked to sleep: a wake must resume even while that suspend is still settling (its state still reads "running"). */
  let asleep = false;
  return {
    get: () => context,
    wake() {
      if (closed || (!context && !activated())) return;
      try {
        context ??= make();
        if (context.state !== "running" || asleep) void context.resume().catch(() => {});
        asleep = false;
      } catch { /* No Web Audio: the meters say "can't measure"; the chime stays silent. */ }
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
