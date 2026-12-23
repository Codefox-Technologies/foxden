/**
 * `foxden settings domain`: the address the box's products are served at, and moving them to yours.
 *
 * A rented box starts on a free `<name>.hosted.codefox.ai` address;
 * `domain set <yours>` is the step after. Re-running `init --domain` was the documented route, and it re-asked every
 * question, left Admin's pairing origins on the old address (they are written only where unset), and re-pointed the
 * Caddy sites of products outside its selection without touching their `.env` (onboarding audit F10). This command
 * moves the whole box at once, and nothing else:
 *
 *   1. checks each product's new host already resolves to the box: and when one does not, says the one wildcard record to make;
 *   2. rewrites, in every installed product's `.env`, the keys derived from the domain and every address that names
 *      a host the box is leaving: the Admin pairing, the other products' origins, the link and webhook URLs (an
 *      address the operator pointed somewhere else is left alone);
 *   3. rewrites the shared Caddy ingress for the new hosts (Caddy fetches their certificates itself), with each old
 *      host kept as a redirect to the same path on the new one, and Arctic's calendar-sync tick, which names its
 *      own URL;
 *   4. recreates each product on its new `.env`;
 *   5. gives Admin each product's new sign-in return address. Admin keeps those in its database and never changes
 *      one because a `.env` did (`products/admin/apps/auth/src/modules/oidc/clients.ts`): this move is the
 *      operator's deliberate act, so it runs Admin's own registration script, and the old address stops being
 *      accepted;
 *   6. lists what only the operator can change: the sign-in redirect URIs at Google and Microsoft.
 *
 * Every side effect crosses the runner or the box's `FsPort`, as argv.
 */
import { plainName } from "../catalog.ts";
import { resolveA } from "../adapters/dns.ts";
import { recordRows } from "./dns-records.ts";
import { effectiveValue, readEnvValues } from "../env/parse.ts";
import { seedEnv, type SeedOp } from "../env/seed.ts";
import { loadManifest, MANIFEST_IDS } from "../manifest/load.ts";
import type { Manifest } from "../manifest/schema.ts";
import { publicOriginKey } from "../manifest/keys.ts";
import type { FsPort } from "../ports/fs.ts";
import { QUICK_TIMEOUT_MS, type CommandRunner } from "../ports/runner.ts";
import { productOrRefuse } from "../product.ts";
import { composeBaseArgv, presentComposeFiles, productCompose } from "../stack/compose.ts";
import { APP_SERVICE } from "../stack/postgres.ts";
import { clackAsk, confirmGate } from "../term/ask.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, help, note } from "../term/json.ts";
import { MUTE_LADDER, ladder } from "../term/ladder.ts";
import { motion } from "../term/motion.ts";
import { columns, paint } from "../term/render.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import type { OperateDeps } from "./deps.ts";
import { installedManifest } from "../stack/ingress-topology.ts";
import { CADDY_IMAGE } from "../stack/images.ts";
import { redirectUris } from "./init/handover.ts";
import { arcticGate, savedRedirects, savedTlsMode, type IngressRedirect } from "./init/ingress.ts";
import { INGRESS_DIR, ingressCaddyfile, ingressSiteFor, productHost } from "./init/plan.ts";
import { validateDomain } from "./init/steps.ts";
import { readInstallRecord } from "../install-record.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { locateInstall, manifestAt } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { repairCronConf } from "./update-stack.ts";

const USAGE = [
  "foxden settings domain: usage: foxden settings domain [<domain>] [--dry-run] [--yes]",
  "",
  "Moves every app on this server to your own domain, or says at which address each one is now.",
  "",
  "  foxden settings domain                the address of each app",
  "  foxden settings domain example.com    move them all; --dry-run shows what would change",
  "",
  "First make one DNS record where you bought the domain: type A, name *, and this server's IP address as the value. It covers every app, now and later. The old addresses go on working: each sends people to the same page on the new one, for as long as its own DNS points here.",
  "",
  "Options",
  "  --skip-dns-check                      move before the record works; the certificates follow when it does",
  "  --no-redirect                         stop the old addresses sending people on",
  "  --json                                the addresses as data, with the ones to register at Google and Microsoft",
  "",
  "The domain the server already has, given again, tells Admin every sign-in address again.",
].join("\n");

