import { unstable_rethrow } from "next/navigation";
import { errorMessage, reloadForStaleBuild } from "@/packages/brand/react/toast-store";

/**
 * An action whose request never got through (a dropped connection, a 5xx, a tab older than the last
 * deploy) rejects instead of answering `{ error }`. This turns that into the same `{ error }`, so the
 * caller's one refusal branch covers both. A redirect passes through.
 */
export async function attempt<R extends { error?: string }>(run: Promise<R>): Promise<R> {
  try {
    return await run;
  } catch (e) {
    unstable_rethrow(e);
    reloadForStaleBuild(e);
    return { error: errorMessage(e) } as R;
  }
}

export function attempting<A extends unknown[], R extends { error?: string }>(action: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => attempt(action(...args));
}
