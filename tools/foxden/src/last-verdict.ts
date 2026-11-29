/**
 * The last-verdict cache: `~/.config/foxden/last/<slug>/<command>.json`, a hub
 * badge ("2 warnings · 2d ago") before anything touches the network (plan
 * §3.2). A hint, never a fact: nothing branches on it.
 * Three rules from the plan's security review:
 *  - **The host is never interpolated into the path**: `<slug>` percent-encodes
 *    to `[A-Za-z0-9._@-]` and anything with `/`, `..`, `\` or NUL is refused.
 *  - **Written like credentials.json** (`mkdir 0700`, atomic 0600) and read
 *    through `readFilePrivate`, so a foreign-owned or group-readable file is
 *    refused: a badge is prose the operator reads.
 *  - **Everything out goes through `stripEscapes` and a length cap**; counts
 *    must be sane non-negative integers; the file is refused above `MAX_FILE`
 *    before parsing; ids and counts only, never an `observed` text.
 * Local `FsPort` only: `SshFs`'s `mkdir` drops its mode (0700 becomes 0755),
 * and the cache is what THIS machine last saw.
 */
import { configHome, requireConfigHome } from "./auth/credentials.ts";
import { readPrivateFile, type FsPort } from "./ports/fs.ts";
import type { Capabilities } from "./term/capabilities.ts";
import { stripEscapes } from "./term/untrusted.ts";

/** Schema version stamped as `v`; anything else reads as absent. */
const VERSION = 1;
/** Longest string out. An id is ~25, a version ~40; longer is not a badge. */
const MAX_STRING = 64;
/** Most ids per list: a badge names two or three. */
const MAX_LIST = 64;
/** Largest file parsed; a real verdict is under 1 KiB. */
const MAX_FILE = 64 * 1024;
/** Largest count a badge can mean. */
const MAX_COUNT = 1_000_000;

export type VerdictCommand = "doctor" | "status";

export interface DoctorSummary {
  pass: number;
  warn: number;
  fail: number;
  failing: string[];
  warning: string[];
  /** Warnings nothing is wrong without ("Good to know"): named apart and not counted in `warn`. Absent in an older cache. */
  advisory?: number;
  /** The exit-code words: `fit` / `running but` / `not ready`. */
  verdictWord: string;
}

export interface StatusSummary {
  product: string;
  version: string | null;
  services: number;
  healthy: number;
  unhealthy: number;
  diskFraction: number | null;
  backupAgeH: number | null;
}

export interface LastVerdict<S = DoctorSummary | StatusSummary> {
  v: 1;
  at: string;
  command: VerdictCommand;
  /** As `--host` took it. Badge caption only; the path never carries it raw. */
  host: string | null;
  summary: S;
}

/** A host's directory name: `local` for this box, else every byte outside
 * `[A-Za-z0-9._@-]` percent-encoded. Null when the result would still mean
 * something to a filesystem: `/`, `\`, NUL (belt and braces, the encoder
 * removes them), two dots, or an empty host. */
export function hostSlug(host: string | null): string | null {
  if (host === null) return "local";
  if (host.length === 0) return null;
  let slug = "";
  for (const ch of host) {
    if (/^[A-Za-z0-9._@-]$/.test(ch)) slug += ch;
    else for (const byte of Buffer.from(ch, "utf8")) slug += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  if (slug.includes("/") || slug.includes("\\") || slug.includes("\0")) return null;
  if (slug === "." || slug === ".." || slug.includes("..")) return null;
  return slug;
}

/** `~/.config/foxden/last/<slug>/<command>.json`, or null with no home or an
 * unsluggable host (see `hostSlug`). */
export function lastVerdictPath(
  env: Record<string, string | undefined>,
  host: string | null,
  command: VerdictCommand,
): string | null {
  const base = configHome(env);
  const slug = hostSlug(host);
  if (base === null || slug === null) return null;
  return `${base}/foxden/last/${slug}/${command}.json`;
}

/** Writes the verdict; null when the host could not be slugged (nothing the
 * operator can act on). No home throws, as `writeCredentials` does: a private
 * file in `.` is never right. */
export async function writeLastVerdict(
  fs: FsPort,
  env: Record<string, string | undefined>,
  host: string | null,
  command: VerdictCommand,
  summary: DoctorSummary | StatusSummary,
  now: () => number = Date.now,
): Promise<string | null> {
  const slug = hostSlug(host);
  if (slug === null) return null;
  const verdictPath = `${requireConfigHome(env)}/foxden/last/${slug}/${command}.json`;
  const doc: LastVerdict = { v: VERSION, at: new Date(now()).toISOString(), command, host, summary };
  await fs.mkdir(verdictPath.slice(0, verdictPath.lastIndexOf("/")), 0o700);
  await fs.writeFileAtomic(verdictPath, `${JSON.stringify(doc, null, 2)}\n`, 0o600);
  return verdictPath;
}

/** A string off disk, safe for a badge: escapes stripped, length capped. */
function outbound(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return stripEscapes(value).slice(0, MAX_STRING);
}

function outboundList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_LIST).map(outbound).filter((s): s is string => s !== null);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Non-negative integer <= `MAX_COUNT`, else null: `finite` alone took `-3`
 * and `1e300`, and a badge would say them. */
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT ? value : null;
}

function readSummary(command: VerdictCommand, raw: unknown): DoctorSummary | StatusSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (command === "doctor") {
    const pass = count(s.pass);
    const warn = count(s.warn);
    const fail = count(s.fail);
    if (pass === null || warn === null || fail === null) return null;
    return {
      pass,
      warn,
      fail,
      failing: outboundList(s.failing),
      warning: outboundList(s.warning),
      verdictWord: outbound(s.verdictWord) ?? "",
    };
  }
  const product = outbound(s.product);
  const services = count(s.services);
  const healthy = count(s.healthy);
  const unhealthy = count(s.unhealthy);
  if (product === null || services === null || healthy === null || unhealthy === null) return null;
  return {
    product,
    version: outbound(s.version),
    services,
    healthy,
    unhealthy,
    diskFraction: finite(s.diskFraction),
    backupAgeH: finite(s.backupAgeH),
  };
}

/** The verdict back, or null: no file, one another account owns or can read
 * (`readPrivateFile` says so on stderr), unparseable, an unknown `v`, or a
 * summary missing numbers. All are "no hint", and a hub then says nothing. */
export async function readLastVerdict(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  host: string | null,
  command: VerdictCommand,
  now: () => number = Date.now,
): Promise<{ verdict: LastVerdict; ageMs: number } | null> {
  const path = lastVerdictPath(env, host, command);
  if (path === null) return null;
  if (!(await fs.exists(path))) return null;
  const raw = await readPrivateFile(fs, path, caps);
  if (raw === null) return null;
  // `FileStat` carries no size, so the cap is on what was read: still before
  // the parse, the work being refused.
  if (raw.length > MAX_FILE) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const doc = parsed as Record<string, unknown>;
  if (doc.v !== VERSION || doc.command !== command) return null;
  const at = outbound(doc.at);
  if (at === null) return null;
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return null;
  const summary = readSummary(command, doc.summary);
  if (summary === null) return null;
  const savedHost = doc.host === null ? null : outbound(doc.host);
  return {
    verdict: { v: 1, at, command, host: savedHost, summary },
    // A backwards clock reads as "just now", not a negative age.
    ageMs: Math.max(0, now() - atMs),
  };
}

/** `just now` under a minute, then `12m ago`, `6h ago`, `2d ago`. */
export function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