const ADMIN = "management";
/** Admin's registration script, as its image lays it out (the image's working directory is the repository root). */
const REGISTER_SCRIPT = "apps/auth/scripts/provision-oauth-client.mjs";
const HOSTED_SUFFIX = ".hosted.codefox.ai";

export interface DomainDeps extends OperateDeps {
  /** A records for a name; this machine's resolver by default. */
  resolve?: (name: string) => Promise<string[] | null>;
  /** Test seam: the terminal the ladder draws on. */
  write?: (s: string) => void;
}

/** One installed product: its manifest and what its `.env` holds now. */
export interface Installed {
  manifest: Manifest;
  env: ReadonlyMap<string, string>;
}

/** The products with an `.env` on the box, wherever each really is (`locateInstall`). `init`'s shared-ingress union
 * (apply.ts) still reads `installDir` alone.
 * Every product at once: over SSH each check and read is a round trip on the shared connection, and one after
 * another they were a dozen in a row before `domain` or `email` could say anything. Manifest order is kept. */
export async function installedOn(fs: FsPort): Promise<Installed[]> {
  // Where the operate commands look (`locateInstall`): the recorded dir, `installDir`, then `legacyInstallDirs`. The
  // fleet box's Arctic is in a legacy dir, and reading `installDir` alone called it not installed, so `link`, `domain`,
  // `email` and `suite` passed it over. The manifest is re-rooted there, because every caller writes `<installDir>/.env`.
  const record = await readInstallRecord(fs);
  const found = await Promise.all(
    MANIFEST_IDS.map(async (id): Promise<Installed | null> => {
      const dir = await locateInstall(id, fs, record);
      if (dir === null) return null;
      const env = readEnvValues(await fs.readFile(`${dir}/.env`));
      return { manifest: installedManifest(manifestAt(loadManifest(id), dir), Object.fromEntries(env)), env };
    }),
  );
  return found.filter((p): p is Installed => p !== null);
}

/** The host a product is served at now, read back from its public origin; null when it names none. */
function currentHost(product: Installed): string | null {
  const key = publicOriginKey(product.manifest);
  const origin = key === null ? "" : (product.env.get(key) ?? "");
  const host = origin.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
  return host === "" ? null : host;
}

/** The base domain a product is on now, read back from its public origin; null when it names none. */
export function currentBase(product: Installed): string | null {
  const host = currentHost(product);
  if (host === null) return null;
  const { ingress } = product.manifest;
  if (ingress.mode !== "shared") return host;
  return host.startsWith(`${ingress.subdomain}.`) ? host.slice(ingress.subdomain.length + 1) : null;
}

/**
 * Old host to new host, for every address the box is leaving: the host each product is on now, and the host each
 * would have on a base any product is still on (a move that stopped half way leaves some products on the old base
 * and some on the new, and the ones still to move name the others by their old hosts).
 */
export function hostMoves(installed: readonly Installed[], domain: string): Map<string, string> {
  const moves = new Map<string, string>();
  const bases = [...new Set(installed.map(currentBase).filter((b): b is string => b !== null))];
  for (const product of installed) {
    const to = productHost(product.manifest, domain);
    for (const from of [currentHost(product), ...bases.map((base) => productHost(product.manifest, base))]) {
      if (from !== null && from !== to && !moves.has(from)) moves.set(from, to);
    }
  }
  return moves;
}

