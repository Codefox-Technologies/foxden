/**
 * The hand-over screen (PRD §7 step 10, §9.9), printed once an install is up:
 * every product's URL with a LIVE health probe, which product to sign in to
 * first (Admin's setup link, printed before anything else), HOW to sign in (Basic-Auth gate, the address made admin, a meeting bot
 * with no account yet), how to bring people in (Admin's directory, or Arctic's
 * onboarding when Arctic stands alone), every redirect URI to register,
 * yours vs ours (§4.8), the secrets unrecoverable if the box is lost, the backup schedule and whether it goes off-site, how to keep
 * it current, the one MCP command. With Admin in the install, what its console does (off-site copies, mail, Google,
 * Microsoft, automatic updates) is named by where it is in Admin, never by a command, and the redirect URIs are left
 * to the console's Connections dialog. `gatherHandover` reads through the ports; `renderHandover` is pure,
 * so the screen is asserted as text.
 */
import { probeReachable } from "../../adapters/health.ts";
import { effectiveValue, parseEnv } from "../../env/parse.ts";
import { loadManifest } from "../../manifest/load.ts";
import type { Manifest } from "../../manifest/schema.ts";
import type { FsPort } from "../../ports/fs.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { paint, symbol } from "../../term/render.ts";
import type { SettingsSummary } from "../../suite-record.ts";
import type { TlsMode } from "./ingress.ts";
import { INGRESS_DIR } from "./plan.ts";
import { OPERATOR_OVERRIDE } from "../../stack/compose.ts";
import { INTERNAL_ROOT_PATH } from "../../stack/internal-trust.ts";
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
   * emailed until `foxden email set`. Corsac's seeded `EMAIL_BACKEND=none` is the usual case. */
  mailOff?: boolean;
  /** Its `.env` names an Admin to sign in through (`CODEFOX_AUTH_ISSUER`): people reach it by way of Admin, so its
   * own first-admin link is not the way in and is not printed beside Admin's. */
  throughAdmin?: boolean;
  /** The address its mail goes out as (its `email.fromEnv`), when mail is on; absent otherwise. */
  sender?: string;
}

/** Codefox's own internal tool, never a customer's: named once here. */
const INTERNAL_TOOL = "pulse";

/** A setting key a customer's hand-over never names: the internal tool's. Admin's manifest mints a feed secret for
 * every product it can feed, the internal tool included, so that key lands in every Admin's `.env`; it is kept there
 * and simply not listed (launch test). */
