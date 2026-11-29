/**
 * Where a copy of every backup goes: one named rclone remote that foxden writes, from typed fields.
 *
 * Every product's backup script reads `BACKUP_RCLONE_REMOTE` from its own `.env` each time it runs, and hands the
 * value to `rclone copy`. That value is free text: it can be an inline connection string holding credentials, or
 * anything else rclone parses. `foxden backup offsite set` is the typed way to fill it. It takes a provider, a
 * bucket, an optional path, an optional endpoint and region, and a key pair; writes a remote called
 * `foxden-offsite` into root's rclone config (0600); and points each product at
 * `foxden-offsite:<bucket>/<prefix>/<product>`. Nothing a person types reaches rclone as a remote string.
 *
 * Every field is a shape, and each shape is narrower than what the provider accepts on purpose: a bucket, a path
 * and an endpoint that cannot hold `:` `,` `=` a space or a quote cannot become an rclone connection string or a
 * second word in a shell. What is refused here is said in a sentence, never passed on and hoped for.
 *
 * Only `BACKUP_RCLONE_REMOTE` is managed. Cape's `CAPE_RECORDINGS_REMOTE` and Library's `LIBRARY_FILES_REMOTE` are
 * left alone: those copies are files as they are, not archives encrypted with the box's passphrase, so each needs
 * an rclone crypt remote that an operator sets up and keeps the key of.
 *
 * Pure. The command (`commands/offsite.ts`) does the reading and the writing.
 */
import { effectiveValue } from "./env/parse.ts";

/** The one remote foxden writes. A fixed name: no request chooses it. */
export const OFFSITE_REMOTE = "foxden-offsite";
/** Root's rclone config, which is the one the nightly cron reads. Named outright, so a check never reads another. */
export const RCLONE_CONFIG_DIR = "/root/.config/rclone";
export const RCLONE_CONFIG_PATH = `${RCLONE_CONFIG_DIR}/rclone.conf`;
/** What foxden set, without the keys: provider, bucket, path, endpoint and region. */
export const OFFSITE_RECORD_PATH = "/etc/foxden/offsite.json";
/** The key every product's backup script reads its off-site destination from. */
export const OFFSITE_ENV_KEY = "BACKUP_RCLONE_REMOTE";

export const OFFSITE_PROVIDERS = ["s3", "b2"] as const;
export type OffsiteProvider = (typeof OFFSITE_PROVIDERS)[number];

/** A destination, without its keys. This is what is recorded, shown and logged. */
export interface OffsiteTarget {
  provider: OffsiteProvider;
  bucket: string;
  /** A path inside the bucket, or null for its root. No leading or trailing slash. */
  prefix: string | null;
  /** An S3-compatible service's address (`https://…`), or null for AWS itself. Never set for b2. */
  endpoint: string | null;
  region: string | null;
}

export interface OffsiteKeys {
  accessKeyId: string;
  secretAccessKey: string;
}

const S3_BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const B2_BUCKET = /^[A-Za-z0-9][A-Za-z0-9-]{4,48}[A-Za-z0-9]$/;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const ENDPOINT = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::[0-9]{1,5})?$/;
const REGION = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEY_ID = /^[A-Za-z0-9_-]{4,128}$/;
const SECRET_KEY = /^[A-Za-z0-9/+=_.-]{8,256}$/;

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/** The destination a request names, or why it is refused. Absent optional fields are null; a field that is present
 * and not text is refused, never ignored. */
