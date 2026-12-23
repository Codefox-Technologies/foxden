/**
 * The keys that are never set from the web, whatever the product's contract says about them.
 *
 * Admin's app holds the control key, so whoever takes over Admin can ask for anything this service offers. These are
 * the settings that would turn that into more than a changed setting: the service's own way in, what signs every
 * session, the database's address and password, the box key every link secret derives from, the updater (which holds
 * Docker), where images are pulled from and which build runs, where the backup passphrase lives, where the off-site copies are sent, the
 * folders and the database server the box's own scripts work on, who the products believe about a sign-in, the addresses
 * keys and data are sent to, what may reach the private network, and the few values the box runs as shell. Each stays a thing an operator sets on the box, with the CLI.
 *
 * A rule here is a name or a shape of name, never a list per product: a product that gains a `*_CMD` key tomorrow
 * is covered the day it does. Pure.
 */
import type { Manifest } from "../manifest/schema.ts";
import { ADMIN_KEY_KEY, ADMIN_SOCKET_KEY } from "./contract.ts";

interface Rule {
  test: (key: string, manifest: Manifest | null) => boolean;
  why: string;
}

const RULES: readonly Rule[] = [
  { test: (k) => k === ADMIN_SOCKET_KEY || k === ADMIN_KEY_KEY, why: "it is how Admin reaches this service" },
  { test: (k) => /(^|_)(APP|AUTH|SESSION)_SECRET$/.test(k), why: "it signs every session and wraps the keys kept at rest" },
  {
    test: (k) => k.includes("DATABASE_URL") || k.startsWith("POSTGRES_") || k.endsWith("_PASSWORD"),
    why: "it is a database's or a store's address or password",
  },
  { test: (k) => k === "CODEFOX_BOX_KEY", why: "every link between products is derived from it" },
  {
    test: (k, m) => k.endsWith("UPDATER_SECRET") || (m?.updater !== undefined && k === m.updater.secretEnv),
    why: "it drives the updater, which controls Docker on the box",
  },
  {
    test: (k, m) => /(^|_)REGISTRY(_|$)/.test(k) || (m !== null && (k === m.images.registryEnv || k.startsWith(`${m.images.registryEnv}_`))),
    why: "it decides where the box pulls its images from, and with which credentials",
  },
  {
    test: (k) => k === "TAG" || k === "COMPOSE_FILE" || k === "COMPOSE_PROFILES" || k === "STACK_NAME",
    why: "it decides which build and which stack files the box runs",
  },
  { test: (k) => k.includes("PASSPHRASE"), why: "it is where the backup passphrase lives" },
  { test: (k) => /(^|_)REMOTE$/.test(k), why: "it decides where a copy of the box's backups and recordings is sent" },
  { test: (k) => /_(CMD|COMMAND)$/.test(k), why: "its value is run as a shell command on the box" },
  {
    test: (k) => k === "BOX_POSTGRES" || k === "BACKUP_FILES_SOURCE" || /_BUCKET$/.test(k) || /_(DIR|PATH)$/.test(k),
    why: "the box's own scripts and containers read it as the server, the bucket or the folder to work on",
  },
  {
    // Not where Corsac may be embedded: that opens a frame, and trusts nobody.
    test: (k) => k === "CODEFOX_APEX" || k === "CODEFOX_OAUTH_RELAY" || (/_(ISSUER|JWKS_URI|ORIGINS?)$/.test(k) && k !== "EMBED_ALLOWED_ORIGINS"),
    why: "it decides which addresses the products trust for sign-in and for each other",
  },
  {
    // A brand's pictures are only drawn, and SMTP_URL is a mail server typed whole, with its own sign-in.
    test: (k) => /_(URLS?|ENDPOINT|HOST)$/.test(k) && !/^BRAND_/.test(k) && k !== "SMTP_URL",
    why: "it decides where keys, files or people's data are sent",
  },
  { test: (k) => /_(PRIVATE_TARGETS|EGRESS_ALLOW|EGRESS_DENY)$/.test(k), why: "it decides what may be reached inside the private network" },
];

/** Why `key` is not set (or unset) from the web, or null when it may be. The sentence names the CLI as the way. */
export function webRefusal(manifest: Manifest | null, key: string, cli: string): string | null {
  const rule = RULES.find((r) => r.test(key, manifest));
  if (rule === undefined) return null;
  return `${key} is not set from the web: ${rule.why}. It is set with the CLI on the box.\n  → ${cli}`;
}

/** Whether a key may be changed from the web: what the `config` read says beside each key. */
export function webSettable(manifest: Manifest | null, key: string): boolean {
  return !RULES.some((r) => r.test(key, manifest));
}

/**
 * Why `value` is not taken from the web, or null. The box's scripts read a product's `.env`, and a shell that counts
 * with a value runs what is written in it as a command: no setting typed on a screen is ever written that way.
 */
export function webValueRefusal(key: string, value: string, cli: string): string | null {
  if (!/`|\$[({]/.test(value)) return null;
  return `${key} holds a backtick, "$(" or "\${", which a shell on the box could run. Type it without, or set it with the CLI on the box.\n  → ${cli}`;
}
