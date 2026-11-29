import "server-only";
import { isFeatureEnabled } from "@/lib/feature-schema";
import { isSidecarEnabled } from "../config";

/**
 * The brand moment is absent unless the deployment opts in TWICE: its own
 * fail-closed flag, and Sidecar, which is the console it appears inside.
 *
 * The conjunction lives here rather than in the core manifest runner on
 * purpose. `features/manifest.json` and `scripts/migrate.mjs` are generic
 * distribution machinery that must stay ignorant of which private feature
 * depends on which other one; composing that relationship is the private
 * registry's job. A distribution that sets this flag without Sidecar therefore
 * gets an inert (and empty) table rather than a half-wired feature — the flag
 * is on, and nothing is reachable.
 */
export function isBrandMomentEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return isSidecarEnabled(env) && isFeatureEnabled("brand-moment", env);
}