/**
 * What moving to `domain` writes into each product's `.env`, by product id:
 *  - every key derived from the domain, exactly as `init` derives it (`seedOpsFor`): `https://<host>` or the bare host;
 *  - `CODEFOX_APEX`, where it names the address the box is leaving;
 *  - every other value that holds the URL of a host the box is leaving (`hostMoves`), with that host replaced and the
 *    rest of the value kept: the Admin pairing on both sides, the other products' origins (`suiteOps`), the link and
 *    webhook URLs (`planLinks`). `init` wrote those once and nothing else follows a move, so they are found by what
 *    they say, not by a list of key names that would fall behind the next link.
 * A URL on any other host is the operator's (a separate Admin, a directory of their own), and stays; so does a value
 * that is not a URL (a sender address, a sign-in mail domain).
 * Only keys whose value changes; a product with nothing to change is absent.
 */
export function domainOps(installed: readonly Installed[], domain: string): Map<string, SeedOp[]> {
  const out = new Map<string, SeedOp[]>();
  const oldBases = new Set(installed.map(currentBase).filter((b): b is string => b !== null));
  const pointsHere = (value: string | undefined): boolean => {
    const host = (value ?? "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
    return host !== "" && [...oldBases].some((base) => host === base || host.endsWith(`.${base}`));
  };
  const moves = hostMoves(installed, domain);
  const moved = (value: string): string =>
    value.replace(/(https?:\/\/)([a-z0-9.-]+)/gi, (all, scheme: string, host: string) => {
      const to = moves.get(host.toLowerCase());
      return to === undefined ? all : `${scheme}${to}`;
    });
  for (const product of installed) {
    const { manifest, env } = product;
    const host = productHost(manifest, domain);
    const ops: SeedOp[] = [];
    const own = new Set(["CODEFOX_APEX"]);
    const set = (key: string, value: string): void => {
      if ((env.get(key) ?? "").trim() !== value) ops.push({ key, value });
    };
    for (const row of manifest.env) {
      if (row.kind !== "derived" || row.from !== "domain") continue;
      own.add(row.key);
      set(row.key, row.shape === "https-url" ? `https://${host}` : host);
    }
    if (pointsHere(env.get("CODEFOX_APEX"))) set("CODEFOX_APEX", domain);
    for (const [key, value] of env) {
      if (own.has(key)) continue;
      const next = moved(value);
      if (next !== value) ops.push({ key, value: next });
    }
    if (ops.length > 0) out.set(manifest.id, ops);
  }
  return out;
}

/** A product that signs in through the Admin on this box, and the return address its own client sends. */
export interface SignInClient {
  /** The product's id, which is also the client id Admin knows it by. */
  id: string;
  name: string;
  redirectUri: string;
}

/**
 * The products whose sign-in goes through the Admin on this box once `ops` are written, each with the return address
 * it will send: `<its origin>/api/auth/codefox/callback`, as `codefoxConfigFromEnv` builds it (Cape's from its console
 * origin where it has one). A product paired with an Admin somewhere else is not here: that Admin is not this box's
 * to change.
 */
export function signInClients(installed: readonly Installed[], domain: string, ops: ReadonlyMap<string, SeedOp[]>): SignInClient[] {
  const admin = installed.find((p) => p.manifest.id === ADMIN);
  if (admin === undefined) return [];
  const issuer = `https://${productHost(admin.manifest, domain)}`;
  return installed.flatMap(({ manifest, env }) => {
    if (manifest.id === ADMIN) return [];
    const after = (key: string): string =>
      effectiveValue(ops.get(manifest.id)?.find((o) => o.key === key)?.value ?? env.get(key) ?? "").trim().replace(/\/+$/, "");
    if (after("CODEFOX_AUTH_ISSUER") !== issuer) return [];
    const origin = (manifest.id === "cape" ? after("CAPE_CONSOLE_ORIGIN") : "") || `https://${productHost(manifest, domain)}`;
    return [{ id: manifest.id, name: manifest.name, redirectUri: `${origin}/api/auth/codefox/callback` }];
  });
}

/**
 * Give Admin each product's return address, one client at a time, with Admin's own script in Admin's own container
 * (`scripts/provision-oauth-client.mjs --if-registered`: it replaces the addresses of a client Admin already
 * registered and writes Admin's activity log; a client Admin has not registered yet is left for Admin to register
 * from its new environment at the first sign-in, and a client somebody switched off stays off). Run after Admin is
 * back up on its new `.env`: before that, a sign-in arriving at the old Admin could register the old address again.
 * Every failure is said, not only the first: a product left out is a product nobody can sign in to.
 */
export async function registerSignIn(runner: CommandRunner, fs: FsPort, admin: Manifest, clients: readonly SignInClient[]): Promise<void> {
  const files = await presentComposeFiles(fs, admin.installDir, admin);
  // Alone or inside the suite project: the same `exec`, against Admin's app either way.
  const pc = await productCompose(fs, admin.installDir, admin, files.present);
  const base = pc.base;
  const env = pc.env;
  const failed: string[] = [];
  let old = false;
  for (const client of clients) {
    const res = await runner.run(
      [...base, "exec", "-T", pc.toSuite(APP_SERVICE), "node", REGISTER_SCRIPT, "--id", client.id, "--app", client.id, "--redirect-uri", client.redirectUri, "--if-registered"],
      { env, timeoutMs: QUICK_TIMEOUT_MS * 20 },
    );
    if (res.code === 0) continue;
    // An Admin build from before this step has the script, but not this way of running it.
    const older = /unknown flag --if-registered|cannot resolve \S*\/src\//.test(`${res.stdout}\n${res.stderr}`);
    if (older) old = true;
    const said = (res.stderr || res.stdout).trim().split("\n").slice(-3).join(" ");
    failed.push(said && !older ? `${client.name} (Admin said: ${said})` : client.name);
  }
  if (failed.length === 0) return;
  throw new Error(
    `Admin did not take the new sign-in address of ${failed.join("; ")}, so nobody can sign in there until it does` +
      (old ? ": the Admin on this server is an older build that cannot do this step. Update Admin, then run this again" : ""),
  );
}

/** The public IPv4 the box is reached at, when the target names one (`deploy@203.0.113.7`) or a name that resolves. */
async function boxAddress(host: string | null, resolve: (name: string) => Promise<string[] | null>): Promise<string | null> {
  if (host === null) return null;
  const address = host.slice(host.lastIndexOf("@") + 1).replace(/^\[(.*)\]$/, "$1").replace(/:\d+$/, "");
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) return address;
  return (await resolve(address).catch(() => null))?.[0] ?? null;
}