export function offsiteTarget(raw: Readonly<Record<string, unknown>>): { target: OffsiteTarget } | { error: string } {
  for (const field of ["provider", "bucket", "prefix", "endpoint", "region"]) {
    if (raw[field] !== undefined && raw[field] !== null && typeof raw[field] !== "string") return { error: `\`${field}\` is text` };
  }
  const provider = text(raw.provider);
  if (provider !== "s3" && provider !== "b2") return { error: "`provider` is s3 (Amazon S3 or a service that speaks it) or b2 (Backblaze B2)" };
  const bucket = text(raw.bucket);
  if (bucket === undefined) return { error: "`bucket` is required: the name of the bucket the copies go to" };
  if (provider === "s3" ? !S3_BUCKET.test(bucket) || bucket.includes("..") : !B2_BUCKET.test(bucket) || bucket.toLowerCase().startsWith("b2-")) {
    return {
      error:
        provider === "s3"
          ? "`bucket` is an S3 bucket name: 3 to 63 lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit"
          : "`bucket` is a B2 bucket name: 6 to 50 letters, digits and hyphens, not starting with b2-",
    };
  }
  let prefix: string | null = null;
  const path = text(raw.prefix)?.replace(/^\/+|\/+$/g, "");
  if (path !== undefined && path !== "") {
    const segments = path.split("/");
    if (path.length > 200 || segments.length > 8 || !segments.every((s) => SEGMENT.test(s))) {
      return { error: "`prefix` is a path of up to 8 names separated by /, each letters, digits, dots, hyphens and underscores, starting with a letter or digit" };
    }
    prefix = path;
  }
  const endpoint = text(raw.endpoint)?.toLowerCase() ?? null;
  const region = text(raw.region) ?? null;
  if (provider === "b2" && (endpoint !== null || region !== null)) return { error: "`endpoint` and `region` are for s3; Backblaze B2 needs neither" };
  if (endpoint !== null && !ENDPOINT.test(endpoint)) {
    return { error: "`endpoint` is an https address by name, with no path: https://s3.eu-central-003.backblazeb2.com or https://<account>.r2.cloudflarestorage.com" };
  }
  if (region !== null && !REGION.test(region)) return { error: "`region` is lowercase letters, digits and hyphens, such as eu-central-1 or auto" };
  return { target: { provider, bucket, prefix, endpoint, region } };
}

/** The key pair a request carries, or why it is refused. The sentence never repeats what was given. */
export function offsiteKeys(raw: Readonly<Record<string, unknown>>): { keys: OffsiteKeys } | { error: string } {
  const accessKeyId = typeof raw.accessKeyId === "string" ? raw.accessKeyId.trim() : "";
  const secretAccessKey = typeof raw.secretAccessKey === "string" ? raw.secretAccessKey.trim() : "";
  if (!KEY_ID.test(accessKeyId)) return { error: "`accessKeyId` is the key's id (for B2, the keyID): 4 to 128 letters, digits, hyphens and underscores" };
  if (!SECRET_KEY.test(secretAccessKey)) {
    return { error: "`secretAccessKey` is the key's secret (for B2, the applicationKey): 8 to 256 characters with no space or quote" };
  }
  return { keys: { accessKeyId, secretAccessKey } };
}

/** The remote's section of rclone's config. Every value has passed a shape with no line break in it. */
export function rcloneSection(target: OffsiteTarget, keys: OffsiteKeys): string {
  const lines =
    target.provider === "b2"
      ? ["type = b2", `account = ${keys.accessKeyId}`, `key = ${keys.secretAccessKey}`]
      : [
          "type = s3",
          `provider = ${target.endpoint === null ? "AWS" : "Other"}`,
          `access_key_id = ${keys.accessKeyId}`,
          `secret_access_key = ${keys.secretAccessKey}`,
          ...(target.region !== null ? [`region = ${target.region}`] : []),
          ...(target.endpoint !== null ? [`endpoint = ${target.endpoint}`] : []),
          // A key scoped to one bucket may not create or look up buckets: rclone must not try before each copy.
          "no_check_bucket = true",
        ];
  return [`[${OFFSITE_REMOTE}]`, ...lines, ""].join("\n");
}

/** rclone's config with one section replaced, added or (with null) removed. Every other byte is kept: the file may
 * hold remotes an operator made, and none of them is foxden's to touch. */
export function withSection(config: string, name: string, section: string | null): string {
  const lines = config.split("\n");
  const kept: string[] = [];
  let inside = false;
  let found = false;
  for (const line of lines) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      inside = header[1] === name;
      if (inside) {
        found = true;
        if (section !== null) kept.push(...section.replace(/\n$/, "").split("\n"), "");
        continue;
      }
    }
    if (!inside) kept.push(line);
  }
  let out = kept.join("\n").replace(/\n{3,}/g, "\n\n");
  if (!found && section !== null) out = `${out.replace(/\n*$/, "")}${out.trim() === "" ? "" : "\n\n"}${section}`;
  return out.trim() === "" ? "" : `${out.replace(/\n*$/, "")}\n`;
}

