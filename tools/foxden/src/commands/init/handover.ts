/**
 * What an install ends with: each app's address and whether it answers, how the owner gets in, and what only this
 * server knows. `gatherHandover` reads it through the ports; `screens.ts` says it, and `--json` prints it as it is.
 */
import { probeReachable } from "../../adapters/health.ts";
import { effectiveValue, parseEnv } from "../../env/parse.ts";
import { loadManifest } from "../../manifest/load.ts";
import type { Manifest } from "../../manifest/schema.ts";
import type { FsPort } from "../../ports/fs.ts";
import type { TlsMode } from "./ingress.ts";
import { ADMIN_PRODUCT_ID } from "./select-products.ts";

const HEALTH_TIMEOUT_MS = 3_000;
/** Longer than loopback on purpose: the first request to a fresh site triggers
 * Caddy's ACME order. Worst case `products × 10s`, after the install is done. */
const PUBLIC_TIMEOUT_MS = 10_000;
/** How long the hand-over gives certificates before judging an address (launch test: on a full suite all
 * six read "did NOT answer" when asked once, and each had a valid certificate a minute later), and how often it asks. */
export const TLS_WAIT_MS = 90_000;
const TLS_RETRY_MS = 5_000;

/** Asks every address at once, again every few seconds, until each answers over https or `waitMs` has passed (`waitMs`
 * 0: once). `onProgress` hears how many answer after each round. The rounds are counted as well as timed, so a sleep
 * that returns at once (a test) still ends. */
export async function waitForTls(
  fetchImpl: typeof fetch,
  urls: readonly string[],
  o: { waitMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number; onProgress?: (answered: number, total: number) => void } = {},
): Promise<boolean[]> {
  const waitMs = o.waitMs ?? 0;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const answered = urls.map(() => false);
  const started = now();
  const rounds = 1 + Math.ceil(waitMs / TLS_RETRY_MS);
  for (let round = 1; ; round++) {
    await Promise.all(urls.map(async (url, i) => {
      if (!answered[i]) answered[i] = await probeReachable(fetchImpl, url, PUBLIC_TIMEOUT_MS);
    }));
    o.onProgress?.(answered.filter(Boolean).length, urls.length);
    if (answered.every(Boolean) || round >= rounds || now() - started >= waitMs) return answered;
    await sleep(TLS_RETRY_MS);
  }
}

export interface HandoverProduct {
  id: string;
  name: string;
  url: string;
  installDir: string;
  /** hex32 secret NAMES this install generated: never their values. */
  generatedKeys: string[];
  backupCron: string;
  /** The only key to this product's backups. */
  backupPassphraseFile: string;
  /** `BACKUP_RCLONE_REMOTE` from the box's `.env`, or null when unset. */
  offsite: string | null;
  /** Live probe of the LOOPBACK health endpoint: the app, not the front door
   * (null = not probed). */
  healthy: boolean | null;
  /** Live probe of the PUBLIC https:// URL. Separate from `healthy` (loopback,
   * behind Caddy) because a failed ACME issuance is fully healthy on loopback
   * and serves nothing on https: one number for both told customers their site
   * was up (audit 16-HIGH 6). null = not probed. */
  tls: boolean | null;
  /** First sign-in (audit 11.16); assembled in apply.ts, never re-read here. */
  signIn: SignIn;
  /** A declared `bot-identity` service with no account yet (audit 11.11):
   * nothing else says the bot needs one, so a green finish looks finished. */
  botIdentityPending: boolean;
  /** Its `.env` has automatic updates on (`UPDATER_AUTO_UPDATE=1`): what a new install is given, and what a box
   * from before has only when its operator ran `foxden update --auto on`. */
  autoUpdate?: boolean;
  /** This product sends mail and has none switched on (no key, or its backend still `none`): nothing it makes is
   * emailed until `foxden settings email`. Corsac's seeded `EMAIL_BACKEND=none` is the usual case. */
  mailOff?: boolean;
  /** Its `.env` names an Admin to sign in through (`CODEFOX_AUTH_ISSUER`): people reach it by way of Admin, so its
   * own first-admin link is not the way in and is not printed beside Admin's. */
  throughAdmin?: boolean;
  /** The address its mail goes out as (its `email.fromEnv`), when mail is on; absent otherwise. */
  sender?: string;
}

