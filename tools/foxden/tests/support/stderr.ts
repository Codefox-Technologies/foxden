/**
 * Capturing what a command wrote to stderr — the channel every `note` and
 * refusal goes to — for the tests that want the result and the text as a pair.
 * The swap is `captureStderr`'s, so one place knows how to put the stream back;
 * the `finally` here is why a test in this form cannot forget to.
 */
import { captureStderr } from "./capture.ts";

/** Runs `fn` with stderr captured; returns its result and everything written. */
export async function withStderr<T>(fn: () => Promise<T>): Promise<[T, string]> {
  const cap = captureStderr();
  try {
    return [await fn(), cap.chunks.join("")];
  } finally {
    cap.restore();
  }
}

/** The same, where only the result matters. */
export async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  return (await withStderr(fn))[0];
}
