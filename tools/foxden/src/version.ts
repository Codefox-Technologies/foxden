/**
 * The version this build reports: its own module, not `main.ts`. `main.ts`
 * ends in a top-level `await`, so a command reaching back for `VERSION` via
 * `import("../main.ts")` deadlocks (it looks like a hung network call). Static
 * importers resolve before `main` runs, which is what hid the trap.
 */

/** Prefers the release tag stamped in as `FOXDEN_BUILD_TAG` (minus any
 * `foxden-v` prefix), falling back to the compiled-in semver for unstamped dev
 * builds (WARNING-5 / T16). */
export function computeVersion(env: Record<string, string | undefined> = buildEnv()): string {
  const tag = env.FOXDEN_BUILD_TAG;
  if (tag !== undefined && tag.length > 0) return tag.replace(/^foxden-v/, "");
  return "0.1.0";
}

/** Must read the LITERAL `process.env.FOXDEN_BUILD_TAG`: that is the
 * expression `bun build --define` substitutes at compile time. Reading it
 * through an `env` parameter left the define nothing to replace, so every
 * released binary reported the dev fallback and `self-update` saw an update
 * forever. */
function buildEnv(): Record<string, string | undefined> {
  return { FOXDEN_BUILD_TAG: process.env.FOXDEN_BUILD_TAG };
}

export const VERSION = computeVersion();

/** The tag stamped into this binary as given (`foxden-v0.2.0` for a release), or undefined for an unstamped build. */
export const BUILD_TAG: string | undefined = buildEnv().FOXDEN_BUILD_TAG || undefined;

/** The console `foxden login` and the free address ask when nothing names one: stamped in as
 * `FOXDEN_DEFAULT_ISSUER` by Codefox's own release build, and absent everywhere else (FL-33). A build from the public
 * copy, or `bun run` from a checkout, has none: an outside install never reaches Codefox unless it says so, with
 * `--issuer` or `FOXDEN_ISSUER`. Read as the LITERAL expression for the same reason as the tag above. */
export const BUILD_ISSUER: string | null = process.env.FOXDEN_DEFAULT_ISSUER || null;