/** First-sign-in facts for one product. All nullable: Pampas has no admin of
 * its own, and only Arctic ships the interim Basic-Auth gate. */
export interface SignIn {
  /** The Basic-Auth gate's username. A password the operator typed is NEVER printed. */
  basicAuthUser: string | null;
  /** The gate password foxden made because the operator pressed Enter (`generate`): nobody else knows it and only
   * its hash is kept, so this screen is the one place it is shown, once. Absent for a typed one. */
  madePassword?: string;
  /** The address written in as first admin. */
  adminEmail: string | null;
  /** The `.env` key it went to, so the operator can extend the list. */
  adminEmailKey: string | null;
  /** The app's own door: "google" = Google sign-in only; null = none to describe. */
  sso: "google" | null;
  /** Email delivery was supplied to Admin for its first sign-in. */
  emailLink?: boolean;
  /** Where the first owner's one-time setup link is, when the password is the only door (`migrate.printsSetupLink`). */
  setupLinkIn?: string;
  /** The full link that creates the first admin (`manifest.setupLink`), or, for Admin, signs the owner in. Holds the
   * token, so it is shown at the end of the install and never stored or logged; absent when SSO is the door (Admin's is
   * shown either way) or the `.env` has no token. */
  setupUrl?: string;
  /** The `.env` key that holds that link's token (`manifest.setupLink.tokenKey`), named beside the link. */
  setupTokenKey?: string;
  /** Set by `signInFor`: the password is the only door (or this is Admin, whose link is always the way in), so the
   * manifest's `setupLink` applies. */
  wantsSetupUrl?: boolean;
}

/**
 * Every OAuth redirect path in the suite, per product and provider: the operator's one Google client and one Entra
 * app carry them all. `standalone` paths are a product's own sign-in door, which goes dark once Admin is in the same
 * install; `paths` stay either way (Admin's own, and the mail and calendar connections every person makes).
 *
 * The one list: `redirect-paths.test.ts` holds it to each product's real routes. Culpeo and Cape have no entry: they
 * sign in through Admin or by password. Pulse is Codefox's own, so it is not listed.
 */
export const REDIRECT_PATHS: Record<
  string,
  ReadonlyArray<{ provider: "Google OAuth client" | "Microsoft Entra app"; paths: readonly string[]; standalone?: readonly string[] }>
> = {
  management: [
    { provider: "Google OAuth client", paths: ["/api/auth/google/callback", "/api/directory/google/callback"] },
    { provider: "Microsoft Entra app", paths: ["/api/auth/entra/callback", "/api/directory/entra/callback"] },
  ],
  fennec: [
    { provider: "Google OAuth client", paths: ["/api/integrations/google/callback"] },
    { provider: "Microsoft Entra app", paths: ["/api/integrations/microsoft/callback"], standalone: ["/api/auth/entra/callback"] },
  ],
  // One calendar callback serves both providers; the provider rides in the signed state.
  recall: [
    { provider: "Google OAuth client", paths: ["/api/calendar/callback"], standalone: ["/api/auth/callback/google"] },
    { provider: "Microsoft Entra app", paths: ["/api/calendar/callback"], standalone: ["/api/auth/microsoft/callback"] },
  ],
  corsac: [
    { provider: "Google OAuth client", paths: [], standalone: ["/api/auth/google/callback"] },
    { provider: "Microsoft Entra app", paths: [], standalone: ["/api/auth/microsoft/callback"] },
  ],
  pampas: [
    { provider: "Google OAuth client", paths: [], standalone: ["/api/auth/google/callback"] },
    { provider: "Microsoft Entra app", paths: [], standalone: ["/api/auth/microsoft/callback"] },
  ],
  sechura: [{ provider: "Google OAuth client", paths: [], standalone: ["/api/auth/google/callback"] }],
  growth: [
    { provider: "Google OAuth client", paths: [], standalone: ["/api/outbound/connect/google/callback"] },
    { provider: "Microsoft Entra app", paths: [], standalone: ["/api/outbound/connect/microsoft/callback"] },
  ],
  library: [
    { provider: "Google OAuth client", paths: [], standalone: ["/api/auth/google/callback"] },
    { provider: "Microsoft Entra app", paths: [], standalone: ["/api/auth/microsoft/callback"] },
  ],
};

