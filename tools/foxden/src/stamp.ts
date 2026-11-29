/**
 * The build a box reports, said the way the app's own banner says it ("version 0.2.0.139, released today at 11:45 AM").
 *
 * The words are `packages/shared/src/updates/build-stamp.ts`'s, so `foxden status`, `foxden update` and the product's
 * Settings > Updates cannot disagree. The stamp comes off the wire (a health body), so every string crosses the escape
 * filter before it can reach a terminal. A box on an unstamped image reports no release or build number: nothing here
 * invents one, and callers keep their SHA wording.
 */

import { builtSentence, stampFromHealth, type BuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { stripEscapes } from "./term/untrusted.ts";

/** The health body's stamp with every string filtered, or null when the body names no commit. */
export function servedStamp(body: Record<string, unknown> | null): BuildStamp | null {
  const stamp = stampFromHealth(body);
  if (!stamp) return null;
  const clean = (v: string | null) => (v === null ? null : stripEscapes(v));
  return { version: clean(stamp.version), build: stamp.build, builtAt: clean(stamp.builtAt), release: clean(stamp.release) };
}

/** "version 0.2.0.139, released today at 11:45 AM", only when the box reported a release or a build number. */
export function servedSentence(stamp: BuildStamp | null, now?: Date): string | null {
  if (!stamp || (stamp.release === null && stamp.build === null)) return null;
  return builtSentence(stamp, now);
}

/** The stamp fields a `--json` document adds beside the SHA (only those the box reported). */
export function stampJson(stamp: BuildStamp | null): { release?: string; build?: number; builtAt?: string } {
  if (!stamp) return {};
  return {
    ...(stamp.release !== null ? { release: stamp.release } : {}),
    ...(stamp.build !== null ? { build: stamp.build } : {}),
    ...(stamp.builtAt !== null ? { builtAt: stamp.builtAt } : {}),
  };
}
