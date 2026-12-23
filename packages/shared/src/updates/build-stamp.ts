/**
 * The suite's one reader of the stamp CI bakes into every image; no product reads `BUILD_NUMBER` itself.
 * Everything mechanical compares the git SHA, the only field that cannot disagree with what a box reports. An
 * unstamped build falls back to the short SHA, never an invented number.
 */

export interface BuildStamp {
  /** Git SHA the image was built from. */
  version: string | null;
  /** Sequential build number. Only ever goes up; not a semver. */
  build: number | null;
  /** When the image was built, ISO 8601. */
  builtAt: string | null;
  /** package.json's version with the build number as its fourth part ("0.2.0.143"). Null unless CI stamped both. */
  release: string | null;
}

/** First 10 hex characters of a git SHA, never uppercased: it's not a label. */
export function shortSha(sha: string): string {
  return sha.slice(0, 10).toLowerCase();
}

/**
 * "version 0.2.0.143" with a release, "build 42" with only a number, else the short SHA; null when the image
 * carries no stamp.
 */
export function buildName(stamp: BuildStamp): string | null {
  if (stamp.release) return `version ${stamp.release}`;
  if (stamp.build !== null) return `build ${stamp.build}`;
  if (stamp.version) return `build ${shortSha(stamp.version)}`;
  return null;
}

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
 * The clock for today or yesterday, the date for anything older. `null` for an unstamped or unparseable value:
 * leave the phrase out.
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

/** What `dbHealth` spreads beside `version` when given `stamp`. */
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

/** Null when the body names no commit (an old image, a failed probe). Each field is believed only in its own shape. */
export function stampFromHealth(body: unknown): BuildStamp | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const version = str(b.version);
  if (!version) return null;
  return { version, build: typeof b.build === "number" ? b.build : null, builtAt: str(b.builtAt), release: str(b.release) };
}