/**
 * The addresses to register for one product, as full URLs, by provider. `withAdmin`: Admin is on the same box and
 * carries the product's sign-in, so the paths of the product's own door are left out. `foxden env` and
 * `foxden settings domain --json` both read this, so the list is built once.
 */
export function redirectUris(id: string, url: string, withAdmin: boolean): { google: string[]; microsoft: string[] } {
  const origin = url.replace(/\/+$/, "");
  const of = (provider: "Google OAuth client" | "Microsoft Entra app"): string[] =>
    (REDIRECT_PATHS[id] ?? [])
      .filter((r) => r.provider === provider)
      .flatMap((r) => [...(withAdmin ? [] : (r.standalone ?? [])), ...r.paths])
      .map((path) => `${origin}${path}`);
  return { google: of("Google OAuth client"), microsoft: of("Microsoft Entra app") };
}

const NO_SIGN_IN: SignIn = { basicAuthUser: null, adminEmail: null, adminEmailKey: null, sso: null };

export interface Handover {
  products: HandoverProduct[];
  elapsedMs: number;
  /** The ingress's certificate policy: an internal CA has no ACME to wait for, so it gets its own advice. */
  tlsMode?: TlsMode;
  /** Products this run added beside an Admin that was already installed. Admin gives its Owner the products there at
   * the first sign-in, once, so these are nobody's until an Owner gives them out in People. */
  joinedLater?: string[];
}

export interface HandoverInput {
  products: ReadonlyArray<{
    id: string;
    name: string;
    url: string;
    installDir: string;
    generatedKeys: string[];
    backupPassphraseFile: string;
    /** Optional so an answerless caller compiles; absent = say nothing. */
    signIn?: SignIn;
  }>;
  fs: FsPort;
  fetchImpl: typeof fetch;
  elapsedMs: number;
  /** Skip the health probes (a --json caller wanting facts fast). */
  probe?: boolean;
  /** How long an address that does not answer over https yet is asked again (`waitForTls`); 0 or absent asks once. */
  tlsWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Hears the wait's progress, to show it. */
  onTlsWait?: (answered: number, total: number) => void;
}

/** The `.env` as a map; absent or unreadable gives {}: this screen must always
 * print. Values stay raw-but-trimmed, not `effectiveValue`'s reading: this
 * screen reports what the run just wrote, and a comment-only line here means
 * "init left the example's hint", not "unset". */
async function readEnv(fs: FsPort, installDir: string): Promise<Record<string, string>> {
  try {
    const path = `${installDir}/.env`;
    if (!(await fs.exists(path))) return {};
    const lines = parseEnv(await fs.readFile(path));
    return Object.fromEntries(lines.flatMap((l) => (l.kind === "kv" ? [[l.key, l.value.trim()]] : [])));
  } catch {
    return {};
  }
}

/** The first-admin link, when this install wants one (`signInFor` marks it) and the box's `.env` holds the token. */
function withSetupUrl(
  signIn: SignIn,
  link: { tokenKey: string; path: string } | undefined,
  url: string,
  env: Record<string, string>,
): SignIn {
  const token = link ? env[link.tokenKey] : undefined;
  if (!link || !signIn.wantsSetupUrl || !token) return signIn;
  return { ...signIn, setupUrl: `${url}${link.path}${token}`, setupTokenKey: link.tokenKey };
}

/** The first-admin link for one product, read from the `.env` the run just wrote; null when the install does not want
 * one (a sign-in provider is the door) or the token is missing. The single-Arctic hand-over prints it. */
export async function setupUrlOnBox(
  fs: FsPort,
  manifest: Manifest,
  signIn: SignIn,
  url: string,
  installDir: string,
): Promise<string | null> {
  return withSetupUrl(signIn, manifest.setupLink, url, await readEnv(fs, installDir)).setupUrl ?? null;
}

/** The address a first-boot row (`initialOnly`) names, kept only where the box's `.env` holds it: init seeds such a row
 * into a fresh `.env` only, so a re-run over an install from before it named none, and saying it did would send the
 * owner to a sign-in the product does not know. */