export function internalToolKey(key: string): boolean {
  return new RegExp(`(^|_)${INTERNAL_TOOL.toUpperCase()}(_|$)`).test(key);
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
   * token, so it is shown on the hand-over screen and never stored or logged; absent when SSO is the door (Admin's is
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
  library: [
    { provider: "Google OAuth client", paths: [], standalone: ["/api/auth/google/callback"] },
    { provider: "Microsoft Entra app", paths: [], standalone: ["/api/auth/microsoft/callback"] },
  ],
};

/**
 * The addresses to register for one product, as full URLs, by provider. `withAdmin`: Admin is on the same box and
 * carries the product's sign-in, so the paths of the product's own door are left out. The hand-over screen and
 * `foxden domain --json` both read this, so the list is built once.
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

export const NO_SIGN_IN: SignIn = { basicAuthUser: null, adminEmail: null, adminEmailKey: null, sso: null };

export interface Handover {
  products: HandoverProduct[];
  elapsedMs: number;
  /** The shared settings after this install: what is on, and what is optional and off (suite-record.ts). */
  settings?: SettingsSummary;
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

function elapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** `35 1 * * *` → `01:35`; anything else is shown as given. */
/**
 * Where Admin's console does what an optional setting needs, for an install with Admin in it: the person is sent
 * there, never to a command line (product owner). A capability not named here keeps its own fix.
 */
const IN_ADMIN: Partial<Record<SettingsSummary["off"][number]["id"], string>> = {
  ai: "Admin, AI",
  email: "Admin, Server, Connections",
  google: "Admin, Server, Connections",
  microsoft: "Admin, Server, Connections",
};

/** The same settings for an install without Admin: what exists on this server, a command or the product's own page,
 * never an Admin address (launch test: a Corsac alone was sent to Admin's Server › Connections). A
 * capability not named here keeps its own fix. */
const WITHOUT_ADMIN: Partial<Record<SettingsSummary["off"][number]["id"], string>> = {
  ai: "AI runs only through Foxden Admin's gateway, which is not on this server; everything else works without it",
  email: "foxden email set: one sender address and one Resend key",
  calls: "connect the carrier from Cape's own Settings › Provider, which lists what is missing; its keys are set with foxden config set --product cape",
  google: "register the redirect URIs above, then set the client's ID and secret with foxden config set",
  microsoft: "register the redirect URIs above, then set the app's ID and secret with foxden config set",
};

/** What each product mails, for the "Mail is off" line: said in the product's own terms. */
const MAILS: Readonly<Record<string, string>> = {
  corsac: "signing requests and invitations",
  pampas: "form invitations, reminders and response receipts",
  communications: "password resets and new-conversation alerts to your staff",
  library: "share links and room invitations",
  fennec: "invitations and notifications",
  management: "invitations and sign-in links",
};
export function mailWords(id: string): string {
  return MAILS[id] ?? "invitations and notifications";
}

export { cronClock } from "../doctor/checks.ts";
import { cronClock } from "../doctor/checks.ts";

/** The screen, as lines. The caller prints the fox above it. */
export function renderHandover(caps: Capabilities, handover: Handover, host: string): string[] {
  const dim = (t: string) => paint(caps, t, "dim");
  const head = (t: string) => paint(caps, t, "heading");
  const ok = paint(caps, symbol(caps, "ok"), "ok");
  const warn = paint(caps, symbol(caps, "warn"), "warn");
  const arrow = caps.unicode ? "▲" : "^";
  const lines: string[] = [];
  // Admin is in this install: what its console does is pointed at there, and the command lines are for a box without it.
  const withAdmin = handover.products.some((p) => p.id === ADMIN_PRODUCT_ID);

  const n = handover.products.length;
  // "live on <host>" claims the PUBLIC host, so only when every probed URL
  // answered: a certificate that never issued is installed, not live.
  const verb = handover.products.some((p) => p.tls === false) ? "installed on" : "live on";
  lines.push(
    head(`${n === 1 ? "One product is" : `${n} products are`} ${verb} ${host}`) +
      dim(`   ${elapsed(handover.elapsedMs)}`),
  );
  lines.push("");

  // The one thing to do next, said first: Admin's setup link signs the owner in, and everything else (sign-in for the
  // team, mail, Google, Microsoft, the company's name) is a form in the console it opens.
  const front = handover.products.find((p) => p.id === ADMIN_PRODUCT_ID && p.signIn.setupUrl);
  if (front) {
    lines.push(`  ${head("Open this link to finish setting up:")}`);
    lines.push(`      ${paint(caps, front.signIn.setupUrl!, "accent")}`);
    lines.push(`      ${dim(`it signs you in${front.signIn.adminEmail ? ` as ${front.signIn.adminEmail}` : ""}, the owner`)}`);
    lines.push(`      ${dim("Keep it private: it works until someone has signed in another way (an email link, Google or Microsoft)")}`);
    lines.push(`      ${dim("foxden console link   prints it again")}`);
    lines.push("");
  }

  // Found adding Fennec and Library beside Culpeo (FL-44): the Owner who installed them was refused both, "no access
  // to Fennec yet", until they found Admin's button. Say where it is.
  const adminRow = handover.products.find((p) => p.id === ADMIN_PRODUCT_ID);
  if (adminRow && handover.joinedLater && handover.joinedLater.length > 0) {
    lines.push(`  ${head("Give the new products out:")} ${handover.joinedLater.join(", ")} joined an Admin installed before them`);
    lines.push(`      ${dim("Once its Owner has signed in, nobody can open them until they are given out: in Admin, People,")}`);
    lines.push(`      ${dim(`press Give Owners every product, or give each person their level there: ${adminRow.url}/people`)}`);
    lines.push("");
  }

  const pad = Math.max(...handover.products.map((p) => p.url.length));
  const namePad = Math.max(...handover.products.map((p) => p.name.length));
  for (const p of handover.products) {
    // "app healthy", not "healthy": LOOPBACK, not the URL beside it.
    const health =
      p.healthy === true
        ? paint(caps, "app healthy", "ok")
        : p.healthy === false
          ? paint(caps, "app not answering yet", "warn")
          : dim("(not probed)");
    // The verdict for the URL ON THIS ROW: a loopback-only verdict proved a
    // different URL (audit 16-HIGH 6). Claimed only when tested.
    const publicNote =
      p.tls === true
        ? paint(caps, ", url answered", "ok")
        : p.tls === false
          ? paint(caps, ", url not answering yet", "warn")
          : "";
    const first = p.id === ADMIN_PRODUCT_ID ? dim(front ? "; the link above opens it" : "; sign in here first") : "";
    lines.push(
      `  ${arrow} ${paint(caps, p.url.padEnd(pad), "url")}   ${p.name.padEnd(namePad)}   ${health}${publicNote}${first}`,
    );
  }
  lines.push("");

  // Separate from app health: they fail independently, and "app green, https
  // red" is the commonest first install (audit 16-HIGH 6).
  const probedTls = handover.products.filter((p) => p.tls !== null);
  if (probedTls.length > 0) {
    lines.push(`  ${head("Public URL (TLS):")}`);
    for (const p of probedTls) {
      lines.push(
        p.tls === true
          ? `      ${p.name.padEnd(namePad)}  ${ok} ${p.url} answered over https`
          : `      ${p.name.padEnd(namePad)}  ${warn} ${paint(caps, `${p.url} did not answer over https yet`, "warn")}`,
      );
    }
    if (probedTls.some((p) => p.tls === false) && handover.tlsMode === "internal") {
      // No Let's Encrypt on an internal CA: nothing is issuing, so "wait and reload" and ACME advice would mislead.
      lines.push(dim("      The stack is running; this is the name or the trust, not the app."));
      lines.push(dim("      Point each name at this box in your LAN's DNS (or the client's hosts file), and"));
      lines.push(dim("      install the ingress's root certificate on every client that opens it:"));
      lines.push(dim(`      → docker compose -f ${INGRESS_DIR}/docker-compose.yml exec caddy cat /data/caddy/pki/authorities/local/root.crt`));
      lines.push(dim("      → foxden doctor   re-checks it"));
    } else if (probedTls.some((p) => p.tls === false)) {
      const first = probedTls.find((p) => p.tls === false)!;
      lines.push(dim("      The stack is running. A certificate can take another minute after this wait; check again with:"));
      lines.push(dim(`      → curl -sI ${first.url}   answers once its certificate is in (or open it in a browser)`));
      lines.push(dim("      Still not answering after a few minutes: check the DNS record (*.your-domain) points at this box"));
      lines.push(dim("      and 80/443 reach it from the internet (a provider firewall in front of ufw blocks it silently);"));
      lines.push(dim("      → foxden logs caddy   shows the certificate error"));
    }
    lines.push("");
  }
  // Whatever the probe saw: on a private CA the apps call each other over https too, and until each trusts the root,
  // signing in to a product through Admin fails (the Corsac and Culpeo box tests). init's `ingress:trust`
  // step sets that up; this says where, so an operator who edits the file knows what it carries.
  if (handover.tlsMode === "internal") {
    lines.push(dim(`  The apps trust that root certificate: each app's ${OPERATOR_OVERRIDE} mounts ${INTERNAL_ROOT_PATH}`));
    lines.push(dim("  and maps the suite's hosts to this box. foxden restart and foxden update keep it; keep both lines if you edit it."));
    lines.push("");
  }

  // How to get IN: an Arctic-only install used to walk into an unmentioned
  // Basic-Auth prompt with no line naming the admin address (audit 11.16).
  const doors = handover.products.filter(
    (p) => p.signIn.basicAuthUser || p.signIn.adminEmail || p.signIn.sso || p.signIn.setupUrl || p.botIdentityPending,
  );
  if (doors.length > 0) {
    lines.push(`  ${head("First sign-in:")}`);
    for (const p of doors) {
      const label = p.name.padEnd(namePad);
      const s = p.signIn;
      if (s.basicAuthUser && s.madePassword) {
        lines.push(`      ${label}  the box's gate first: user ${s.basicAuthUser}, password ${paint(caps, s.madePassword, "accent")}`);
        lines.push(`      ${" ".repeat(namePad)}  ${dim("foxden made it and keeps only its hash; write it down now, it is not shown again")}`);
      } else if (s.basicAuthUser) {
        lines.push(
          `      ${label}  the box's gate first: user ${s.basicAuthUser}, ${dim("the password you set during install")}`,
        );
      }
      if (s.emailLink) {
        lines.push(`      ${label}  request an email sign-in link as ${s.adminEmail ?? "your administrator address"}`);
        lines.push(`      ${" ".repeat(namePad)}  complete that sign-in before inviting your team; the sender domain must be verified in Resend`);
      } else if (s.sso === "google") {
        lines.push(
          `      ${label}  ${s.basicAuthUser ? "then " : ""}Google sign-in${s.adminEmail ? ` as ${s.adminEmail}` : ""}${
            s.adminEmailKey ? dim(` (${s.adminEmailKey} in ${p.installDir}/.env)`) : ""
          }`,
        );
      } else if (s.adminEmail && p !== front && handover.products.some((q) => q.id === ADMIN_PRODUCT_ID)) {
        // With Admin alongside, the product waits for its first manager to sign in through Admin: until the owner has
        // opened it once, a member Admin let in meets "First boot" (soft-launch test). Say it as a step.
        lines.push(`      ${label}  open it once as ${s.adminEmail} before your team does: that first sign-in sets it up`);
      } else if (s.adminEmail && p !== front) {
        lines.push(
          `      ${label}  ${s.adminEmail} is the configured administrator address${
            s.adminEmailKey ? dim(` (${s.adminEmailKey} in ${p.installDir}/.env)`) : ""
          }`,
        );
      }
      // Signed in through Admin when Admin is alongside, so no link is printed there.
      if (s.setupLinkIn && !handover.products.some((q) => q.id === ADMIN_PRODUCT_ID)) {
        lines.push(
          `      ${" ".repeat(namePad)}  no sign-in provider: the one-time setup link is in ${paint(caps, s.setupLinkIn, "accent")} ${dim(`(in ${p.installDir})`)}`,
        );
      }
      // Admin's own link is the first thing on this screen; here it is named, not printed a second time.
      if (s.setupUrl && p === front) {
        lines.push(`      ${label}  ${s.emailLink || s.sso ? "or " : ""}the setup link above${s.emailLink || s.sso ? "" : `, as ${s.adminEmail ?? "the owner"}`}`);
      }
      // The password is the only door and nobody has an account yet: this link makes the first admin, and without
      // its token the form stays closed. Shown once, here; the token is also in the box's .env. Not for a product
      // that signs in through the Admin whose link opens this screen: one link, and the owner reaches it from Admin.
      if (s.setupUrl && p !== front && !(front && p.throughAdmin)) {
        lines.push(`      ${label}  create the first account: ${paint(caps, s.setupUrl, "accent")}`);
        lines.push(`      ${" ".repeat(namePad)}  ${dim(`keep it private; it is ${s.setupTokenKey} in the box's .env, and unused once someone can manage it; foxden console link prints it again`)}`);
      }
      // The install cannot open the bot's account (audit 11.11); until someone
      // does, the bot joins as a guest a host has to admit.
      if (p.botIdentityPending) {
        lines.push(`      ${label}  ${dim("assistant account optional: try guest access first; the host may need to admit it")}`);
        lines.push(`      ${" ".repeat(namePad)}  ${dim("if the meeting requires sign-in: foxden services bot-identity")}`);
      }
    }
    lines.push("");
  }

  // Installation and first-use readiness are separate. Never promise that the
  // first visitor becomes an administrator or that Basic Auth creates a user.
  const admin = handover.products.find((p) => p.id === ADMIN_PRODUCT_ID);
  const arctic = handover.products.find((p) => p.id === "recall");
  // What this product needs on the provider's side, given whether Admin carries its sign-in.
  const redirects = (p: HandoverProduct): string[] => {
    const uris = redirectUris(p.id, p.url, admin !== undefined);
    const rows = [
      { provider: "Google OAuth client", uris: uris.google },
      { provider: "Microsoft Entra app", uris: uris.microsoft },
    ].filter((r) => r.uris.length > 0);
    const pad = Math.max(...rows.map((r) => r.provider.length));
    return rows.flatMap((r) => r.uris.map((uri, i) => `      ${(i === 0 ? r.provider : "").padEnd(pad)}  ${uri}`));
  };
  if (admin) {
    lines.push(
      `  ${head("Import your people:")} open ${admin.url}/directory and sign in as your Microsoft 365 or Google Workspace admin`,
    );
    lines.push("");
  }
  if (arctic) {
    lines.push(
      `  ${head("Finish Arctic setup:")} ${arctic.url}/onboarding`,
    );
    lines.push(`      ${dim("use the configured administrator account; the server gate alone is shared access")}`);
    lines.push(`      ${dim("check sign-in and the meeting service, then verify your first transcript")}`);
    if (!admin) lines.push(`      ${dim("provider registration is administrator setup; calendar is optional for a pasted meeting link")}`);
    lines.push("");
  }

  // With Admin, the Connections dialog shows the addresses to register beside the client it sets up.
  const toRegister = withAdmin ? [] : handover.products.map((p) => ({ name: p.name, rows: redirects(p) })).filter((p) => p.rows.length > 0);
  if (toRegister.length > 0) {
    lines.push(`  ${head("Google and Microsoft:")} register these redirect URIs, for the providers you use`);
    for (const p of toRegister) lines.push(`    ${p.name}`, ...p.rows);
    lines.push("");
  }

  lines.push(`  ${head("Yours:")} the box, the domain, every database, every secret in each product's .env`);
  lines.push(`  ${head("Ours: ")} the container images, which each update replaces: change a setting in .env, never inside an image`);
  lines.push("");

  lines.push(`  ${warn} ${paint(caps, "These cannot be recovered if the box is lost. Escrow them today:", "warn")}`);
  for (const p of handover.products) {
    const keys = p.id === INTERNAL_TOOL ? p.generatedKeys : p.generatedKeys.filter((k) => !internalToolKey(k));
    if (keys.length > 0) {
      lines.push(`      ${p.name.padEnd(namePad)}  ${keys.join(", ")}  ${dim(`(${p.installDir}/.env, mode 0600)`)}`);
    }
    // One line per file: products that share one (a box installed before each had its own) are named on it together.
    const sharing = handover.products.filter((q) => q.backupPassphraseFile === p.backupPassphraseFile);
    if (sharing[0] !== p) continue;
    const whose = sharing.length === 1 ? "its backups" : `the backups of ${sharing.map((q) => q.name).join(", ")}`;
    lines.push(`      ${p.name.padEnd(namePad)}  ${p.backupPassphraseFile}  ${dim(`(the only key to ${whose})`)}`);
  }
  lines.push("");

  lines.push(`  ${head("Backups:")} nightly, encrypted`);
  for (const p of handover.products) {
    // Piped, because `config set` refuses BACKUP_RCLONE_REMOTE in argv: the name reads as a secret (an inline rclone
    // remote can carry an access key), and the old `set KEY <remote>` line ended every install on a refusal.
    const offsite = p.offsite
      ? `${ok} off-site to ${p.offsite}`
      : withAdmin
        ? `${warn} ${paint(caps, "Off-site copy: not set up. ", "warn")}${dim("Admin, Server, Backups.")}`
        : `${warn} ${paint(caps, "no off-site target: ", "warn")}${dim(`printf '%s' '<remote>' | foxden config set BACKUP_RCLONE_REMOTE --stdin --product ${p.id}`)}`;
    lines.push(`      ${p.name.padEnd(namePad)}  ${cronClock(p.backupCron)}   ${offsite}`);
  }
  // The first nightly backup has not run yet, and `--verify` alone refused a fresh install ("no local dump").
  lines.push(`      ${dim("prove one restores:")} foxden backup --now, then foxden backup --verify`);
  lines.push("");

  // Said by name: Corsac then shows a signing request as "Not emailed", so nobody mistakes silence for delivery.
  const silent = handover.products.filter((p) => p.mailOff);
  if (silent.length > 0) {
    lines.push(`  ${warn} ${head("Mail is off:")} ${silent.map((p) => p.name).join(", ")} will not email anything yet`);
    if (silent.length === 1) {
      lines.push(`      ${dim(`${mailWords(silent[0]!.id)} are shared as links instead; one address and a Resend key switch it on`)}`);
    } else {
      for (const p of silent) lines.push(`      ${dim(`${p.name}: ${mailWords(p.id)} are shared as links instead`)}`);
      lines.push(`      ${dim("one address and a Resend key switch it on")}`);
    }
    lines.push(`      ${dim("→")} ${withAdmin ? "Admin, Server, Connections" : "foxden email set"}`);
    lines.push("");
  }

  // On for a new install (product owner), and said by name with the way to stop it: an update restarts
  // the product. A box from before keeps its choice, so one that is off is still offered the switch.
  // A product that rolls only by hand (Cape) is never offered the automatic switch, which could not arm for it.
  const manual = handover.products.filter((p) => loadManifest(p.id).updater?.manualOnly === true);
  const updated = handover.products.filter((p) => loadManifest(p.id).updater && !manual.includes(p));
  const auto = updated.filter((p) => p.autoUpdate);
  if (auto.length > 0) {
    lines.push(`  ${head("Updates:")} automatic for ${auto.map((p) => p.name).join(", ")}   ${dim("(each new build, snapshot first, rolled back if unhealthy)")}`);
    lines.push(`      ${dim("stop them:")} foxden update --auto off`);
  }
  // Named, like the line above: on a box where the others update themselves, a bare "keep it current" read as being
  // about all of them, when it is only the ones still off (Arctic, whose switch a new install leaves to its admin).
  const off = updated.filter((p) => !p.autoUpdate).map((p) => p.name).join(", ");
  if (auto.length < updated.length) {
    lines.push(
      withAdmin
        ? `  ${head("Updates:")} off for ${off}   turn them on: Admin, Server, Products, "Updates itself"   ${dim("(each new build, snapshot first, rolled back if unhealthy)")}`
        : `  ${head("Updates:")} off for ${off}   turn them on: foxden update --auto on   ${dim("(each new build, snapshot first, rolled back if unhealthy)")}`,
    );
  }
  if (manual.length > 0) {
    lines.push(`  ${head("Updates:")} ${manual.map((p) => p.name).join(", ")} only when you run foxden update   ${dim("(never by itself: an unattended roll would cut live calls)")}`);
  }
  if (updated.length > 0 || manual.length > 0) lines.push("");

  if (handover.settings && (handover.settings.on.length > 0 || handover.settings.off.length > 0)) {
    const { on, off } = handover.settings;
    // "Ready" for AI means wired to Admin's gateway: the vendor key is set in Admin's console, where no .env shows it,
    // so a bare "Set: AI" read as working AI on a box with no key anywhere (FL-55). Say what is set, and what is left.
    const wiredAi = on.includes("AI");
    const set = on.filter((label) => label !== "AI");
    // "Set: Email" said nothing a person could check: name the address the mail goes out as.
    const senders = [...new Set(handover.products.flatMap((p) => (p.sender ? [p.sender] : [])))];
    const said = set.map((label) => (label === "Email" && senders.length > 0 ? `Email, sent as ${senders.join(" and ")}` : label));
    if (said.length > 0) lines.push(`  ${head("Set:")} ${said.join("; ")}`);
    if (wiredAi) lines.push(`  ${head("AI:")} connected through Admin   ${dim("it answers once a vendor key is added under AI providers on Admin's AI page")}`);
    // With Admin, the ones done in the same place share a line: "Email, Google, Microsoft   Admin, Server, Connections".
    const byFix = new Map<string, string[]>();
    for (const o of off) {
      const fix = (withAdmin ? IN_ADMIN[o.id] : WITHOUT_ADMIN[o.id]) || o.fix;
      byFix.set(fix, [...(byFix.get(fix) ?? []), o.label]);
    }
    for (const [fix, labels] of byFix) lines.push(`  ${head("Optional, off:")} ${labels.join(", ")}   ${dim(fix)}`);
    lines.push("");
  }

  // Run where the person's agent runs, which is their own machine far more often than the box; there `foxden mcp`
  // cannot read Admin's .env, so the address is named.
  lines.push(
    admin
      ? `  ${head("Connect Claude:")} foxden mcp install --origin ${admin.url} --client claude-code   ${dim("(on the computer you use Claude on; the foxden gateway: one sign-in for every app)")}`
      : `  ${head("Connect Claude:")} ${dim("agents connect through Foxden Admin's gateway, which is not on this server")}`,
  );
  return lines;
}
