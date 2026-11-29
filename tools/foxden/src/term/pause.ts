/** One keypress: the beat between a command's last line and the menu, and the "any key" under the launcher's `?`
 * overlay. Without it the launcher redrew the instant a command returned and a refusal scrolled past unread. The
 * caller says which keys it takes; anything else leaves the wait armed.
 * Three reader traps:
 *  - what is ALREADY in stdin is not a keypress (a paste, or the tail of a command that read stdin): drained first;
 *  - a many-byte chunk is a paste, ignored whole: except ^C in it means leave;
 *  - a terminal may split an Alt/arrow sequence into a lone ESC and then the rest, so a lone ESC is held one tick.
 * Raw mode is a claim on the terminal (cursor.ts): the restore rides the same exit/interrupt handlers as the hidden
 * cursor, so ^C, `process.exit` or an uncaught throw never leaves the shell with no echo. A stdin that ends resolves
 * the wait like ^C. Returns `null` for ^C (raw mode delivers it as a byte, so no signal handler sees it). */
import { claimRestore } from "./cursor.ts";
import { defaultStreams } from "./streams.ts";

export interface PauseDeps {
  write?: (s: string) => void;
  /** The stream the key comes on. Defaults to stdin (`term/streams.ts`). */
  stdin?: NodeJS.ReadStream;
  /** Test seam: the one-tick hold on a lone ESC. */
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (t: ReturnType<typeof setTimeout>) => void;
}

export interface Key {
  /** `enter` (Enter or space), `esc`, or the character typed, lowercased. */
  key: string;
}

/** An armed wait: the key when it comes, and the way to stop waiting. */
export interface KeyWait {
  promise: Promise<Key | null>;
  /** Detach and put raw mode back now; resolves `null`. No-op once settled. */
  cancel(): void;
}

/** A lone chunk's byte as the key it names: null if not a single keypress. */
function keyOf(bytes: Buffer): string | null {
  if (bytes.length !== 1) return null;
  const b = bytes[0]!;
  if (b === 0x0d || b === 0x0a || b === 0x20) return "enter";
  if (b === 0x1b) return "esc";
  if (b < 0x20 || b > 0x7e) return null;
  return String.fromCharCode(b).toLowerCase();
}

export async function waitForKey(
  prompt: string,
  accepted: ReadonlyArray<string> | "any",
  deps: PauseDeps = {},
): Promise<Key | null> {
  return armKeyWait(prompt, accepted, deps).promise;
}

/** `waitForKey` with a handle, for a caller that may stop waiting before a key comes: `status --watch`. */
export function armKeyWait(prompt: string, accepted: ReadonlyArray<string> | "any", deps: PauseDeps = {}): KeyWait {
  const streams = defaultStreams();
  const write = deps.write ?? streams.out;
  const stdin = deps.stdin ?? streams.stdin;
  const setTimeoutImpl =
    deps.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms) as ReturnType<typeof setTimeout>);
  const clearTimeoutImpl = deps.clearTimeoutImpl ?? (clearTimeout as (t: ReturnType<typeof setTimeout>) => void);
  write(prompt);
  if (typeof stdin.setRawMode !== "function" || !stdin.isTTY) {
    write("\n");
    return { promise: Promise.resolve({ key: "enter" }), cancel: () => undefined };
  }
  // Drain what arrived before arming: it was typed at something else.
  if (typeof stdin.read === "function") {
    try {
      while (stdin.read() !== null) {
        /* discard */
      }
    } catch {
      /* a stream that cannot be read from has nothing pending */
    }
  }
  let resolve!: (k: Key | null) => void;
  const promise = new Promise<Key | null>((r) => (resolve = r));
  const wasRaw = stdin.isRaw === true;
  let heldEsc: ReturnType<typeof setTimeout> | null = null;
  let settled = false;

  // Before raw mode goes on: no instant where it is raw and nobody owes a restore.
  const restoreRaw = claimRestore(() => {
    stdin.setRawMode(wasRaw);
    stdin.pause();
  });

  /** Stop listening and give the terminal back. Once. */
  const finish = (): void => {
    settled = true;
    stdin.off("data", onData);
    stdin.off("end", onGone);
    stdin.off("close", onGone);
    if (heldEsc !== null) clearTimeoutImpl(heldEsc);
    heldEsc = null;
    restoreRaw();
  };

  const take = (bytes: Buffer): void => {
    const cancel = bytes.includes(0x03);
    const key = cancel ? null : keyOf(bytes);
    if (!cancel && (key === null || (accepted !== "any" && !accepted.includes(key)))) return;
    // Raw mode back BEFORE the trailing write: if that throws (closed stdout) the shell is already restored.
    finish();
    write("\n");
    resolve(cancel ? null : { key: key! });
  };

  const onData = (chunk: Buffer | string): void => {
    let bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    if (heldEsc !== null) {
      // Rest of a split sequence: rejoined with its ESC so it is one many-byte chunk, and ignored as such.
      clearTimeoutImpl(heldEsc);
      heldEsc = null;
      bytes = Buffer.concat([Buffer.from([0x1b]), bytes]);
    } else if (bytes.length === 1 && bytes[0] === 0x1b) {
      heldEsc = setTimeoutImpl(() => {
        heldEsc = null;
        take(bytes);
      }, 0);
      return;
    }
    take(bytes);
  };

  /** A stdin that went away has no key coming: leave, as ^C does. */
  const onGone = (): void => {
    finish();
    resolve(null);
  };

  stdin.setRawMode(true);
  stdin.resume();
  stdin.on("data", onData);
  stdin.once("end", onGone);
  stdin.once("close", onGone);
  return {
    promise,
    cancel: () => {
      if (settled) return;
      onGone();
    },
  };
}
