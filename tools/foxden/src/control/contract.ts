/**
 * The control service's wire contract, as constants.
 *
 * Codefox Admin's console changes server settings by asking a small service on the box, over a unix socket, to run
 * this same binary's commands from a fixed list. The names below are that list. Admin's client is written against
 * them, so a name is never renamed or removed: `GET /v1/info` lists what this version offers, and a client hides the
 * rest.
 */

/** Where the service listens. A directory of its own, so Admin's stack can mount it (read-only) and nothing else. */
export const CONTROL_RUN_DIR = "/run/foxden";
export const CONTROL_SOCKET_PATH = `${CONTROL_RUN_DIR}/control.sock`;

/** The control key: 64 hex characters (32 random bytes), 0600. The HMAC key is those characters as written. */
export const CONTROL_KEY_PATH = "/etc/foxden/control.key";
export const CONTROL_KEY_SHAPE = /^[0-9a-f]{64}$/;

/** One JSON line per request, on the host, where Admin's container cannot reach it. */
export const CONTROL_LOG_DIR = "/var/log/foxden";
export const CONTROL_LOG_PATH = `${CONTROL_LOG_DIR}/control.jsonl`;

/** The config home the service's commands run with: its own, so a connection or a sign-in root saved on the box
 * never aims a command the web asked for at another server. */
export const CONTROL_CONFIG_HOME = "/var/lib/foxden/control";

/** The two keys Admin's `.env` is given when the console is on. */
export const ADMIN_SOCKET_KEY = "FOXDEN_CONTROL_SOCKET";
export const ADMIN_KEY_KEY = "FOXDEN_CONTROL_KEY";
/** `off` in Admin's `.env` stops the service where it is Admin's own container (`control/entrypoint.sh`). */
export const ADMIN_SWITCH_KEY = "FOXDEN_CONTROL";
/** The image of that container: an Admin whose compose file names it brings the service itself. */
export const CONTROL_IMAGE = "codefox-control";

/** The systemd unit that runs `foxden console serve`. */
export const CONTROL_UNIT = "foxden-control.service";
export const CONTROL_UNIT_PATH = `/etc/systemd/system/${CONTROL_UNIT}`;

export const READS = ["status", "doctor", "suite", "backups", "links", "services", "config", "updates", "installable", "redirects"] as const;
export type ReadName = (typeof READS)[number];

export const OPS = [
  "suite-set",
  "email-set",
  "domain-set",
  "link-set",
  "config-set",
  "config-unset",
  "restart",
  "update",
  "update-auto",
  "backup-run",
  "people-to-admin",
  "backup-offsite-set",
  "backup-offsite-clear",
  "product-add",
  "captcha-set",
  "captcha-clear",
] as const;
export type OpName = (typeof OPS)[number];

/** A request's clock may be this far from the box's, either way. */
export const MAX_SKEW_SECONDS = 60;
/** A nonce is remembered this long: longer than the skew allows a request to live. */
export const NONCE_TTL_SECONDS = 120;
/** A finished job is kept this long (the contract promises at least an hour). */
export const JOB_TTL_MS = 2 * 60 * 60_000;
/** The largest request body read: every body is a small JSON object. */
export const MAX_BODY_BYTES = 64 * 1024;

export interface ControlRequest {
  method: string;
  /** The path as sent, query string included: it is what the signature covers. */
  path: string;
  /** Header names in lower case. */
  headers: Readonly<Record<string, string | undefined>>;
  body: string;
}

export interface ControlResponse {
  status: number;
  body: Record<string, unknown>;
}