function ownerOnBox(signIn: SignIn, manifest: Manifest, env: Record<string, string>): SignIn {
  const row = manifest.env.find((r) => r.key === signIn.adminEmailKey);
  if (row?.kind !== "derived" || !row.initialOnly || !signIn.adminEmail) return signIn;
  return effectiveValue(env[row.key] ?? "") === signIn.adminEmail ? signIn : { ...signIn, adminEmail: null, adminEmailKey: null };
}

/** A declared bot-identity service nobody set up. "Unconfigured" = none of the
 * sovereignty matrix's operator-supplied keys has a value: no second list. */
function botIdentityPending(manifest: Manifest, env: Record<string, string>): boolean {
  const service = (manifest.services ?? []).find((s) => s.id === "bot-identity");
  const keys = service?.sovereignty.operatorSupplied?.envKeys;
  if (!keys || keys.length === 0) return false;
  return keys.every((key) => (env[key] ?? "") === "");
}

/** Mail is off for a product that has a place for it: its Resend key is blank, or its backend switch is not `resend`
 * (an `smtp` box set that by hand and is left alone). A product with no mail of its own is never told off. */
export function mailOff(manifest: Manifest, env: Record<string, string>): boolean {
  const email = manifest.email;
  if (!email?.used || email.resendApiKeyEnv === undefined) return false;
  const backend = email.backendEnv === undefined ? null : (env[email.backendEnv] ?? "none") || "none";
  if (backend === "smtp") return false;
  return (env[email.resendApiKeyEnv] ?? "") === "" || (backend !== null && backend !== "resend");
}

/** The address a product with mail switched on sends as, or null. */
function senderOf(manifest: Manifest, env: Record<string, string>): string | null {
  const key = manifest.email?.fromEnv;
  if (key === undefined || mailOff(manifest, env)) return null;
  return effectiveValue(env[key] ?? "").trim() || null;
}

export async function gatherHandover(input: HandoverInput): Promise<Handover> {
  const products: HandoverProduct[] = [];
  const probing = input.probe !== false;
  // Every product at once: loopback health, then each public address with a fair wait for its certificate. Never
  // gates the install: a red row is a next step, the certificate usually arrives on its own.
  const healthy = probing
    ? await Promise.all(input.products.map((p) => probeReachable(input.fetchImpl, loadManifest(p.id).health.url, HEALTH_TIMEOUT_MS)))
    : [];
  const tls = probing
    ? await waitForTls(input.fetchImpl, input.products.map((p) => p.url), {
        ...(input.tlsWaitMs !== undefined ? { waitMs: input.tlsWaitMs } : {}),
        ...(input.sleep ? { sleep: input.sleep } : {}),
        ...(input.onTlsWait ? { onProgress: input.onTlsWait } : {}),
      })
    : [];
  for (const [i, p] of input.products.entries()) {
    const manifest = loadManifest(p.id);
    const env = await readEnv(input.fs, p.installDir);
    products.push({
      id: p.id,
      name: p.name,
      url: p.url,
      installDir: p.installDir,
      generatedKeys: p.generatedKeys,
      backupCron: manifest.backup.cron,
      backupPassphraseFile: p.backupPassphraseFile,
      offsite: env.BACKUP_RCLONE_REMOTE || null,
      signIn: withSetupUrl(ownerOnBox(p.signIn ?? NO_SIGN_IN, manifest, env), manifest.setupLink, p.url, env),
      botIdentityPending: botIdentityPending(manifest, env),
      mailOff: mailOff(manifest, env),
      throughAdmin: p.id !== ADMIN_PRODUCT_ID && effectiveValue(env.CODEFOX_AUTH_ISSUER ?? "").trim() !== "",
      autoUpdate: effectiveValue(env.UPDATER_AUTO_UPDATE ?? "") === "1",
      ...(senderOf(manifest, env) ? { sender: senderOf(manifest, env)! } : {}),
      healthy: probing ? healthy[i]! : null,
      tls: probing ? tls[i]! : null,
    });
  }
  return { products, elapsedMs: input.elapsedMs };
}