/** The Caddyfile's ACME contact, kept across the rewrite (init wrote the admin email there). */
function acmeEmailOf(caddyfile: string): string {
  return /^\s*email\s+(\S+)\s*$/m.exec(caddyfile)?.[1] ?? "";
}

/** The sign-in redirect URIs and webhooks the manifests say move with the domain, filled in. */
export function handoffFor(installed: readonly Installed[], domain: string): Array<{ product: string; name: string; note: string }> {
  // With Admin on this box the move registers every product's sign-in client at its new address itself (the
  // "Sign-in:" line), so telling the operator to point Admin's origins there contradicted it (soft-launch test).
  // The row stays for a product whose Admin is on another server.
  const adminHere = installed.some(({ manifest }) => manifest.id === "management");
  return installed.flatMap(({ manifest }) =>
    manifest.restore.providerHandoff
      .filter((item) => item.note.includes("<new-domain>"))
      .filter((item) => !(adminHere && item.name === "Codefox Admin sign-in client"))
      .map((item) => ({ product: manifest.name, name: item.name, note: item.note.replaceAll("<new-domain>", manifest.id === "recall" ? productHost(manifest, domain) : domain) })),
  );
}

/**
 * The old addresses that answer with a redirect once the box is on `domain`: every shared product's host that this
 * move leaves, and the ones an earlier move kept, each pointed at where its product is now (not at the address in
 * between). A host a product is served at again is no longer one (`ingressCaddyfile` drops it).
 */
