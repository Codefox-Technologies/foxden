/**
 * How a build says which one it is, to a person rather than to the machinery.
 * The suite's one reader of the stamp CI bakes into every image (AGENTS.md,
 * "Versions and build numbers"); products import it, none reads `BUILD_NUMBER`
 * itself.
 *
 * The git SHA stays the value everything mechanical compares (the registry check,
 * the deploy health gate, `foxden status`), because it is
 * the only field that cannot disagree with what a running box reports about
 * itself. But "26a2648af6" tells a person nothing: not which build it is, not
 * whether it is newer than the one they had yesterday. So CI stamps two more
 * facts beside it (`BUILD_NUMBER`, `BUILD_TIME`, see the Dockerfile), and the
 * screens a person reads lead with those.
 *
 * A build nobody stamped (a local `docker build`, a fork building on the box)
 * has neither, and everything here falls back to the short SHA rather than
 * inventing a number.
 */

export interface BuildStamp {
  /** Git SHA the image was built from. */
  version: string | null;
  /** Sequential build number. Only ever goes up; not a semver. */
  build: number | null;
  /** When the image was built, ISO 8601. */
  builtAt: string | null;
  /**
   * The version a person reads: package.json's version with the build number
   * as its fourth part ("0.2.0.143"). Null unless CI stamped both.
   */
  release: string | null;
}

/** First 10 hex characters of a git SHA, never uppercased: it's not a label. */
export function shortSha(sha: string): string {
  return sha.slice(0, 10).toLowerCase();
}

/**
 * What to call this build in a sentence: "version 0.2.0.143" when CI stamped
 * a release, "build 42" when it only numbered it, the short SHA when it did
 * neither, and nothing at all when the image carries no stamp of any kind.
 */
export function buildName(stamp: BuildStamp): string | null {
  if (stamp.release) return `version ${stamp.release}`;
  if (stamp.build !== null) return `build ${stamp.build}`;
  if (stamp.version) return `build ${shortSha(stamp.version)}`;
  return null;
}

/** Read the stamp CI baked into the image. */
export function readBuildStamp(env: Record<string, string | undefined>): BuildStamp {
  const n = Number(env.BUILD_NUMBER);
  const build = Number.isInteger(n) && n > 0 ? n : null;
  const app = env.APP_VERSION?.trim();
  return {
    version: env.GIT_SHA?.trim() || null,
    build,
    builtAt: env.BUILD_TIME || null,
    release: app && /^\d+(\.\d+)*$/.test(app) && build !== null ? `${app}.${build}` : null,
  };
}

/**
 * When a build was made, said the way a person would: the clock for something
 * from today or yesterday (which is when an update someone just noticed will
 * have been made), the date for anything older. `null` for an unstamped or
 * unparseable value, so a caller can leave the phrase out entirely rather than
 * print "Invalid Date".
 */
export function releasedLabel(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;

  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (d.toDateString() === now.toDateString()) return `today at ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `yesterday at ${time}`;
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/**
 * The three stamp fields a health body carries beside `version` (the SHA the updater compares): what `dbHealth`
 * spreads when given `stamp`. Pulse web and `foxden status` read `release` and `builtAt` from here.
 */
export function stampFields(stamp: BuildStamp): { build: number | null; release: string | null; builtAt: string | null } {
  return { build: stamp.build, release: stamp.release, builtAt: stamp.builtAt };
}

/** The same sentence everywhere a build is named: "version 0.2.0.139, released today at 11:45 AM". */
export function builtSentence(stamp: BuildStamp, now: Date = new Date()): string | null {
  const name = buildName(stamp);
  if (!name) return null;
  const released = releasedLabel(stamp.builtAt, now);
  return released ? `${name}, released ${released}` : name;
}

/**
 * A health body read as a stamp: what the banner and `foxden status` get from `/api/health`. Null when the body names
 * no commit (an old image, a failed probe). Each field is believed only in its own shape.
 */
export function stampFromHealth(body: unknown): BuildStamp | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const version = str(b.version);
  if (!version) return null;
  return { version, build: typeof b.build === "number" ? b.build : null, builtAt: str(b.builtAt), release: str(b.release) };
}