/** Each remote in rclone's config and its `type`. Nothing else is read out of that file: it holds keys. */
export function remoteTypes(config: string): Map<string, string> {
  const types = new Map<string, string>();
  let current: string | null = null;
  for (const line of config.split("\n")) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      current = header[1]!;
      continue;
    }
    const type = /^\s*type\s*=\s*([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (type && current !== null && !types.has(current)) types.set(current, type[1]!);
  }
  return types;
}

/** Where one product's copies go under a destination. The product's manifest id, which never changes. */
export function destinationFor(target: OffsiteTarget, productId: string): string {
  return `${OFFSITE_REMOTE}:${[target.bucket, target.prefix, productId].filter((p) => p !== null && p !== "").join("/")}`;
}

/** The address a check lists: the bucket's root, which exists whether or not anything was copied yet. */
export function bucketRoot(target: OffsiteTarget): string {
  return `${OFFSITE_REMOTE}:${target.bucket}`;
}

/** What a product's `BACKUP_RCLONE_REMOTE` says, as far as it may be shown: the remote's name and the bucket, only
 * when the value is the plain `name:bucket/path` form. An inline connection string (it can hold a key) and anything
 * else that does not read as that form are said to be set, and nothing more. */
export function readDestination(raw: string | undefined): { set: boolean; remote: string | null; bucket: string | null } {
  const value = effectiveValue(raw ?? "").trim();
  if (value === "") return { set: false, remote: null, bucket: null };
  const plain = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63}):([A-Za-z0-9][A-Za-z0-9.-]{1,62})?(?:\/[A-Za-z0-9._/-]*)?$/.exec(value);
  if (!plain) return { set: true, remote: null, bucket: null };
  return { set: true, remote: plain[1]!, bucket: plain[2] ?? null };
}

/** The file a backup script leaves in a product's backups directory saying what became of its last off-site copy
 * (`write_offsite_state` in `scripts/backup-restore.sh`): four `key=value` lines. */
export const OFFSITE_COPY_FILE = ".offsite-copy";

/** The last off-site copy a product's backup script made or tried. */
export interface OffsiteCopy {
  /** The run it speaks of: the stamp in that run's file names (`20261113-013500`). */
  stamp: string;
  /** When the script wrote it, in the script's own words, or null. */
  at: string | null;
  ok: boolean;
  /** Why it failed, in plain words with no trace of the destination; null when it did not. */
  reason: string | null;
}

/**
 * Why a copy failed, from the last line rclone printed, as a person is told it. rclone's line names hosts, request
 * ids and status codes; it stays in the box's log. Each pattern is one family of failure, and a line that fits none
 * says only that the copy was not accepted.
 */
export function copyFailureReason(detail: string, otherwise = "the storage did not accept the copy"): string {
  if (/rclone: (command )?not found|executable file not found/i.test(detail)) return "the program that makes the copy (rclone) is not installed on the server";
  if (/didn't find section in config file|config file .* not found/i.test(detail)) return "the keys for the storage are no longer on the server";
  if (/\b(401|403)\b|AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|Unauthorized|Forbidden|bad_auth_token/i.test(detail)) return "the storage refused the keys";
  if (/NoSuchBucket|\b404\b|not found/i.test(detail)) return "the bucket was not found";
  if (/no such host|dial tcp|connection (refused|reset)|time(d)? ?out|deadline exceeded|tls|x509|certificate|unreachable|\bEOF\b|\b50[0234]\b/i.test(detail)) return "the storage did not answer";
  return otherwise;
}

/** `.offsite-copy` as the script wrote it, or null for a file that is missing or is not that. */
export function parseCopyState(text: string | null): OffsiteCopy | null {
  if (text === null) return null;
  const field = (name: string): string => new RegExp(`^${name}=(.*)$`, "m").exec(text)?.[1]?.trim() ?? "";
  const stamp = field("stamp");
  const result = field("result");
  if (!/^\d{8}-\d{6}$/.test(stamp) || (result !== "ok" && result !== "failed")) return null;
  const at = field("at");
  return { stamp, at: at === "" ? null : at.slice(0, 40), ok: result === "ok", reason: result === "ok" ? null : copyFailureReason(field("detail")) };
}

/** The record of what foxden set, read back. Null for a file that is missing or is not what `set` writes. */
export function parseRecord(text: string | null): OffsiteTarget | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const judged = offsiteTarget(parsed as Record<string, unknown>);
    return "target" in judged ? judged.target : null;
  } catch {
    return null;
  }
}