export function oldAddresses(caddyfile: string | null, shared: readonly Installed[], domain: string): IngressRedirect[] {
  const moves = hostMoves(shared, domain);
  const out = new Map<string, string>();
  for (const kept of savedRedirects(caddyfile)) out.set(kept.from.toLowerCase(), moves.get(kept.to.toLowerCase()) ?? kept.to);
  for (const product of shared) {
    const from = currentHost(product);
    const to = productHost(product.manifest, domain);
    if (from !== null && from !== to) out.set(from, to);
  }
  return [...out].map(([from, to]) => ({ from, to }));
}

const STEPS = [
  { id: "env", label: "point each app's .env at it" },
  { id: "ingress", label: "rewrite the ingress for the new hosts" },
  { id: "recreate", label: "recreate the apps on it" },
  { id: "signin", label: "give Admin each app's new sign-in address" },
] as const;

export async function run(args: string[], deps: DomainDeps): Promise<number> {
  return withRunnerGuard("foxden settings domain", args, deps.caps ?? processCapabilities(args, deps.env ?? {}), () => runDomain(args, deps));
}

async function runDomain(args: string[], deps: DomainDeps): Promise<number> {
  const env: Env = deps.env ?? {};
  const caps: Capabilities = deps.caps ?? processCapabilities(args, env);
  if (wantsHelp(args)) return emitHelp(args, "domain", USAGE, caps);
  const badFlag = flagFailure("foxden settings domain", args, caps, {
    boolean: ["--dry-run", "--skip-dns-check", "--no-redirect", "--yes", "-y"],
    valued: [],
    positionals: (words) => (words[0] === "set" ? 2 : 1),
  });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const words = product.rest.filter((a) => !a.startsWith("-"));
  const [verb, domainWord] = words;
  if (verb !== undefined && verb !== "set" && verb !== "show") {
    return failJson(json, `foxden settings domain: unknown verb "${truncateArg(verb)}" (show, or set <domain>).\n  → foxden settings domain --help   what each does`, { caps });
  }
  const refused = refuseOnLaptop({
    command: "foxden settings domain",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    platform: deps.platform ?? caps.platform,
    caps,
    env,
  });
  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  let installed: Installed[];
  try { installed = await installedOn(fs); } catch (error) {
    return failJson(json, `foxden settings domain: ${(error as Error).message}`, { caps, code: 3, extra: { changed: false } });
  }
  if (installed.length === 0) {
    return failJson(json, "foxden settings domain: nothing is installed on this server yet.\n  → foxden install   install an app first", { caps, code: 3, extra: { installed: false } });
  }
  if (verb === "set") {
    return set(domainWord, installed, { args, caps, env, json, runner, fs, deps, host: product.target.host });
  }
  return show(installed, caps, json);
}

function show(installed: readonly Installed[], caps: Capabilities, json: boolean): number {
  const withAdmin = installed.some((p) => p.manifest.id === ADMIN);
  const rows = installed.map((p) => {
    const key = publicOriginKey(p.manifest);
    const url = key === null ? null : (p.env.get(key) ?? null);
    // What a person registers at Google and Microsoft for this product, as the hand-over lists it: full addresses.
    const redirects = url === null || url.trim() === "" ? { google: [], microsoft: [] } : redirectUris(p.manifest.id, effectiveValue(url).trim(), withAdmin);
    return { id: p.manifest.id, name: p.manifest.name, url, redirects };
  });
  const bases = [...new Set(installed.map(currentBase).filter((b): b is string => b !== null))];
  const hosted = bases.some((b) => b.endsWith(HOSTED_SUFFIX));
  if (json) {
    emitJson({ domain: bases.length === 1 ? bases[0] : null, domains: bases, hosted, products: rows });
    return 0;
  }
  const lines = [
    ...columns(rows.map((r) => [`  ${plainName(r.id)}`, r.url ?? "(no address)"]), caps.columns),
    "",
    ...(hosted
      ? [paint(caps, "  A free address from Codefox. Your own domain is one command:", "dim"), "  → foxden settings domain <yours>   move every app on this server to it"]
      : ["  → foxden settings domain <domain>   move every app on this server to another"]),
  ];
  help(lines.join("\n"), caps);
  return 0;
}

interface SetCtx {
  args: readonly string[];
  caps: Capabilities;
  env: Env;
  json: boolean;
  runner: CommandRunner;
  fs: FsPort;
  deps: DomainDeps;
  host: string | null;
}

async function set(word: string | undefined, installed: readonly Installed[], ctx: SetCtx): Promise<number> {
  const { caps, json, runner, fs, deps } = ctx;
  const dryRun = ctx.args.includes("--dry-run");
  if (word === undefined) {
    return failJson(json, "foxden settings domain: which domain? (e.g. foxden settings domain example.com)", { caps });
  }
  const domain = word.trim().toLowerCase();
  const invalid = validateDomain(domain);
  if (invalid !== null) return failJson(json, `foxden settings domain: "${truncateArg(word)}"; ${invalid}.`, { caps });

  const hosts = installed.map((p) => ({ id: p.manifest.id, name: p.manifest.name, host: productHost(p.manifest, domain) }));
  const resolve = deps.resolve ?? ((name: string) => resolveA(name));
  const ip = await boxAddress(ctx.host, resolve);
  // Each host checked: a host that does not reach the box would leave its product with no certificate and no site.
  const dns = await Promise.all(
    hosts.map(async (h) => {
      const got = (await resolve(h.host).catch(() => null)) ?? [];
      return { ...h, got, ok: got.length > 0 && (ip === null || got.includes(ip)) };
    }),
  );
  const missing = dns.filter((d) => !d.ok);
  const records = recordRows(domain, missing.map((d) => ({ name: d.host, found: d.got })), ip ?? "<this server's IP>").map((r) => [`  A   ${r.name}`, r.value, r.note]);
  const ops = domainOps(installed, domain);
  const changes = [...ops.entries()].map(([id, list]) => ({ id, keys: list.map((o) => o.key) }));
  const handoff = handoffFor(installed, domain);
  const shared = installed.filter((p) => p.manifest.ingress.mode === "shared");
  const admin = installed.find((p) => p.manifest.id === ADMIN);
  const clients = signInClients(installed, domain, ops);
  // Each product's address after the move, by product id (Admin's is `origins.management`): where a page that
  // started the move from the old address goes next.
  const origins = Object.fromEntries(installed.map((p) => [p.manifest.id, `https://${productHost(p.manifest, domain)}`]));
  const plan = { domain, ip, origins, products: hosts.map((h) => ({ name: h.name, url: `https://${h.host}` })), changes, dnsMissing: missing.map((d) => d.host) };

  if (missing.length > 0 && !ctx.args.includes("--skip-dns-check")) {
    const text = [
      `foxden settings domain: ${missing.length === 1 ? "one host does" : `${missing.length} hosts do`} not point at this server yet; nothing was changed.`,
      "  Make this record at whoever sells you the domain:",
      ...columns(records, caps.columns),
      `  → foxden settings domain ${domain}   again once they resolve (minutes, usually)`,
      `  → foxden settings domain ${domain} --skip-dns-check   move now; certificates follow when they resolve`,
    ].join("\n");
    if (!dryRun) return failJson(json, text, { caps, code: 1, extra: { changed: false, plan } });
    if (!json) note(text, "warn", caps);
  }

  if (!json) {
    note("", undefined, caps);
    note(`Move ${installed.length === 1 ? installed[0]!.manifest.title : `${installed.length} apps`} on ${ctx.host ?? "this server"} to ${paint(caps, domain, "heading")}:`, undefined, caps);
    note(columns(hosts.map((h) => [`  ${plainName(h.id)}`, `https://${h.host}`]), caps.columns).join("\n"), undefined, caps);
    note(paint(caps, `  ${changes.reduce((n, c) => n + c.keys.length, 0)} .env values change; each app is recreated, so it is down for a moment.`, "dim"), undefined, caps);
  }
  if (dryRun) {
    if (json) emitJson({ dryRun: true, plan });
    else note("foxden settings domain: dry run; nothing was changed.", undefined, caps);
    return 0;
  }
  if (!caps.yes) {
    const gate = await confirmGate({
      canAsk: caps.interactive && !json,
      ask: deps.ask ?? clackAsk,
      question: `Move them to ${domain}?`,
      initialValue: true,
      declined: "foxden settings domain: nothing was changed.",
      json,
      caps,
      refusal: `foxden settings domain: this would move every app on ${ctx.host ?? "this server"} to ${domain}`,
      extra: { plan },
    });
    if (gate !== "go") return gate;
  }

  const caddyfile = `${INGRESS_DIR}/Caddyfile`;
  const before = await fs.exists(caddyfile) ? await fs.readFile(caddyfile) : null;
  let after: string | null = null;
  try {
    if (shared.some((p) => p.manifest.id === "recall") && before === null) {
      throw new Error("the recorded shared Arctic layout has no shared proxy configuration; restore it before changing domains");
    }
    if (shared.length > 0 && before !== null) {
      after = ingressCaddyfile(shared.map((p) => ({
        ...ingressSiteFor(p.manifest, domain, p.env),
        ...(p.manifest.id === "recall" ? { arctic: arcticGate(p.env) } : {}),
      })), acmeEmailOf(before), savedTlsMode(before), ctx.args.includes("--no-redirect") ? [] : oldAddresses(before, shared, domain));
      if (after !== before) {
        const validation = await runner.run([
          "docker", "run", "--rm", "--network", "none", "-i", CADDY_IMAGE,
          "caddy", "validate", "--config", "-", "--adapter", "caddyfile",
        ], { stdin: after, timeoutMs: QUICK_TIMEOUT_MS * 20 });
        if (validation.code !== 0) throw new Error("the proposed shared proxy configuration was rejected; no environment or proxy files were changed");
      }
    }
  } catch (error) {
    return failJson(json, `foxden settings domain: ${(error as Error).message}`, { caps, code: 1, extra: { changed: false, plan } });
  }

  const climb = json ? MUTE_LADDER : ladder(caps, [...STEPS], { allowMotion: motion(caps, ctx.args, ctx.env), ...(deps.write ? { write: deps.write } : {}) });
  let at: string = "env";
  try {
    climb.start("env");
    for (const p of installed) {
      const list = ops.get(p.manifest.id);
      if (list !== undefined) await seedEnv(fs, `${p.manifest.installDir}/.env`, list);
      // Arctic's calendar-sync tick calls the app on loopback, which no domain names. One written by an older init
      // still names the public address (behind the password gate, so it never ran): it is repointed, not moved.
      await repairCronConf(fs, p.manifest, p.manifest.installDir);
    }
    climb.done("env", `${changes.length} of ${installed.length} changed`);

    at = "ingress";
    climb.start("ingress");
    if (after !== null) {
      if (after !== before) {
        await fs.writeFileAtomic(caddyfile, after, 0o600);
        // A bind mount's content is not in compose's config hash: only a restart makes caddy read the new file.
        const ingress = composeBaseArgv(INGRESS_DIR, ["docker-compose.yml"]);
        await mustRun(runner, [...ingress, "up", "-d"], "docker could not start the shared ingress");
        await mustRun(runner, [...ingress, "restart", "caddy"], "caddy did not restart, so it still serves the old hosts");
      }
      climb.done("ingress", shared.map((p) => productHost(p.manifest, domain)).join(", "));
    } else climb.skip("ingress", "no shared ingress on this server");

    at = "recreate";
    climb.start("recreate");
    await recreateAll(runner, fs, installed.map((p) => p.manifest));
    climb.done("recreate", installed.map((p) => p.manifest.title).join(", "));

    // Last, and only once Admin is back on its new `.env`. Run every time, moved or not: this is also how a box whose
    // products moved before Admin was told (or whose database came back from a backup taken on the old address) is
    // put right.
    at = "signin";
    climb.start("signin");
    if (admin === undefined) climb.skip("signin", "no Admin on this server");
    else if (clients.length === 0) climb.skip("signin", "no app here signs in through Admin");
    else {
      await registerSignIn(runner, fs, admin.manifest, clients);
      climb.done("signin", clients.map((c) => c.name).join(", "));
    }
  } catch (err) {
    climb.fail(at, STEPS.find((s) => s.id === at)!.label);
    climb.stop();
    return failJson(
      json,
      `foxden settings domain: ${(err as Error).message}.\n  → foxden settings domain ${domain}   run it again: what is already moved is left as it is\n  → foxden status --full   what the server says now`,
      { caps, code: 1, extra: { changed: at !== "env", plan } },
    );
  }
  climb.stop();

  const redirects = savedRedirects(after);
  if (json) {
    emitJson({ changed: true, plan, handoff, redirects, signIn: clients.map((c) => ({ product: c.id, name: c.name, redirectUri: c.redirectUri })) });
    return 0;
  }
  note("", undefined, caps);
  note(`Moved to ${paint(caps, domain, "heading")}. Each site gets its certificate on its first visit (about 30 s).`, undefined, caps);
  note(columns(hosts.map((h) => [`  ${plainName(h.id)}`, `https://${h.host}`]), caps.columns).join("\n"), undefined, caps);
  if (clients.length > 0) {
    note(paint(caps, `  Sign-in: Admin sends people back to ${clients.map((c) => plainName(c.id)).join(", ")} at ${clients.length === 1 ? "this address" : "these addresses"}, and no longer to any other.`, "dim"), undefined, caps);
  }
  if (redirects.length > 0) {
    note(paint(caps, `  ${redirects.length === 1 ? "The old address redirects" : `${redirects.length} old addresses redirect`} here for as long as ${redirects.length === 1 ? "its" : "their"} DNS points at this server (--no-redirect stops that).`, "dim"), undefined, caps);
  }
  if (handoff.length > 0) {
    note("", undefined, caps);
    note("Only you can change these, in each provider's console:", undefined, caps);
    for (const item of handoff) note(`  · ${item.product} (${item.name}): ${item.note}`, undefined, caps);
  }
  return 0;
}

/**
 * `up -d` for each product: the call init makes, which recreates whatever a new `.env` changed, all at once. Each is
 * its own compose project, so the box is down for the slowest product rather than for all of them end to end. Every
 * failure is said, not only the first; one failing never stops the others coming back up.
 */
export async function recreateAll(runner: CommandRunner, fs: FsPort, products: readonly Manifest[]): Promise<void> {
  // Products inside the suite project share one project, and two `up` runs on one project race: they go in one call,
  // naming only their own services (never the whole suite). Products alone keep one call each, side by side.
  const composes = await Promise.all(products.map(async (m) => ({ m, pc: await productCompose(fs, m.installDir, m, (await presentComposeFiles(fs, m.installDir, m)).present) })));
  const members = composes.filter((c) => c.pc.services !== null);
  const alone = composes.filter((c) => c.pc.services === null);
  const calls: Array<Promise<void>> = alone.map(({ m, pc }) => mustRun(runner, [...pc.base, "up", "-d"], `docker could not recreate ${m.title}`, pc.env));
  if (members.length > 0) {
    calls.push(mustRun(runner, [...members[0]!.pc.base, "up", "-d", ...members.flatMap((c) => c.pc.services!)], `docker could not recreate ${members.map((c) => c.m.title).join(", ")}`, members[0]!.pc.env));
  }
  const results = await Promise.allSettled(calls);
  const failed = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as Error).message] : []));
  if (failed.length > 0) throw new Error(failed.join("; "));
}

export async function mustRun(runner: CommandRunner, argv: string[], what: string, env?: Record<string, string>): Promise<void> {
  const res = await runner.run(argv, { ...(env ? { env } : {}), timeoutMs: QUICK_TIMEOUT_MS * 20 });
  if (res.code !== 0) {
    const said = (res.stderr || res.stdout).trim().split("\n").slice(-3).join(" ");
    throw new Error(said ? `${what} (docker said: ${said})` : what);
  }
}
