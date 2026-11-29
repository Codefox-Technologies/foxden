/**
 * `foxden init`: questions (steps.ts) → preflight (doctor's checks) → review
 * (§7 step 8) → apply (plan.ts) → hand-over (§7 step 10). Four properties, each
 * with a test:
 *  - Preflight before mutate (§4.4) and before the interview (11.9): the box is
 *    probed ONCE and judged in two halves, so a run that will be refused does
 *    not take an interview with it. init only narrows which failures block.
 *  - Nothing applied before the review screen: `--dry-run` exits 0 having
 *    called no `execute()`.
 *  - Resumable: a state file written atomically after each step, carrying
 *    completed step ids and NON-SECRET answers only.
 *  - No secret in argv, ever (§4.5): stdin or 0600 files; a test walks every
 *    recorded argv asserting it.
 */

import { hostname as osHostname } from "node:os";
import { productOrRefuse } from "../../product.ts";
import { displayWord } from "../../catalog.ts";
import { parseHost } from "../../adapters/ssh-runner.ts";
import { readSshHosts } from "../../ssh-config.ts";
import { psNames } from "../../adapters/docker.ts";
import { connectsFirst, refuseOnLaptop } from "../laptop.ts";
import { openWithIntent, type OpenerDeps, type OpenerOutcome } from "../../opener.ts";
import { situation as readSituation, type Fact, type Situation } from "../../situation.ts";
import { dnsGate, ipv4Of, RESUME_AFTER_DNS, RESUME_AFTER_STOP, type GateAnswer } from "./dns-gate.ts";
import { releaseOnInterrupt } from "../../term/cursor.ts";
import { freeAddressGiven, heldAddress, takeFreeAddress, type FreeAddress } from "./address.ts";
import type { FetchLike } from "../../adapters/issuer.ts";
import { looksLikeServer } from "../../local-box.ts";
import { readCredentials } from "../../auth/credentials.ts";
import { withSavedConnection } from "../../connection.ts";
import { splitTarget } from "../../target.ts";
import { withRunnerGuard } from "../runner-failure.ts";
import { loadManifest, MANIFEST_IDS } from "../../manifest/load.ts";
import { manifestAt } from "../resolve-product.ts";
import { recordInstall } from "../../install-record.ts";
import { RealFs, type FsPort } from "../../ports/fs.ts";
import { RunnerError, type CommandRunner, type RunOptions, type RunResult } from "../../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../../term/capabilities.ts";
import { plural } from "../../term/format.ts";
import { defaultStreams } from "../../term/streams.ts";
import { composeBaseArgv } from "../../stack/compose.ts";
import { renderFooter } from "../../term/footer.ts";
import { emitJson, failJson, note } from "../../term/json.ts";
import { emitHelp, flagFailure, wantsHelp } from "../../term/usage.ts";
import { stripEscapes } from "../../term/untrusted.ts";
import { statusLine } from "../../term/live.ts";
import { ladder, type Ladder, type LadderDeps } from "../../term/ladder.ts";
import { motion } from "../../term/motion.ts";
import { cancelled, clackAsk, type Ask } from "../../term/ask.ts";
import { queryCursorRow } from "../../term/cursor-position.ts";
import { gatherHandover, renderHandover, setupUrlOnBox, TLS_WAIT_MS, type HandoverInput, type SignIn } from "./handover.ts";
import { ADMIN_PRODUCT_ID } from "./select-products.ts";
import { adoptInstalled, suiteProducts } from "../suite.ts";
import { readSuiteRecord, settingsSummary } from "../../suite-record.ts";
import { installedOn } from "../domain.ts";
import { prerequisiteRows, renderPrerequisites } from "./prerequisites.ts";
import { paint, symbol, truncate } from "../../term/render.ts";
import { foxBlock } from "../../fox/index.ts";
import { playFrames, successFrame } from "../../fox/state.ts";
import { VERSION } from "../../version.ts";
import { checkDbMajorStaged, dnsMatches, runChecks as doctorChecks, type CheckResult, type DnsCheckOptions } from "../doctor/checks.ts";
import { gatherFacts, resolveSendingDomain, type Facts } from "../doctor/facts.ts";
import { readBoxResources as readBoxResourcesOn } from "../../adapters/box-resources.ts";
import { defaultDnsResolver, publicIpLookup, resolveA } from "../../adapters/dns.ts";
import {
  buildMultiPlan,
  buildPlan,
  cronMarkersPresent,
  givenRegistry,
  passphraseFileFor,
  stackSourceLabel,
  INGRESS_DIR,
  productHost,
  registryRefusal,
  resolveInstallTag,
  type ExecContext,
  type InitFacts,
  type MultiPlan,
  type MutateOptions,
  type PlanStep,
  type ProductPlanInput,
  type SshEnv,
  type StepProgress,
} from "./plan.ts";
import { assessSelection, assessProduct, BYTES_PER_GB, fitLabel, type BoxResources } from "../../sizing/engine.ts";
import { ARCTIC_CONSOLE_PORT, resolveTlsMode, type TlsMode } from "./ingress.ts";
import { combinedCapacity, installCapacity } from "./capacity.ts";
import { readEnvValues } from "../../env/parse.ts";
import { sharedManifest } from "../../stack/ingress-topology.ts";
import { cloudDir, hostedAddressForHost, productsForHost, tierForHost } from "../../cloud/workspace.ts";
import { isOffline } from "../../network.ts";
import { parseProductsFlag, resolveProducts } from "./select-products.ts";
import {
  InitConfigError,
  STEPS,
  envWithFile,
  loadEnvFile,
  resolveAnswers,
  adminWayInIssue,
  offerFreeAddress,
  emailForInstall,
  validateDomain,
  validateEmail,
  withDefault,
  withTitle,
  defaultedLine,
  questionLabel,
  type Answers,
  type AnswerSource,
  type InitStep,
  type ResolveFail,
  CANCEL,
  extrasQuestion,
} from "./steps.ts";
import { resolveBoxPathAnswers } from "./box-path.ts";
import { findPullPair, prefillPullPair, type FoundPullPair } from "./detect.ts";
import { readAllStdin } from "../../term/stdin.ts";
import type { Manifest } from "../../manifest/schema.ts";
import { sleep as defaultSleep } from "../../term/sleep.ts";

const STATE_FILE = ".foxden-init-state.json";
const STATE_VERSION = 1;

/** Checks whose failure must stop `init`. What init itself installs (docker,
 * `.env`, health, backup cron) is reported but never blocking. */
const BLOCKING_CHECKS = new Set([
  "os-apt",
  "root",
  "ports-80-443",
  "sizing",
  "dns",
  "egress-ghcr",
  "stack-name",
  // arm64 box + amd64-only images used to pass preflight and fail at `compose
  // pull` after every mutation (audit 16-LOW 15); min-version half in doctor/checks.ts.
  "arch-supported",
  // The shared ingress needs 80/443; no per-product check asks (checkIngressPorts).
  "ingress-ports",
  // Restaging over data on another Postgres major: the staged compose file's `up -d` would recreate db on an image
  // that cannot read it (checkDbMajorStaged; the box needs deploy/pg-major-upgrade.sh first).
  "db-major-staged",
]);

/** Doctor's checks as init judges them: the staged-major guard stands in for `db-major`, which compares the box's
 * CURRENT compose file, the one this run is about to replace. */
function runChecks(facts: Facts, manifest: Manifest, opts: DnsCheckOptions): CheckResult[] {
  const staged = checkDbMajorStaged(facts, manifest);
  return [...doctorChecks(facts, manifest, opts).filter((c) => c.id !== "db-major"), ...(staged ? [staged] : [])];
}

/** Checks needing an answer (the domain): why preflight runs in two halves.
 * The whole interview used to run before any blocking check, so a box refused
 * for not being root threw away every answer typed (audit 11.9). */
const ANSWER_DEPENDENT_CHECKS = new Set(["dns", "email-spf", "email-dkim", "email-dmarc"]);

/** Blocking checks decidable before the first question. */
export const ANSWER_INDEPENDENT_BLOCKING: ReadonlySet<string> = new Set(
  [...BLOCKING_CHECKS].filter((id) => !ANSWER_DEPENDENT_CHECKS.has(id)),
);

/** Rows the box half may print: an answer-dependent check with no answer is
 * noise, not a finding. */
function judgeable(checks: readonly CheckResult[]): CheckResult[] {
  return checks.filter((c) => !ANSWER_DEPENDENT_CHECKS.has(c.id));
}

/** The answer-dependent half of `Facts` (domain A record, email TXT). The
 * second half of ONE probe, not a second probe. */
export async function domainFacts(
  base: Facts,
  manifest: Manifest,
  domain: string | undefined,
  timeoutMs = 5000,
): Promise<Facts> {
  if (!domain) return base;
  const dnsA = await resolveA(domain, timeoutMs).catch(() => null);
  const sending = manifest.email?.used ? resolveSendingDomain(manifest, base.envValues, domain) : null;
  if (!sending || sending === base.emailSendingDomain) return { ...base, domain, dnsA };
  const txt = (name: string) => defaultDnsResolver.resolveTxt(name, timeoutMs).catch(() => null);
  const [emailSpfTxt, emailDmarcTxt, dkim] = await Promise.all([
    txt(sending),
    txt(`_dmarc.${sending}`),
    Promise.all((manifest.email?.dkimSelectors ?? []).map(async (s) => [s, await txt(`${s}._domainkey.${sending}`)] as const)),
  ]);
  return {
    ...base,
    domain,
    dnsA,
    emailSendingDomain: sending,
    emailSpfTxt,
    emailDmarcTxt,
    emailDkimTxt: Object.fromEntries(dkim),
  };
}

/** First sign-in for a product, from declared manifest rows only (audit 11.16).
 * `ARCTIC_ACME_EMAIL` is an ACME contact, not a login; no row, no line. */
export function signInFor(manifest: Manifest, answers: Answers, sources: Partial<Record<string, AnswerSource>> = {}): SignIn {
  const basic = manifest.env.find((r) => r.kind === "prompted" && r.answerKey === "basicAuthUser");
  const admin = manifest.env.find(
    (r) => r.kind === "derived" && r.from === "adminEmail" && /ADMIN|OWNER/.test(r.key) && !/ACME/.test(r.key),
  );
  return {
    basicAuthUser: basic ? (answers.basicAuthUser ?? null) : null,
    ...(basic && sources.basicAuthPass === "generated" && answers.basicAuthPass ? { madePassword: answers.basicAuthPass } : {}),
    adminEmail: admin ? (answers.adminEmail ?? null) : null,
    adminEmailKey: admin ? admin.key : null,
    ...(answers.resendApiKey && answers.resendFromEmail && manifest.id === "management" ? { emailLink: true } : {}),
    // Google only where this product wires the client AND the operator gave one: it is optional for Admin and Arctic.
    sso:
      answers.googleClientId && manifest.env.some((r) => r.kind === "prompted" && r.answerKey === "googleClientId")
        ? "google"
        : null,
    // No Google or Microsoft client: the password is the way in, and the one-shot's log holds the owner's link.
    // Admin's link is printed whatever else was given: it is what the hand-over tells the owner to open.
    ...(manifest.setupLink && (manifest.id === "management" || (!answers.googleClientId && !answers.entraClientId)) ? { wantsSetupUrl: true } : {}),
    ...(manifest.migrate?.printsSetupLink && !answers.googleClientId && !answers.entraClientId
      ? { setupLinkIn: `docker compose logs ${manifest.migrate.service}` }
      : {}),
  };
}

/** Doctor's one conditional, announced, third-party call (audit 11.14). Passing
 * `noIpLookup: true` unconditionally warned instead of refusing when the domain
 * points at someone else's server: found later by Caddy's ACME order. */
export async function withPublicIp(
  runner: CommandRunner,
  facts: Facts,
  domain: string | undefined,
  caps: Capabilities,
  opts: { noIpLookup?: boolean } = {},
): Promise<Facts> {
  if (!domain || !facts.dnsA || facts.dnsA.length === 0) return facts;
  if (dnsMatches(facts.dnsA, facts.interfaceAddrs)) return facts;
  if (opts.noIpLookup) {
    note(`foxden init: no interface matches the DNS A record for ${domain}; public-IP fallback skipped (--no-ip-lookup)`, undefined, caps);
    return facts;
  }
  note(
    `foxden init: no interface on this box matches the DNS A record for ${domain}; ` +
      "looking up this box's public IP via https://checkip.amazonaws.com (skip with --no-ip-lookup)", undefined, caps,
  );
  return { ...facts, publicIp: await publicIpLookup(runner), lookupPerformed: true };
}

/** The SHARED INGRESS's ports, checked before anything is mutated: no
 * per-product check can, since every shared-ingress product declares
 * `ports: []`; installing onto a box running nginx used to fail at `ingress:up`
 * after every mutation (audit 16-HIGH 5). The own-Caddy exception is reused so
 * a RE-RUN never refuses itself. Null when no shared-ingress product. */
export async function checkIngressPorts(
  runner: CommandRunner,
  manifests: readonly Manifest[],
  containerNames: readonly string[],
  ingressCaddyRunning: boolean,
): Promise<CheckResult | null> {
  const shared = manifests.filter((m) => m.ingress.mode === "shared");
  if (shared.length === 0) return null;

  // Ingress ports, then each product's loopback upstream and path-routed siblings.
  const upstreams = new Map<number, Manifest>();
  for (const m of shared) {
    if (m.ingress.mode !== "shared") continue;
    upstreams.set(m.ingress.upstreamPort, m);
    if (m.id === "recall") upstreams.set(ARCTIC_CONSOLE_PORT, m);
    for (const r of m.ingress.routes ?? []) upstreams.set(r.upstreamPort, m);
  }
  const wanted = [80, 443, ...[...upstreams.keys()].sort((a, b) => a - b)];

  const busy = await listeningAmong(runner, wanted);
  if (busy.length === 0) {
    return {
      id: "ingress-ports",
      status: "pass",
      observed: `80, 443 and the loopback upstream(s) ${[...upstreams.keys()].sort((a, b) => a - b).join(", ")} are free`,
    };
  }

  const unexplained: string[] = [];
  // The program on 80/443, named where `ss -p` can read it (root can): "held by nginx" beats a bare "in use".
  const holders = busy.some((p) => p === 80 || p === 443) && !ingressCaddyRunning ? await portHolders(runner, [80, 443]) : new Map<number, string>();
  for (const port of busy) {
    if (port === 80 || port === 443) {
      const held = holders.get(port);
      if (!ingressCaddyRunning) unexplained.push(`${port} (the shared ingress needs it${held ? `; held by ${held}` : ""})`);
      continue;
    }
    const owner = upstreams.get(port)!;
    const running = containerNames.some((n) => n.startsWith(owner.stack.name));
    if (!running) unexplained.push(`${port} (${owner.name}'s upstream)`);
  }
  if (unexplained.length === 0) {
    return {
      id: "ingress-ports",
      status: "pass",
      observed: `port(s) ${busy.join(", ")} are held by this box's own foxden stacks; a re-run is fine`,
    };
  }
  return {
    id: "ingress-ports",
    status: "fail",
    observed: `already in use by something that is not a foxden stack: ${unexplained.join(", ")}`,
    fix:
      "stop the existing web server / service on those ports (`ss -tlnp` names it), then run `foxden init` again; " +
      "the shared Caddy ingress binds 80 and 443 on the host and each product publishes on its own loopback port",
  };
}

/** Is the shared ingress caddy already up? True is what lets a RE-RUN over a
 * live suite pass the 80/443 check instead of refusing itself. */
export async function ingressCaddyIsUp(runner: CommandRunner): Promise<boolean> {
  try {
    const res = await runner.run([...composeBaseArgv(INGRESS_DIR, ["docker-compose.yml"]), "ps", "-q", "caddy"], {
      timeoutMs: 5000,
    });
    return res.code === 0 && res.stdout.trim() !== "";
  } catch {
    return false;
  }
}

/** Which of `ports` have a listener. Doctor's `ss -tln` filter over an
 * arbitrary port list rather than one manifest's `ports`. */
/** The program listening on each port, from `ss -tlnp`'s `users:(("nginx",pid=…))`; a port it cannot name is left out. */
export async function portHolders(runner: CommandRunner, ports: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  const filter = `( ${ports.map((p) => `sport = :${p}`).join(" or ")} )`;
  const res = await runner.run(["ss", "-tlnp", filter], { timeoutMs: 5000 }).catch(() => null);
  if (res === null || res.code !== 0) return out;
  for (const line of res.stdout.split("\n").filter((l) => l.includes("LISTEN"))) {
    const port = ports.find((p) => line.includes(`:${p} `) || line.trimEnd().endsWith(`:${p}`));
    const names = [...new Set([...line.matchAll(/\("([^"]+)",pid=/g)].map((m) => stripEscapes(m[1]!)))];
    if (port !== undefined && names.length > 0 && !out.has(port)) out.set(port, names.join(", "));
  }
  return out;
}

async function listeningAmong(runner: CommandRunner, ports: readonly number[]): Promise<number[]> {
  const filter = `( ${ports.map((p) => `sport = :${p}`).join(" or ")} )`;
  let res: RunResult;
  try {
    res = await runner.run(["ss", "-tln", filter], { timeoutMs: 5000 });
  } catch {
    return [];
  }
  if (res.code !== 0) return [];
  const listening = res.stdout.split("\n").filter((line) => line.includes("LISTEN"));
  return ports.filter((port) =>
    listening.some((line) => line.includes(`:${port} `) || line.trimEnd().endsWith(`:${port}`)),
  );
}

const USAGE = [
  "foxden init: usage: foxden init [--products <a,b>] [--dry-run] [--resume] [--force]",
  "                    [--non-interactive] [--json] [--config <file>] [--env-file <file|->]",
  "                    [--install-dir <dir>] [--offline] [--no-ip-lookup]",
  "                    [--address hosted|own] [answer flags…]",
  "  foxden init                        the wizard on the box you are driving",
  "  foxden init --products fennec      one product, no product multiselect",
  "  foxden init --dry-run              plan and review only; nothing is written",
  "  foxden init --resume               continue a run that stopped part-way; the state file keeps",
  "                                     no secrets, so every secret answer is asked again",
  "  foxden init --non-interactive --products fennec --domain example.com …",
  "                                     unattended; `foxden list <product>` prints the full line",
  "  foxden init --non-interactive --env-file install.env",
  "                                     unattended, every answer from one file: FOXDEN_PRODUCTS=…,",
  "                                     FOXDEN_DOMAIN=…, one per line (the same names as the env vars)",
  "  env | grep FOXDEN_ | foxden init --non-interactive --env-file -",
  "                                     the same, from an env dump on stdin",
  "  foxden init --address hosted       no domain: a free <name>-xxxx.hosted.codefox.ai address from Codefox",
  "                                     (it is sent this server's IP, gives out eight a week, and the",
  "                                     address cannot send mail); --domain <yours> is your own instead",
  "  foxden init --offline              never ask the registry: .env pins TAG=latest and says so",
  "  FOXDEN_DISABLED_PRODUCTS=fennec    switch a product's install off here (list says why);",
  "                                     take it off that list to install it again",
  "",
  "Arctic: --tier baseline | personal | fleet | fleet-8 (eight is explicit and unvalidated)",
  "  Every wizard question has a flag; a secret's flag names a FILE",
  "  (--registry-token-file), never a value: argv reaches the process list.",
  "  --no-ip-lookup skips the public-IP fallback (checkip.amazonaws.com) when no",
  "  interface matches the domain's A record; the dns check warns instead of failing.",
  "  Answers resolve flag → env → --env-file → --config → prompt.",
  "  --tls-mode internal (or FOXDEN_TLS_MODE=internal) uses a customer-trusted local CA for shared LAN/VPN ingress.",
  "  Public TLS remains the default; reruns preserve the saved certificate policy.",
].join("\n");

export interface InitDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  /** THIS machine's filesystem, when it is not the box's: `--config`,
   * `--*-file` and `boxPath` answers are the operator's files. Defaults to
   * `fs`, so a local install and every existing test see one filesystem. */
  localFs?: FsPort;
  fetchImpl?: typeof fetch;
  /** Injected so the health gate's 5s poll interval costs a test nothing. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the interactive prompt (see steps.ts). */
  prompt?: Parameters<typeof resolveAnswers>[0]["prompt"];
  /** Test seam for the product multiselect (see select-products.ts). */
  selectPrompt?: Parameters<typeof resolveProducts>[0]["prompt"];
  /** What this run sees: `FOXDEN_*`, the SSH session's variables, `HOME`.
   * Nothing here reads `process` (plan §10b). */
  env?: Env;
  /** This machine's name, for the footer and confirmation. Defaults to the OS's. */
  hostname?: () => string;
  /** Test seam for the one confirmation the wizard makes: before apply. */
  confirm?: ConfirmFn;
  /** Test seam for `--env-file -`. */
  readStdin?: () => Promise<string>;
  /** Test seam for the prerequisites screen's one confirm. */
  ask?: Ask;
  /** Test seam: `foxden connect` with no box named, run when init has no box (`connectsFirst`). */
  connect?: (caps: Capabilities, env: Env) => Promise<number>;
  /** Runs one command through the command map, by the words after `foxden`. Given by `main`: the opener's chosen steps
   * (`connect <host>`, `cloud create …`) run through it. Without it the opener is not offered. */
  dispatch?: (argv: string[]) => Promise<number>;
  /** Test seam for the DNS gate's lookups: A records for a name, `[]` none yet, `null` could not ask. */
  dnsProbe?: (name: string) => Promise<string[] | null>;
  /** Test seam: the `fetch` that asks Codefox for a free address (address.ts). Made from this machine, as
   * `foxden cloud`'s is; defaults to the real one. */
  hostedFetch?: FetchLike;
  /** Test seam: how often the wait for a free address to resolve polls, and when it gives up. */
  hostedWaits?: { pollMs: number; giveUpMs: number };
  /** Test seam: the opener (src/opener.ts). Real wherever `dispatch` is given and `connect` is not. */
  opener?: (deps: OpenerDeps) => Promise<OpenerOutcome>;
  /** Test seam: the terminal drawn on. Defaults to this process's and stderr. */
  terminal?: InitTerminal;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
  /** Launcher holds the screen (alt buffer): footer pins to the bottom row,
   * ladders leave the cursor alone. Off by default. */
  screenOwned?: boolean;
}

export interface InitTerminal extends LadderDeps {
  caps?: Capabilities;
  /** The terminal's height, for the pinned footer. */
  rows?: number;
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (h: ReturnType<typeof setTimeout>) => void;
  /** Cursor row (1-based) for the success flash; null = the terminal did not say. */
  cursorRow?: () => Promise<number | null>;
}

/** The terminal, resolved once per run. `live` mirrors the tier the ladder
 * picks for itself: a disagreement would double-print. */
interface Term extends LadderDeps {
  caps: Capabilities;
  allowMotion: boolean;
  live: boolean;
  screenOwned: boolean;
  rows: number;
  setTimeoutImpl: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl: (h: ReturnType<typeof setTimeout>) => void;
  cursorRow: () => Promise<number | null>;
}

function resolveTerminal(args: readonly string[], deps: InitDeps, env: Env): Term {
  const given = deps.terminal ?? {};
  const caps = given.caps ?? deps.caps ?? processCapabilities([...args], env);
  const allowMotion = given.allowMotion ?? motion(caps, args, env);
  // term/ladder.ts's rule: stderr redraws, so stderr must be a terminal.
  const stderrIsTerminal = given.write !== undefined || caps.stderrIsTTY;
  const live =
    allowMotion && caps.interactive && caps.color !== "none" && !caps.quiet && !caps.json && stderrIsTerminal;
  return {
    ...given,
    caps,
    allowMotion,
    live,
    screenOwned: deps.screenOwned ?? false,
    rows: given.rows ?? caps.rows ?? 24,
    setTimeoutImpl: given.setTimeoutImpl ?? ((fn, ms) => setTimeout(fn, ms)),
    clearTimeoutImpl: given.clearTimeoutImpl ?? ((h) => clearTimeout(h)),
    cursorRow: given.cursorRow ?? (() => queryCursorRow()),
  };
}

/** A wizard-phase ladder (preflight). Live it is the M4 block; elsewhere the
 * label once, no verdict, so pipes and `--non-interactive` stay byte-identical. */
function wizardLadder(term: Term, steps: ReadonlyArray<{ id: string; label: string }>): Ladder {
  const climb = ladder(term.caps, steps, term);
  if (term.live) return climb;
  return { ...climb, done: () => {}, fail: () => {}, skip: () => {}, progress: () => {} };
}

/** A refusal on the wizard's terms. Under `--json`, the document init has
 * always written (`phase` and the rows, no `error`): a published contract. */
function refuse(term: Term, json: boolean, message: string, doc: Record<string, unknown>, code = 1): number {
  if (json) {
    note(message, undefined, term.caps);
    // The sentence too, as every other refusal carries it: a caller that reads only the document (the control
    // service, an agent) had the phase and no words.
    emitJson("error" in doc ? doc : { error: message, ...doc });
    return code;
  }
  return failJson(false, message, { code, caps: term.caps });
}

/** The answers step's refusal (§4.2): unresolved steps as `missing` (id, flag,
 * `FOXDEN_*`) so an agent reads what to supply. A cancel (130) is not a
 * refusal: one line, no card, no document. */
function refuseAnswers(term: Term, json: boolean, fail: ResolveFail): number {
  if (fail.exitCode === 130 || fail.exitCode === 0) {
    note(fail.message, undefined, term.caps);
    return fail.exitCode;
  }
  return failJson(json, fail.message, {
    code: fail.exitCode,
    caps: term.caps,
    ...(fail.missing ? { extra: { missing: fail.missing } } : {}),
  });
}

/** On a terminal, the admin email is offered as the address this machine signed in with (`foxden login`): one Enter
 * instead of typing it. Asked all the same: the first admin is a choice, not a fact, and never filled in
 * off a terminal, where a default would answer a script's missing value with whoever ran it. */
export async function prefillAdminEmail(
  steps: InitStep[],
  localFs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  /** The situation's `signedIn` fact when one was read: the email, and where it came from. */
  signedIn?: Fact<string | null>,
): Promise<InitStep[]> {
  if (!caps.interactive) return steps;
  const fact: Fact<string | null> =
    signedIn ?? { source: "found", from: "saved sign-in", value: (await readCredentials(localFs, env, caps).catch(() => null))?.email ?? null };
  const email = fact.source === "found" ? (fact.value ?? "") : "";
  if (fact.source !== "found" || validateEmail(email) !== null) return steps;
  // The source is said the way the opener's plan card says it: "from saved sign-in".
  return steps.map((s) =>
    s.id === "adminEmail" && s.defaultValue === undefined
      ? withTitle(withDefault(s, email), s.title.replace(/^Your email/, `Your email (from ${fact.from})`))
      : s,
  );
}

/** The domain question names the address its DNS must point at, when the box was reached by one: the step a
 * newcomer most often gets wrong, and the number they would otherwise have to go and find. A name (an ssh alias, a
 * hostname) says nothing about where DNS must point, so it changes nothing. */
export function nameTheServer(steps: InitStep[], host: string | null): InitStep[] {
  const address = host?.slice(host.lastIndexOf("@") + 1).replace(/:\d+$/, "") ?? "";
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) return steps;
  return steps.map((s) =>
    s.id === "domain" ? withTitle(s, s.title.replace(/its DNS must point at this server$/, `its DNS must point at ${address}`)) : s,
  );
}

/** The domain question's example. Arctic alone takes the one name it answers on (meet.yourcompany.com); every other
 * selection takes the company's domain and puts each product under it (library.yourcompany.com), so an example of
 * one product's name led a newcomer to type library.example.com and get library.library.example.com. */
export function exampleForSelection(steps: InitStep[], ids: readonly string[]): InitStep[] {
  if (ids.length === 1 && ids[0] === "recall") return steps;
  const ingress = loadManifest(ids.find((id) => id !== "management" && id !== "recall") ?? ids[0]!).ingress;
  const name = ingress.mode === "shared" ? ingress.subdomain : (ingress.coInstall?.subdomain ?? "admin");
  return steps.map((s) =>
    s.id === "domain"
      ? withTitle(
          s,
          `Your domain, e.g. yourcompany.com: each product gets its own name under it, such as ${name}.yourcompany.com (no domain yet? type none): its DNS must point at this server`,
        )
      : s,
  );
}

/** On a terminal, the domain question is offered as the free address the box already has: the one `foxden cloud` got
 * it when it rented it on this machine, or the one an earlier `init` got it (`held`, the box's own record). Enter
 * accepts it, and the question says that is what it is. Asked all the same (the person may have a domain of their own
 * by now), and never filled in off a terminal: a script's missing `--domain` stays missing.
 * After `nameTheServer`, whose "its DNS must already point at" is already true of this address. */
export async function prefillHostedDomain(
  steps: InitStep[],
  localFs: FsPort,
  env: Record<string, string | undefined>,
  caps: Capabilities,
  host: string | null | undefined,
  held: string | null = null,
): Promise<InitStep[]> {
  if (!caps.interactive) return steps;
  const cloud = cloudDir(env);
  const rented = held === null && host && cloud !== null ? await hostedAddressForHost(localFs, cloud, host).catch(() => null) : null;
  const fqdn = held ?? rented;
  if (fqdn === null || validateDomain(fqdn) !== null) return steps;
  const title =
    held !== null
      ? "Web address for it (Enter keeps the free one this server already has)"
      : "Web address for it (Enter takes the free one foxden got when it rented this server)";
  return steps.map((s) => (s.id === "domain" && s.defaultValue === undefined ? withDefault(withTitle(s, title), fqdn) : s));
}

/**
 * What a server `foxden cloud` rented just now, in init's own box picker, already answers: the products it was sized
 * for, and: the address having been chosen on its plan, the free one it got, as the domain. Neither is asked again.
 * One rented on another day is a box like any other, and init asks. A flag or variable that says otherwise wins.
 */
export async function answersFromRent(args: string[], localFs: FsPort, cloud: string, host: string, since: string, env: Env): Promise<string[]> {
  if (env.FOXDEN_PRODUCTS) return args;
  const rented = await productsForHost(localFs, cloud, host, since);
  if (rented.length === 0) return args;
  const out = [...args, "--products", rented.join(",")];
  const tier = await tierForHost(localFs, cloud, host);
  if (tier && !args.includes("--tier")) out.push("--tier", tier);
  const fqdn = await hostedAddressForHost(localFs, cloud, host).catch(() => null);
  if (fqdn !== null && !args.some((a) => a === "--domain" || a.startsWith("--domain=")) && !env.FOXDEN_DOMAIN) out.push("--domain", fqdn);
  return out;
}

/** "Set up the optional extras now?" through the command's `ask`, No preselected. */
function extrasAsker(ask: Ask, caps: Capabilities, withAdmin: boolean) {
  return async (extras: readonly InitStep[]): Promise<boolean | typeof CANCEL> => {
    // `--yes` takes the short road: the extras wait, as the preselected No says.
    if (caps.yes) return false;
    const answer = await ask.confirm({ message: extrasQuestion(extras, withAdmin), initialValue: false });
    return cancelled(answer) ? CANCEL : answer === true;
  };
}

interface InterviewInput {
  args: readonly string[];
  env: Record<string, string | undefined>;
  /** THIS machine's filesystem: `--config` / `--*-file` answers are the operator's files. */
  localFs: FsPort;
  boxFs: FsPort;
  /** The box as reached over `--host`, or null for a local install. */
  boxHost: string | null;
  /** The name the footer shows. */
  footerHost: string;
  manifests: readonly Manifest[];
  envFile?: Record<string, string>;
  prompt?: Parameters<typeof resolveAnswers>[0]["prompt"];
  ask: Ask;
  /** The registry login found on the box or this machine (detect.ts). */
  pullPair: FoundPullPair | null;
  /** Asked once, interactively, as soon as the domain is known (dns-gate.ts); absent, no early DNS check. */
  dnsGate?: (domain: string, soFar: Readonly<Answers>) => Promise<GateAnswer>;
  /** `--offline` / `FOXDEN_OFFLINE`: Codefox is not asked for a free address. */
  offline: boolean;
  /** Asks Codefox for a free address for this box, named from the owner's email (address.ts). */
  freeAddress: (email: string) => Promise<FreeAddress>;
  /** Whether Codefox is giving out free addresses (address.ts `freeAddressGiven`): asked only where the question
   * would be, and the question is not offered on a no (FL-51). */
  freeAddressGiven: () => Promise<boolean>;
  /** `--resume`: the non-secret answers of the run it continues. Each one stands, as an installed value does, so only
   * the secrets are asked again (the state file never keeps them). */
  resumed?: Record<string, string>;
}

/** The AI key already in this shell, offered with its consent question once the person has asked for the extras (it
 * was a question of its own before every install earlier). Its value goes straight into the answers, as a
 * typed one would: never printed, logged or put in argv. `open` is what is still unanswered: a mode or a key a flag,
 * a variable or the suite record already gave is not asked about. `CANCEL` is ^C at the question. */
async function shellAiKey(
  o: InterviewInput,
  fact: Situation["aiKey"] | undefined,
  parsed: ParsedArgs,
  caps: Capabilities,
  open: ReadonlySet<string>,
): Promise<Record<string, string> | typeof CANCEL> {
  if (caps.yes || parsed.config !== undefined) return {};
  if (fact?.source !== "found" || fact.value === null || fact.value.provider === null) return {};
  if (!open.has("aiMode") || !open.has("aiApiKey")) return {};
  const key = (o.env[fact.value.variable] ?? "").trim();
  if (key === "") return {};

  const { variable, provider } = fact.value;
  const consent = await o.ask.confirm({
    message: `Found a ${provider} AI key in this shell (${variable}). Use it for Foxden Admin's AI gateway? foxden copies the key into Admin's .env on the server, and nowhere else.`,
    initialValue: true,
  });
  if (cancelled(consent)) return CANCEL;
  return consent === true ? { aiMode: "key", aiApiKey: key } : {};
}

/** The free address for one run, bound: the box, the service, the one spinner. */
function makeFreeAddress(
  term: Term,
  o: {
    runner: CommandRunner;
    boxFs: FsPort;
    localFs: FsPort;
    env: Env;
    host: string | null;
    noIpLookup: boolean;
    sleep: (ms: number) => Promise<void>;
    fetch: FetchLike | undefined;
    probe: ((name: string) => Promise<string[] | null>) | undefined;
    waits: { pollMs: number; giveUpMs: number } | undefined;
  },
): (email: string) => Promise<FreeAddress> {
  const { caps } = term;
  return (email) =>
    takeFreeAddress({
      runner: o.runner,
      boxFs: o.boxFs,
      localFs: o.localFs,
      env: o.env,
      caps,
      host: o.host,
      email,
      noIpLookup: o.noIpLookup,
      fetch: o.fetch ?? fetch,
      ...(o.probe !== undefined ? { resolve: o.probe } : {}),
      sleep: o.sleep,
      ...(o.waits !== undefined ? { waits: o.waits } : {}),
      say: (text) => note(text, undefined, caps),
      climb: (rung) => wizardLadder(term, [rung]),
    });
}

/** Why a free address was not given, in the refusal's shape: the reason, what Codefox said, and the ways on. */
function noFreeAddress(got: Extract<FreeAddress, { ok: false }>, ways: readonly string[]): string {
  return [`foxden init: no free address: ${got.why}.`, ...(got.detail ? [`  Codefox said: "${got.detail}"`] : []), ...ways].join("\n");
}

/** The DNS gate for one run: the lookups, the announced public-IP call, the one spinner and the prompt, bound. */
function makeDnsGate(
  term: Term,
  o: {
    runner: CommandRunner;
    ask: Ask;
    sleep: (ms: number) => Promise<void>;
    probe: ((name: string) => Promise<string[] | null>) | undefined;
    noIpLookup: boolean;
    /** How the box was reached (`user@203.0.113.7`), when remotely. */
    host: string | null;
    addrs: () => readonly string[];
    names: (domain: string) => string[];
    /** Keeps the answers so far where `--resume` reads them (`saveBeforeInstall`). */
    save: (soFar: Readonly<Answers>) => Promise<void>;
  },
): (domain: string, soFar: Readonly<Answers>) => Promise<GateAnswer> {
  const { caps } = term;
  return async (domain, soFar) => {
    // ^C during the wait leaves the process from the signal handler: it says how to come back on the way out.
    let release: (() => void) | null = null;
    try {
      return await dnsGate(
      {
        onNotReady: async () => {
          await o.save(soFar);
          release ??= releaseOnInterrupt(() => defaultStreams().err(`\n${RESUME_AFTER_DNS}`));
        },
        names: o.names,
        interfaceAddrs: o.addrs,
        reachedBy: ipv4Of(o.host),
        publicIp: async () => {
          if (o.noIpLookup) return null;
          note("foxden init: looking up this box's public IP via https://checkip.amazonaws.com (skip with --no-ip-lookup)", undefined, caps);
          return publicIpLookup(o.runner);
        },
        ...(o.probe !== undefined ? { probe: o.probe } : {}),
        ask: o.ask,
        say: (text) => note(text, undefined, caps),
        climb: (rung) => wizardLadder(term, [rung]),
        sleep: o.sleep,
      },
      domain,
      );
    } finally {
      (release as (() => void) | null)?.();
    }
  };
}

/** The answers given before the DNS check, kept where `--resume` reads them when a person stops there (quit, or ^C
 * during the wait): nothing is installed yet, so no step is marked done. Secrets are never written (`redactAnswers`). */
async function saveBeforeInstall(fs: FsPort, statePath: string, soFar: Readonly<Answers>, products?: readonly string[]): Promise<void> {
  const state: InitState = {
    version: STATE_VERSION,
    startedAt: new Date().toISOString(),
    completedStepIds: [],
    // The registry login is found again on the box or in the shell; half a credential is not kept for a resume.
    answers: Object.fromEntries(Object.entries(redactAnswers({ ...soFar })).filter(([id]) => id !== "registryUsername")),
    ...(products !== undefined ? { products: [...products] } : {}),
  };
  await fs.mkdir(statePath.slice(0, statePath.lastIndexOf("/")));
  await fs.writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

/** The questions this selection needs, then which machine each path answer means (box-path.ts): over `--host` the
 * two filesystems differ, and a laptop path went into the box's `.env` verbatim. An exit code on refusal. */
async function interview(term: Term, parsed: ParsedArgs, o: InterviewInput) {
  const { caps } = term;
  const email = await emailForInstall(o.manifests, o.boxFs);
  const withAdmin = o.manifests.some((m) => m.id === "management");
  // What this machine already shows (the sign-in, an AI key in the shell), read once and only where a person answers.
  const situated = caps.interactive
    ? await readSituation({ fs: o.localFs, boxFs: null, host: null, env: o.env, caps }).catch(() => null)
    : null;
  // A free address this box already holds (an earlier run's) is the domain's default, and Codefox is not asked again.
  const held = await heldAddress(o.boxFs);
  const prefilled = await prefillHostedDomain(
    nameTheServer(
      exampleForSelection(
        await prefillAdminEmail(prefillPullPair(email.steps, o.pullPair), o.localFs, o.env, caps, situated?.signedIn),
        o.manifests.map((m) => m.id),
      ),
      o.boxHost,
    ),
    o.localFs,
    o.env,
    caps,
    o.boxHost,
    held?.fqdn ?? null,
  );
  // "A free address or your own domain?" is asked where a free one can be given: on a terminal, for real (a dry run
  // changes nothing, and asking Codefox for a name is a change), online, on a box that does not have one yet.
  const hasAddress = prefilled.some((s) => s.id === "domain" && s.defaultValue !== undefined);
  // And only where Codefox says it is giving them out: an outside install is never offered an address it cannot have.
  const offer = caps.interactive && !parsed.dryRun && !o.offline && !hasAddress && (await o.freeAddressGiven());
  const steps = offer ? offerFreeAddress(prefilled) : prefilled;
  const suiteRecord = await readSuiteRecord(o.boxFs).catch(() => ({}));
  const onAnswered = (step: InitStep, value: string, answered: number, promptTotal: number): void => {
    if (!caps.interactive) return;
    note(paint(caps, `  ${step.summarize(value)}`, "dim"), undefined, caps);
    note(renderFooter(caps, { version: VERSION, host: o.footerHost, step: answered, totalSteps: promptTotal, title: questionLabel(step) }), undefined, caps);
    pinHonestyFooter(term, o.manifests);
  };
  const gate = o.dnsGate !== undefined && caps.interactive && !caps.yes ? { onDomain: o.dnsGate } : {};
  const resolved = await resolveAnswers({
    args: o.args,
    env: o.env,
    caps,
    fs: o.localFs,
    steps,
    configPath: parsed.config,
    ...(o.envFile !== undefined ? { envFile: o.envFile, envFilePath: parsed.envFile } : {}),
    suiteRecord,
    installedAnswers: { ...o.resumed, ...email.installedAnswers },
    ...gate,
    prompt: o.prompt,
    askExtras: extrasAsker(o.ask, caps, withAdmin),
    onExtras: (open) => shellAiKey(o, situated?.aiKey, parsed, caps, open),
    onDefaulted: (taken) => {
      if (caps.interactive) note(paint(caps, `  ${defaultedLine(taken)}`, "dim"), undefined, caps);
    },
    onAnswered,
  });
  if (!resolved.ok) return refuseAnswers(term, parsed.json, resolved);
  const { answers, sources } = resolved;
  /** The free address Codefox gave in this run: on the server already, whatever is decided at the review. */
  let addressTaken: string | null = null;

  // The free address: the choice was an answer, the name is asked for now that the email (which names it) is known.
  if (answers.address === "hosted") {
    if ((answers.domain ?? "") !== "") {
      return failJson(parsed.json, "foxden init: --address hosted asks Codefox for an address, and a domain was given as well. Give one or the other.", { code: 2, caps });
    }
    if (parsed.dryRun || o.offline) {
      const why = parsed.dryRun ? "a dry run changes nothing" : "foxden is offline (--offline or FOXDEN_OFFLINE)";
      return failJson(
        parsed.json,
        `foxden init: --address hosted asks Codefox for a free address and proves this server is yours on port 80, and ${why}.\n` +
          `  → ${parsed.dryRun ? "run it without --dry-run" : "unset FOXDEN_OFFLINE"}, or pass --domain <yours> for your own domain`,
        { code: 2, caps },
      );
    }
    const got = await o.freeAddress(answers.adminEmail ?? "");
    if (got.ok) {
      answers.domain = got.fqdn;
      if (!got.reused) addressTaken = got.fqdn;
      if (!got.renewing) {
        note(`foxden init: ${got.fqdn} is set, but this server could not be set to renew it, so Codefox lets it lapse in a week. Run foxden init again to set that.`, "warn", caps);
      }
    } else if (caps.interactive && !caps.yes && got.code !== "not_resolving") {
      // A person is here: say why, and ask for their own domain instead of throwing the answers away.
      note(noFreeAddress(got, ["  Your own domain, then:"]), "warn", caps);
      const own = await resolveAnswers({
        args: [],
        env: {},
        caps,
        fs: o.localFs,
        steps: steps.filter((s) => s.id === "domain"),
        ...gate,
        prompt: o.prompt,
        onAnswered,
      });
      if (!own.ok) return refuseAnswers(term, parsed.json, own);
      answers.domain = own.answers.domain ?? "";
      sources.domain = "prompt";
    } else {
      return failJson(
        parsed.json,
        noFreeAddress(got, got.code === "not_resolving" ? [] : ["  → foxden init --domain <yours>   install on your own domain instead", "  → run it again later: nothing has been installed"]),
        { code: 1, caps, extra: { phase: "address", reason: got.code } },
      );
    }
  }
  // Not an answer the install keeps: a resumed run must not be told it "answered differently" for being asked again.
  delete answers.address;
  delete sources.address;

  const noWayIn = adminWayInIssue(o.manifests, answers, email.installedWayIn);
  if (noWayIn !== null) return failJson(parsed.json, noWayIn, { code: 2, caps });
  const boxPaths = await resolveBoxPathAnswers({
    steps,
    answers,
    boxFs: o.boxFs,
    localFs: o.localFs,
    remote: o.boxHost !== null,
  });
  if (!boxPaths.ok) return failJson(parsed.json, boxPaths.message, { code: 2, caps });
  for (const line of boxPaths.notes) note(line, undefined, caps);
  return { steps, sources, answers: boxPaths.answers, imported: boxPaths.imported, addressTaken };
}

/** The prerequisites screen (UX plan §6 step 1, audit 11 #2), shown only where
 * a person can read it. A printed list, not a question: nothing is enforced, and each item is asked for when the
 * install reaches it. */
function showPrerequisites(
  term: Term,
  parsed: ParsedArgs,
  manifests: readonly Manifest[],
  connected: boolean,
  given: { args: readonly string[]; env: Env; pullPair: FoundPullPair | null },
): void {
  const { caps } = term;
  if (!caps.interactive || caps.yes || caps.json) return;
  if (parsed.resume || parsed.dryRun) return;
  // A step a flag or variable already answers is in hand: no row for it.
  const answered = new Set(
    STEPS.filter((s) => given.args.some((a) => a === s.flag || a.startsWith(`${s.flag}=`)) || (given.env[s.envVar] ?? "") !== "").map((s) => s.id),
  );
  // As is a registry login found on the box or this machine (detect.ts).
  if (given.pullPair !== null) for (const id of ["registryUsername", "registryToken"]) answered.add(id);
  for (const line of renderPrerequisites(caps, prerequisiteRows(manifests, connected, answered))) note(line, undefined, term.caps);
}

/** The honesty footer (PRD §8, UX plan §6 step 4), pinned to the bottom row of
 * an OWNED screen: save → bottom row → erase → write → restore. Off unowned.
 * "to pull" counts images, not bytes: no manifest carries an image size. */
function pinHonestyFooter(term: Term, manifests: readonly Manifest[]): void {
  if (!term.screenOwned) return;
  const write = term.write ?? defaultStreams().err;
  const { caps } = term;
  const dot = caps.unicode ? "·" : "-";
  const images = manifests.reduce((n, m) => n + m.images.repos.length, 0);
  const line = paint(
    caps,
    `${plural(manifests.length, "product")} ${dot} ${plural(images, "image")} to pull ${dot} nothing applied yet`,
    "dim",
  );
  write(`\x1b7\x1b[${term.rows};1H\x1b[2K${truncate(line, Math.max(8, caps.columns - 1), "")}\x1b8`);
}

/** The splash (PRD §9.9) with M7 success, before the hand-over so the repaint
 * lands on rows that have not scrolled. Static under `--no-anim` and whenever
 * the terminal will not say where the cursor is. */
async function splash(term: Term): Promise<void> {
  const { caps } = term;
  const fox = foxBlock(caps, "dark");
  if (!fox) return;
  console.log(`\n${fox}`);
  if (!term.allowMotion) return;
  const frames = successFrame(caps, "dark");
  if (frames.length === 0) return;
  const after = await term.cursorRow();
  if (after === null) return;
  const row = after - fox.split("\n").length;
  if (row < 1) return;
  const player = playFrames(frames, {
    open: fox,
    row,
    ...(term.screenOwned && term.write ? { write: term.write } : {}),
    setTimeoutImpl: term.setTimeoutImpl,
    clearTimeoutImpl: term.clearTimeoutImpl,
    loop: false,
  });
  // The player restores the mark when the hold ends; wait before moving the screen.
  await new Promise<void>((resolve) => term.setTimeoutImpl(resolve, frames[0]!.holdMs));
  player.stop();
}

/** Does a step do anything on this run? The health gate changes nothing but always waits, so it is never "nothing
 * to do". The review screen and the ladder both ask here, so they cannot disagree. */
function hasWork(step: PlanStep): boolean {
  return step.mutating || step.id === "health-gate";
}

/** The ladder's label for a plan step; one with nothing to do says so, dimmed. */
function stepLabel(caps: Capabilities, counter: string, step: PlanStep): string {
  const head = `${counter} ${step.title}`;
  return hasWork(step) ? head : `${head} ${paint(caps, "(nothing to do)", "dim")}`;
}

/** `ctx.progress` onto the ladder, the label (the box's own text) cut to the row. */
function forwardProgress(term: Term, climb: Ladder, id: string, p: StepProgress): void {
  const room = Math.max(8, term.caps.columns - 44);
  climb.progress(id, {
    done: p.done,
    total: p.total,
    label: truncate(p.label, room, term.caps.unicode ? "…" : "..."),
    ...(p.unit !== undefined ? { unit: p.unit } : {}),
  });
}

/** `true` = go ahead. A cancel (^C) is a no. */
export type ConfirmFn = (message: string) => Promise<boolean>;

async function askConfirm(message: string): Promise<boolean> {
  const answer = await clackAsk.confirm({ message, initialValue: true });
  return !cancelled(answer) && answer === true;
}

/** The wizard's one "are you sure?" (§8.2), asked only where a person can
 * answer: flags and `--yes` are consent, `--json` never prompts. */
export async function confirmApply(
  caps: Capabilities,
  parsed: ParsedArgs,
  where: string,
  ask: ConfirmFn,
  /** The free address this run was given, which the server holds whatever the answer (`interview`). */
  addressTaken: string | null = null,
): Promise<number | null> {
  if (!caps.interactive || caps.yes || parsed.json) return null;
  if (await ask(`Apply this plan to ${where}?`)) return null;
  const said =
    addressTaken === null
      ? "foxden init: not applied; nothing has been written."
      : `foxden init: not applied; nothing has been installed. The server keeps its address, ${addressTaken}, and the next run uses it.`;
  note(`${said} Re-run when you are ready (--dry-run shows the plan again).`, undefined, caps);
  return 0;
}

interface ParsedArgs {
  dryRun: boolean;
  json: boolean;
  force: boolean;
  resetFirewall: boolean;
  resume: boolean;
  /** Doctor's flag, threaded to the same two calls: without it a NAT/DNS
   * mismatch could fail preflight with no escape hatch (audit OPEN §3.4). */
  noIpLookup: boolean;
  installDir?: string;
  tier?: string;
  tlsMode?: string;
  /** Explicit path only: no implicit `foxden.yaml` from cwd: root reading a
   * config a local user planted in it is the C3 lever. */
  config?: string;
  /** `FOXDEN_*` answers, read where the operator is; `-` is stdin. */
  envFile?: string;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { dryRun: false, json: false, force: false, resetFirewall: false, resume: false, noIpLookup: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--force") parsed.force = true;
    else if (arg === "--reset-firewall") parsed.resetFirewall = true;
    else if (arg === "--resume") parsed.resume = true;
    else if (arg === "--no-ip-lookup") parsed.noIpLookup = true;
    else if (arg === "--tier") parsed.tier = args[++i];
    else if (arg === "--tls-mode") parsed.tlsMode = args[++i];
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    else if (arg === "--config") parsed.config = args[++i];
    else if (arg === "--env-file") parsed.envFile = args[++i];
  }
  return parsed;
}

// Resumable state

interface InitState {
  version: number;
  startedAt: string;
  completedStepIds: string[];
  /** NON-SECRET answers only: see secretIds(). */
  answers: Record<string, string>;
  /** The products a whole-box run installs, so `--resume` continues the same selection without asking it again. */
  products?: string[];
  /** The products already installed (their `.env` on the box) when the run first began: a resumed run reads this, not
   * the box, so what the stopped run installed is not taken for an earlier install (launch test: ^C during
   * the pull, then `--resume`, handed a fresh suite over as products that "joined an Admin installed before them"). */
  existedBefore?: string[];
}

/** Answers a resumed run gives that differ from the recorded (non-secret) ones:
 * the earlier ones are already in `.env`/Caddyfile/cron, so a change splits the box. */
export function divergingAnswers(previous: Record<string, string>, answers: Answers): string[] {
  return Object.keys(previous)
    .filter((id) => answers[id] !== undefined && answers[id] !== previous[id])
    .sort();
}

function secretIds(steps: readonly InitStep[] = STEPS): Set<string> {
  return new Set(steps.filter((s) => s.secret).map((s) => s.id));
}

/** Secrets are dropped before serialization: losing the state file must cost nothing. */
export function redactAnswers(answers: Answers, steps: readonly InitStep[] = STEPS): Record<string, string> {
  const secrets = secretIds(steps);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (!secrets.has(key)) out[key] = value;
  }
  return out;
}

async function loadState(fs: FsPort, statePath: string): Promise<InitState | null> {
  if (!(await fs.exists(statePath))) return null;
  try {
    const parsed = JSON.parse(await fs.readFile(statePath)) as InitState;
    if (parsed.version !== STATE_VERSION || !Array.isArray(parsed.completedStepIds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** `--resume`: the non-secret answers the stopped run recorded, for `interview` to keep. */
async function resumedAnswers(fs: FsPort, statePath: string, parsed: ParsedArgs): Promise<{ resumed?: Record<string, string> }> {
  const previous = parsed.resume ? await loadState(fs, statePath) : null;
  return previous ? { resumed: previous.answers } : {};
}

/** `--resume` with no `--products`: the selection the stopped whole-box run recorded, or null to ask. */
export async function resumedProducts(fs: FsPort, parsed: ParsedArgs): Promise<string[] | null> {
  if (!parsed.resume) return null;
  const previous = await loadState(fs, `${MULTI_STATE_DIR}/${STATE_FILE}`);
  return previous?.products?.length ? previous.products : null;
}

interface Resume {
  completed: Set<string>;
  /** `InitState.existedBefore`: the stopped run's, else the box as this run found it. */
  existedBefore: string[];
  /** Writes the state file (0600, secrets dropped) after each step. */
  save(): Promise<void>;
}

/** The run `--resume` continues, and the state writer; exit 2 when this run's
 * answers would split the box between two runs. */
async function resumeState(
  fs: FsPort,
  statePath: string,
  parsed: ParsedArgs,
  answers: Answers,
  steps: readonly InitStep[],
  caps: Capabilities,
  products?: readonly string[],
  /** The products installed on the box as this run found it. */
  existing: readonly string[] = [],
): Promise<Resume | number> {
  const previousState = parsed.resume ? await loadState(fs, statePath) : null;
  const completed = new Set(previousState?.completedStepIds ?? []);
  if (parsed.resume && previousState) {
    const changed = divergingAnswers(previousState.answers, answers);
    if (changed.length > 0) {
      // Untrusted: whoever can write `<installDir>` chose these (term/untrusted.ts).
      const shown = changed
        .map((id) => `${id}: "${stripEscapes(previousState.answers[id] ?? "")}" then, "${answers[id]}" now`)
        .join("; ");
      note(
        `foxden init --resume: this run answers differently from the run it resumes (${shown}); ` +
          "the steps already applied used the earlier answers, so the box would end up split between the two.\n" +
          "  → resume with the same answers, or start over without --resume to apply the new ones everywhere", undefined, caps,
      );
      return 2;
    }
    note(`foxden init --resume: ${completed.size} step(s) already done, skipping them.`, undefined, caps);
  }
  const startedAt = previousState?.startedAt ?? new Date().toISOString();
  // A state saved at the DNS check has no such field: nothing was installed then, so the box as found now is the truth.
  const existedBefore = previousState?.existedBefore ?? [...existing];
  const state = (): InitState => ({
    version: STATE_VERSION,
    startedAt,
    completedStepIds: [...completed],
    answers: redactAnswers(answers, steps),
    ...(products !== undefined ? { products: [...products] } : {}),
    existedBefore,
  });
  return { completed, existedBefore, save: () => fs.writeFileAtomic(statePath, `${JSON.stringify(state(), null, 2)}\n`, 0o600) };
}

/** `InitFacts` for one product: doctor's facts plus init's own reads. */
async function initFactsFor(
  fs: FsPort,
  manifest: Manifest,
  facts: Facts,
  cronMarkers: () => Promise<string[]>,
  passphraseFile: string | undefined,
): Promise<InitFacts> {
  return {
    dockerPresent: facts.dockerVersion !== null,
    daemonJsonExists: await fs.exists("/etc/docker/daemon.json"),
    journaldCapPresent: await fs.exists("/etc/systemd/journald.conf.d/00-size-cap.conf"),
    cronMarkersPresent: await cronMarkers(),
    envExists: facts.envFileExists,
    envValues: facts.envValues,
    tier: assessProduct(manifest, {
      vcpu: facts.nproc,
      ramGb: facts.ramBytes === null ? null : facts.ramBytes / BYTES_PER_GB,
      freeDiskGb: facts.diskAvailBytes === null ? null : facts.diskAvailBytes / BYTES_PER_GB,
    }).tier.id,
    passphraseFileExists: passphraseFile ? await fs.exists(passphraseFile) : false,
  };
}

function execContext(runner: CommandRunner, fs: FsPort, fetchImpl: typeof fetch, sleep: (ms: number) => Promise<void>): ExecContext {
  return {
    // A probe asks "is it here, and what does it say". Over SSH a missing program is the shell's exit 127; run on the
    // box itself (`curl … | bash && foxden init`) the spawn throws instead, which stopped every local install on a box
    // with no ufw (Debian, a minimal Ubuntu) at the firewall step. The same answer either way.
    probe: (argv: string[], opts?: RunOptions) =>
      runner.run(argv, opts).catch((err: unknown) => {
        if (err instanceof RunnerError && err.kind === "spawn") return { code: 127, stdout: "", stderr: err.message };
        throw err;
      }),
    mutate: (argv: string[], opts?: MutateOptions) => mutateWithOutput(runner, argv, opts),
    read: async (target: string) => ((await fs.exists(target)) ? fs.readFile(target) : null),
    exists: (target: string) => fs.exists(target),
    write: (target: string, content: string, mode?: number) => fs.writeFileAtomic(target, content, mode),
    mkdir: (target: string) => fs.mkdir(target),
    fetchImpl,
    sleep,
    shared: {},
  };
}

type Applied = Array<{ id: string; changed: boolean; note?: string; ms: number }>;

/** Runs every step not already done, saving the state after each; on a throw,
 * the state and the M6 card. `arcticHost` keeps the single-Arctic account byte
 * for byte: its counter counts what ran, and off the live tier each line is
 * numbered with the footer under it. */
async function applySteps(
  term: Term,
  parsed: ParsedArgs,
  steps: readonly PlanStep[],
  resume: Resume,
  ctx: ExecContext,
  runner: CommandRunner,
  statePath: string,
  arcticHost?: string,
): Promise<Applied | number> {
  const { caps } = term;
  const { completed } = resume;
  const applied: Applied = [];
  const total = steps.length;
  let done = arcticHost !== undefined ? completed.size : 0;

  // One M4 ladder (UX plan §4.1). Null off the live tier: on a pipe the ladder
  // would print each label twice, where the `✓ k/N` lines are the whole account.
  const climb: Ladder | null = term.live ? applyLadder(term, steps) : null;
  // ^C between or during steps leaves from the signal handler: the state is on disk from the start, so it can say how
  // to carry on (launch test: a ^C during the pull printed only "interrupted"). A first install's directory
  // is made by its first step, which saves the state as it finishes.
  if (await ctx.exists(statePath.slice(0, statePath.lastIndexOf("/")))) await resume.save();
  const forgetInterrupt = releaseOnInterrupt(() => defaultStreams().err(`\n${RESUME_AFTER_STOP}`));
  try {
    let current = "";
    ctx.progress = (p: StepProgress) => {
      if (climb) forwardProgress(term, climb, current, p);
    };

    for (const step of steps) {
      if (arcticHost === undefined) done += 1;
      if (completed.has(step.id)) {
        if (climb) climb.skip(step.id, "already done");
        else if (!parsed.json) console.log(`${symbol(caps, "ok")} ${step.title} ${paint(caps, "(already done)", "dim")}`);
        continue;
      }
      const counter = `${String(arcticHost !== undefined ? done + 1 : done).padStart(String(total).length, " ")}/${total}`;
      current = step.id;
      climb?.start(step.id, stepLabel(caps, counter, step));

      const started = Date.now();
      let outcome;
      try {
        outcome = await step.execute(ctx);
      } catch (err) {
        // §9.8 rule 3: nothing animates above an error.
        climb?.fail(step.id, `${counter} ${step.title}`);
        const message = err instanceof Error ? err.message : String(err);
        await resume.save();
        return refuse(term, parsed.json, stepFailureMessage(caps, step, message), {
          ok: false,
          phase: "apply",
          failedStep: step.id,
          applied,
        });
      }

      const ms = Date.now() - started;
      applied.push({ id: step.id, changed: outcome.changed, ...(outcome.note ? { note: outcome.note } : {}), ms });
      completed.add(step.id);
      if (arcticHost !== undefined) done += 1;
      await resume.save();

      const detail = outcome.note ?? (outcome.changed ? "done" : "unchanged");
      if (climb) {
        climb.done(step.id, `${counter} ${step.title} ${paint(caps, `(${detail})`, "dim")}`);
      } else if (!parsed.json) {
        const numbered = arcticHost !== undefined ? `${counter} ` : "";
        console.log(`${symbol(caps, "ok")} ${numbered}${step.title} ${paint(caps, `(${detail}, ${elapsed(ms)})`, "dim")}`);
        if (arcticHost !== undefined && caps.interactive) {
          console.log(
            renderFooter(caps, {
              version: VERSION,
              host: arcticHost,
              step: done,
              totalSteps: total,
              title: step.id,
              applied: { done, total },
              hints: "",
            }),
          );
        }
      }
    }
    climb?.stop();

    // The state file is spent. FsPort has no unlink, so removal goes through the
    // runner: outside the plan, so it never enters the install.sh transcript.
    await runner.run(["rm", "-f", statePath]).catch(() => undefined);
    return applied;
  } finally {
    forgetInterrupt();
  }
}

/** The hand-over's wait for certificates (`waitForTls`), shown as one line that counts the addresses answering. */
function certificateWait(
  term: Term,
  json: boolean,
  sleep: (ms: number) => Promise<void>,
): { input: Pick<HandoverInput, "tlsWaitMs" | "sleep" | "onTlsWait">; done: () => void } {
  let line: ReturnType<typeof statusLine> | null = null;
  const done = (): void => {
    line?.stop();
    line = null;
  };
  return { done, input: {
    tlsWaitMs: TLS_WAIT_MS,
    sleep,
    onTlsWait: (answered, total) => {
      if (json) return;
      const words = `waiting for certificates: ${answered} of ${total} ${total === 1 ? "address answers" : "addresses answer"} over https (up to ${TLS_WAIT_MS / 1000}s)`;
      if (answered === total) return done();
      if (line === null) line = statusLine(term.caps, words, { motion: term.allowMotion, ...(term.write ? { write: term.write } : {}) });
      else line.update(words);
    },
  } };
}

/** The dry-run document's view of a step. */
function stepDoc(s: PlanStep) {
  return { id: s.id, title: s.title, mutating: s.mutating, preview: s.preview };
}

// Box resources (Phase 2): the three cheap probes behind the fit column, same
// probes as doctor's facts.ts (adapters/box-resources.ts); null when a probe fails or prints nothing and the engine then
// declines to judge (doctor's sizing check stays the on-box gate).

async function readBoxResources(runner: CommandRunner, term?: Term): Promise<BoxResources> {
  // Three SSH round trips, and the FIRST thing init does: silence reads as a hang.
  const pulse = term
    ? statusLine(term.caps, "reading this box's cpu, memory and disk", {
        motion: term.allowMotion,
        ...(term.write ? { write: term.write } : {}),
      })
    : null;
  const { nproc, ramBytes, diskAvailBytes } = await readBoxResourcesOn(runner, "/opt");
  pulse?.stop();

  return {
    vcpu: nproc,
    ramGb: ramBytes === null ? null : ramBytes / BYTES_PER_GB,
    freeDiskGb: diskAvailBytes === null ? null : diskAvailBytes / BYTES_PER_GB,
  };
}

/** `ExecContext.mutate` with `onOutput` on the runner's streaming hook. A runner
 * that streamed nothing is fed the whole run once it returns: never both. */
async function mutateWithOutput(runner: CommandRunner, argv: string[], opts?: MutateOptions): Promise<RunResult> {
  const { onOutput, ...runOpts } = opts ?? {};
  if (!onOutput) return runner.run(argv, runOpts);
  let streamed = false;
  const res = await runner.run(argv, {
    ...runOpts,
    onOutput: (chunk, stream) => {
      streamed = true;
      onOutput(chunk, stream);
    },
  });
  if (!streamed) {
    // Framed as a line parser expects: stdout ends on a break before stderr.
    if (res.stdout !== "") onOutput(res.stdout.endsWith("\n") ? res.stdout : `${res.stdout}\n`, "stdout");
    if (res.stderr !== "") onOutput(res.stderr, "stderr");
  }
  return res;
}

// Rendering

/** `124.4s` is arithmetic, `2m 04s` is a time. */
function elapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** The shared-ingress rung's id in the preflight ladder: not a product. */
const INGRESS_STEP = "box:ingress";

function checksFailed(n: number): string {
  return `${n === 1 ? "1 check" : `${n} checks`} failed`;
}

/** The apply ladder: one rung per plan step. */
function applyLadder(term: Term, steps: readonly PlanStep[]): Ladder {
  return ladder(
    term.caps,
    steps.map((s) => ({ id: s.id, label: s.title })),
    term,
  );
}

/** A step that threw: the title, plan.ts's `commandFailure` account, and the
 * next command. On a colour terminal `failJson` draws it as the M6 card. */
function stepFailureMessage(caps: Capabilities, step: PlanStep, message: string): string {
  // The card draws its own ✗ (failJson's tier rule); other tiers need it in the prose.
  const card = caps.interactive && caps.color !== "none";
  return [
    card ? step.title : `${symbol(caps, "fail")} ${step.title}`,
    message,
    `foxden init: stopped at "${step.id}". Fix the cause above, then run \`foxden init --resume\`.`,
  ].join("\n");
}

/** The preflight as a newcomer reads it: only what can stop THIS install is a row (a blocking check that did not
 * pass, with its fix); every other result is counted on one line. A fresh box used to print thirty rows, five of
 * them red for things init was about to install itself ("docker is not installed (init fixes this)"): a wall that
 * reads as failure. `foxden doctor` is still every row, and a refusal still names each blocking one. */
function renderChecks(caps: Capabilities, results: readonly CheckResult[]): void {
  const shown = results.filter((r) => r.status !== "pass" && BLOCKING_CHECKS.has(r.id));
  const passed = results.filter((r) => r.status === "pass").length;
  const installs = results.filter((r) => r.status === "fail" && !BLOCKING_CHECKS.has(r.id)).length;
  const notes = results.filter((r) => r.status === "warn" && !BLOCKING_CHECKS.has(r.id)).length;
  const parts = [`${passed} check${passed === 1 ? "" : "s"} passed`];
  if (installs > 0) parts.push(`${installs} missing piece${installs === 1 ? "" : "s"} init installs itself`);
  if (notes > 0) parts.push(`${notes} note${notes === 1 ? "" : "s"} for later (foxden doctor)`);
  console.log(paint(caps, `${symbol(caps, "ok")} ${parts.join(" · ")}`, "ok"));
  for (const r of shown) {
    const warn = r.status === "warn";
    console.log(paint(caps, `${symbol(caps, warn ? "warn" : "fail")} ${r.id}: ${r.observed}`, warn ? "warn" : "error"));
    if (r.fix) console.log(paint(caps, `  → ${r.fix}`, "dim"));
  }
}

/** The preflight refusal (audit 12-copy-errors #18, finding N3): "nothing has
 * been written" leads, observations replace internal check-id tuples. */
export function refusePreflightMessage(
  groups: ReadonlyArray<{ label: string; failed: readonly CheckResult[] }>,
  /** The free address this run was given: the one thing already on the server, so it is said. */
  addressTaken: string | null = null,
): string {
  const n = groups.reduce((sum, g) => sum + g.failed.length, 0);
  const lines = [
    addressTaken === null
      ? `foxden init: nothing has been written; ${checksFailed(n)} before install could start.`
      : `foxden init: nothing has been installed (the server keeps its address, ${addressTaken}); ${checksFailed(n)} before install could start.`,
  ];
  for (const g of groups) {
    if (g.failed.length === 0) continue;
    lines.push(`  ${g.label}: ${g.failed.map((c) => c.observed).join("; ")}`);
  }
  lines.push("  Each row above names its own fix.");
  lines.push("  → foxden init   run it again once they pass");
  return lines.join("\n");
}

/** The sizing refusal (audit 12-copy-errors #19): both compared numbers appear,
 * and the `→` line is a runnable command naming the products that DID fit. */
export function refuseSizingMessage(
  sizing: ReturnType<typeof assessSelection>,
  box: BoxResources,
): string {
  const refused = sizing.products.filter((p) => p.verdict === "refuse").map((p) => p.name);
  const n = sizing.products.length;
  const all = n === 1 ? "it" : `all ${n} products`;
  const named =
    refused.length === 1
      ? `${refused[0]} would not fit`
      : `${refused.slice(0, -1).join(", ")} and ${refused.at(-1)} would not fit`;
  const num = (v: number | null, unit: string) => (v === null ? `? ${unit}` : `${Math.round(v)} ${unit}`);
  // The words people type (`admin`, not the manifest's `management`), and never Admin alone: it comes with the
  // others and is not what anybody ran init for. With nothing else that fits, the box is what has to change.
  const fits = sizing.products.filter((p) => p.verdict !== "refuse" && p.id !== "management").map((p) => displayWord(p.id));

  return [
    `foxden init: this box is too small for ${all}; ${named}${n > refused.length ? " alongside the others" : ""}.`,
    `  this box: ${num(box.vcpu, "vCPU")} · ${num(box.ramGb, "GB RAM")} · ${num(box.freeDiskGb, "GB free disk")}.` +
      ` ${n === 1 ? "It needs" : `All ${n} need`} at least ` +
      `${sizing.totals.vcpu} vCPU · ${Math.round(sizing.totals.ramGb)} GB RAM · ${Math.round(sizing.totals.diskGb)} GB disk.`,
    `  Nothing has been written.`,
    fits.length > 0
      ? `  → foxden init --products ${fits.join(",")}   install fewer, or resize the box and run this again`
      : `  → resize the box and run this again`,
  ].join("\n");
}

/** Where this run's answers came from, in words, for the review: a wizard's answers are not "flags/env only". */
export function answersFrom(sources: Readonly<Record<string, AnswerSource>>, configPath: string | undefined): string {
  const given = new Set(Object.values(sources));
  const parts = [
    ...(given.has("prompt") ? ["your answers above"] : []),
    ...(given.has("flag") ? ["flags"] : []),
    ...(given.has("env") ? ["environment variables"] : []),
    ...(given.has("env-file") ? ["the --env-file"] : []),
    ...(configPath !== undefined ? [`the config file ${configPath}`] : []),
    ...(given.has("installed") ? ["the existing install"] : []),
    ...(given.has("suite") ? ["this server's shared settings"] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "defaults only";
}

export function renderReview(
  caps: Capabilities,
  steps: readonly PlanStep[],
  installDir: string,
  generatedKeys: string[],
  configPath: string | undefined,
  envFilePath: string | undefined,
  stackSource: string,
  /** Every step's exact commands under it. A person at a terminal gets the titles, the consent they are asked for;
   * `--dry-run` and a log (off a terminal) get every command: `reviewDetail` decides. */
  detailed = true,
  /** The free address this run was given: its record and renewal timer are on the server already. */
  addressTaken: string | null = null,
  /** Where each answer came from, for the "Answers from" line. */
  sources: Readonly<Record<string, AnswerSource>> = {},
): void {
  console.log("");
  console.log(`Review what \`foxden init\` will do to this box (${installDir}):`);
  console.log("");
  // Where root-run shell and compose files come from: the binary, not the
  // network; "nothing is downloaded" is load-bearing, not taken on faith.
  console.log(paint(caps, `  Product files come from: ${stackSource}`, "dim"));
  console.log(paint(caps, `  Answers from: ${answersFrom(sources, configPath)}`, "dim"));
  if (envFilePath !== undefined) {
    console.log(paint(caps, `  Env file: ${envFilePath === "-" ? "stdin" : envFilePath}`, "dim"));
  }
  console.log("");
  let n = 0;
  for (const step of steps) {
    n += 1;
    const marker = hasWork(step) ? symbol(caps, "ok") : "·";
    const suffix = hasWork(step) ? "" : paint(caps, " (nothing to do)", "dim");
    console.log(`  ${marker} ${n}. ${step.title}${suffix}`);
    if (detailed) for (const line of step.preview) console.log(paint(caps, `        ${line}`, "dim"));
  }
  if (!detailed) console.log(paint(caps, "  Every step's exact commands: foxden init --dry-run", "dim"));
  console.log("");
  if (generatedKeys.length > 0) {
    console.log(`  Secrets this run generates (values are never printed): ${generatedKeys.join(", ")}`);
  } else if (steps.some((step) => step.id === "env-seed" || step.id.endsWith(":env-seed"))) {
    console.log("  Secrets: none new; every secret already in .env is kept");
  }
  console.log(
    paint(
      caps,
      addressTaken === null
        ? "  Nothing has been written yet."
        : `  Nothing has been installed yet. The server already holds its address, ${addressTaken}: its record and renewal timer are on it.`,
      "warn",
    ),
  );
  console.log("");
}

/** The review's command lines: always for `--dry-run` (looking IS the point) and off a terminal (a log someone
 * reads later); a person about to say yes gets one line per step: fifteen steps of apt and compose argv read as a
 * wall, not as a question. */
function reviewDetail(caps: Capabilities, parsed: ParsedArgs): boolean {
  return parsed.dryRun || !caps.interactive;
}

// The command

export async function run(args: string[], deps: InitDeps = {}): Promise<number> {
  // The terminal, once (plan §10b).
  const term = resolveTerminal(args, deps, deps.env ?? {});
  return withRunnerGuard("foxden init", args, term.caps, () => runInit(args, deps, term));
}

/** The port `--host` declared, outright or via its ssh-config alias: ssh dials
 * it, so the firewall must keep it. Null: the plan asks the box's `sshd -T`. */
async function declaredSshPort(host: string, localFs: FsPort, env: Record<string, string | undefined>): Promise<number | null> {
  const parsed = parseHost(host);
  if (!parsed) return null;
  if (parsed.port !== undefined) return parsed.port;
  const alias = parsed.destination.slice(parsed.destination.indexOf("@") + 1);
  const entry = (await readSshHosts(localFs, env)).find((h) => h.alias === alias);
  return entry?.port ?? null;
}

async function runInit(args: string[], deps: InitDeps, term: Term): Promise<number> {
  if (wantsHelp(args)) {
    return emitHelp(args, "init", USAGE, term.caps);
  }
  // Answer flags come from the step registry, so a new step cannot fall out of
  // sync; `--dryrun` is refused rather than quietly installing for real.
  const badFlag = flagFailure("foxden init", args, term.caps, {
    boolean: ["--dry-run", "--force", "--resume", "--reset-firewall", "--no-ip-lookup"],
    valued: [
      "--products",
      "--tier",
      "--tls-mode",
      "--install-dir",
      "--config",
      "--env-file",
      ...STEPS.map((step) => step.flag),
    ],
    // Every answer is a flag; a bare word is a mistake, not a product.
    positionals: 0,
  });
  if (badFlag !== null) return badFlag;
  const sleep = deps.sleep ?? defaultSleep;
  // Nothing below reads `process` (plan §10b); no env passed means empty, not this box's.
  let runEnv: Env = deps.env ?? {};
  const hostname = deps.hostname ?? osHostname;
  const offline = isOffline(args, runEnv);

  // No box yet, and a person at the keyboard on what looks like a server (SSH'd into Linux, no desktop, not CI or
  // WSL): offer this machine first. Asked, never assumed, a Linux workstation is not a box (audit 20.F3).
  const noBox = () =>
    deps.runner === undefined &&
    connectsFirst({ hasHost: splitTarget(args).host !== undefined, caps: term.caps, json: args.includes("--json"), env: runEnv });
  const operatorFs = deps.localFs ?? new RealFs();
  // `FOXDEN_LOCAL=0` is the operator saying no to detection: nothing is offered.
  if (noBox() && runEnv.FOXDEN_LOCAL === undefined && (await looksLikeServer(runEnv, term.caps.platform, operatorFs))) {
    const here = await (deps.ask ?? clackAsk).confirm({
      message: `This looks like a server (${hostname()}, reached over SSH). Install here?`,
      initialValue: true,
    });
    if (cancelled(here)) return 130;
    if (here === true) runEnv = { ...runEnv, FOXDEN_LOCAL: "1" };
  }
  // No box yet, and a person at the keyboard: ask what they want first (src/opener.ts), then run the existing commands
  // it picks. Skipped by `asksIntent`'s flags, by a situation that is not empty, and where nothing can dispatch.
  const opener = deps.dispatch === undefined ? undefined : (deps.opener ?? (deps.connect === undefined ? openWithIntent : undefined));
  let intent: OpenerOutcome = { kind: "skip" };
  if (noBox() && opener !== undefined) {
    intent = await opener({ args, hasHost: false, caps: term.caps, env: runEnv, fs: operatorFs, ask: deps.ask ?? clackAsk });
    if (intent.kind === "cancelled") return 130;
  }
  if (intent.kind === "run") {
    const dispatch = deps.dispatch!;
    const steps = intent.steps;
    const installs = steps.at(-1)?.[0] === "init";
    const switches = args.filter((a) => a === "--offline" || a === "--no-anim");
    const startedAt = new Date().toISOString();
    for (const step of installs ? steps.slice(0, -1) : steps) {
      // Only the commands that take init's switches get them: `try` and `doctor` would refuse an `--offline`.
      const code = await dispatch(step[0] === "connect" || step[0] === "cloud" ? [...step, ...switches] : step);
      if (code !== 0) return code;
    }
    if (!installs) return 0;
    args = await withSavedConnection(args, operatorFs, runEnv, term.caps);
    // A server just rented was sized for the products asked: install those, and take its free address.
    const host = splitTarget(args).host;
    const cloud = cloudDir(runEnv);
    if (intent.intent === "rent" && host !== undefined && cloud !== null) {
      args = await answersFromRent(args, operatorFs, cloud, host, startedAt, runEnv);
    }
    if (intent.products !== null && !args.some((a) => a === "--products" || a.startsWith("--products="))) {
      args = [...args, "--products", intent.products.join(",")];
    }
    note("", undefined, term.caps);
  } else if (noBox()) {
    note(paint(term.caps, "No server connected yet. Pick the one to install on.", "dim"), undefined, term.caps);
    // A server rented from that picker is sized for these products, and carries init's switches with it.
    const products = parseProductsFlag(args, {});
    const switches = args.filter((a) => a === "--offline" || a === "--no-anim");
    const connect =
      deps.connect ??
      (async (caps: Capabilities, env: Env) =>
        (await import("../connect.ts")).run(["connect", ...switches], { caps, env, forInit: products !== undefined ? { products } : {} }));
    const startedAt = new Date().toISOString();
    const connected = await connect(term.caps, runEnv);
    if (connected !== 0) return connected;
    args = await withSavedConnection(args, operatorFs, runEnv, term.caps);
    // A server `foxden cloud` rented just now, in that picker, was sized for its products: install those, not ask
    // again. One rented on another day is a box like any other, and init asks.
    const host = splitTarget(args).host;
    const cloud = cloudDir(runEnv);
    if (host !== undefined && cloud !== null && products === undefined) {
      args = await answersFromRent(args, operatorFs, cloud, host, startedAt, runEnv);
    }
    note("", undefined, term.caps);
  }
  const product = productOrRefuse(args, term.caps, runEnv);
  if (!product) return 2;
  const { caps } = term;
  // With no box connected the local machine is the target and a Mac/Windows
  // cannot be one: say so before five questions. Real local runner only.
  const refused = refuseOnLaptop({
    command: "foxden init",
    verb: "installs onto",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: args.includes("--json"),
    caps,
    env: runEnv,
  });

  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const fetchImpl = deps.fetchImpl ?? product.target.fetchImpl;
  // `--config`/`--*-file` are the operator's files, read where the operator is:
  // never from the box being installed.
  const localFs = deps.localFs ?? deps.fs ?? new RealFs();
  const host = product.target.host ?? hostname();
  // The port we came in on, so a firewall reset re-allows it (ufw's OpenSSH
  // profile is 22 only).
  const sshPort = product.target.host ? await declaredSshPort(product.target.host, localFs, runEnv) : null;
  // The firewall rung reads THIS process's sshd variables; over `--host` that is
  // the laptop's session (SB1.5). Empty, then: the plan asks the box's `sshd -T`.
  const firewallEnv: SshEnv = product.target.host ? {} : runEnv;
  const parsed = parseArgs(product.rest);
  const rentedCloud = cloudDir(runEnv);
  const ask = deps.ask ?? clackAsk;

  // --env-file: read and vetted once before the product step (it may carry
  // FOXDEN_PRODUCTS); the live environment still wins over it (steps.ts).
  let envFileVars: Record<string, string> | undefined;
  if (parsed.envFile !== undefined) {
    try {
      envFileVars = await loadEnvFile(localFs, parsed.envFile, deps.readStdin ?? readAllStdin, STEPS, (line) => note(line, undefined, caps));
    } catch (err) {
      if (!(err instanceof InitConfigError)) throw err;
      note(err.message, undefined, term.caps);
      if (parsed.json) emitJson({ ok: false, error: err.message });
      return 2;
    }
  }
  const env = envWithFile(runEnv, envFileVars);
  // The certificate policy is an answer like the others: its flag, else FOXDEN_TLS_MODE in the shell or the file. An
  // --env-file carrying it was refused as "sets FOXDEN_TLS_MODE, which nothing reads".
  parsed.tlsMode ??= env.FOXDEN_TLS_MODE?.trim() || undefined;

  // --- 0. Products (Phase 2, §7 screen 1) ---------------------------------
  // Probed up front ONLY for the interactive catalog's fit column.
  let box: BoxResources = { vcpu: null, ramGb: null, freeDiskGb: null };
  if (caps.interactive) box = await readBoxResources(runner, term);
  // `--resume` continues the selection the stopped run made, rather than offering the catalog again with nothing
  // ticked (a newcomer resuming a Library install had to find and tick Vulpes again).
  const resumedIds = parseProductsFlag(args, env) === undefined ? await resumedProducts(fs, parsed) : null;
  if (resumedIds !== null) {
    note(`foxden init --resume: continuing the install of ${resumedIds.map((id) => loadManifest(id).name).join(" and ")}`, undefined, caps);
  }
  const selection = await resolveProducts({
    args: resumedIds !== null ? [...args, "--products", resumedIds.join(",")] : args,
    env,
    caps,
    box,
    prompt: deps.selectPrompt,
    note: (line) => note(line, undefined, term.caps),
    motion: term.allowMotion,
  });
  if (!selection.ok) {
    // `init --json --non-interactive` used to exit 2 with EMPTY stdout here.
    return failJson(parsed.json, selection.message, { code: selection.exitCode, caps: term.caps });
  }

  // --- 0b. Prerequisites (§6 step 1): before any preflight -----------------
  // After the product step: the rows are the selection's.
  const selected = selection.ids.map((id) => loadManifest(id));
  if (parsed.tlsMode !== undefined) {
    try { resolveTlsMode(parsed.tlsMode, null); } catch (error) {
      return failJson(parsed.json, (error as Error).message, { caps, code: 2 });
    }
    if (selection.ids.length === 1 && selection.ids[0] === "recall") {
      return failJson(parsed.json, "--tls-mode is supported by the shared ingress. Select arctic,admin for a private-network Arctic installation.", { caps, code: 2 });
    }
  }
  if (!parsed.tier && selection.ids.length === 1 && selection.ids[0] === "recall" && product.target.host && rentedCloud) {
    parsed.tier = await tierForHost(localFs, rentedCloud, product.target.host) ?? undefined;
  }
  if (parsed.tier !== undefined && !(selection.ids.length === 1 && selection.ids[0] === "recall")) {
    return failJson(parsed.json, "foxden init: --tier requires an Arctic-only installation", { caps, code: 2 });
  }
  // The registry login is looked for once, before anything asks for it.
  const pullPair = await findPullPair({ manifests: selected, boxFs: fs, localFs, env, args, caps });
  showPrerequisites(term, parsed, selected, product.target.host !== null, { args, env, pullPair });

  if (!(selection.ids.length === 1 && selection.ids[0] === "recall")) {
    return runMulti(selection.ids, args, parsed, term, box, {
      runner,
      fs,
      localFs,
      remote: product.target.host !== null,
      fetchImpl,
      sleep,
      prompt: deps.prompt,
      confirm: deps.confirm,
      ask,
      dnsProbe: deps.dnsProbe,
      hostedFetch: deps.hostedFetch,
      hostedWaits: deps.hostedWaits,
      host,
      hostname,
      sshPort,
      firewallEnv,
      env,
      offline,
      stackSource: stackSourceLabel(),
      pullPair,
      ...(envFileVars !== undefined ? { envFile: envFileVars } : {}),
    });
  }

  const compiled = loadManifest(selection.ids[0]!);
  const installDir = parsed.installDir ?? compiled.installDir;
  // Re-rooted once, here: every `<installDir>/…` path the manifest states:
  // the bot's last-auth marker among them: must be the dir this run installs
  // into, or preflight and the hand-over describe a directory nobody used.
  const manifest = manifestAt(compiled, installDir);
  const statePath = `${installDir}/${STATE_FILE}`;

  // --- 1. Preflight, the box half: BEFORE the first question (11.9) ------
  // Every box fact is decided before anything is typed; the box is probed ONCE,
  // the domain half filled in later. Only where there is an interview to
  // protect, and the gate is on the PROBE, not just the refusal: gating only
  // the refusal cost a script ~40 SSH round trips before its argv was judged,
  // and hung CI against an unroutable host. Both orders refuse before mutating.
  let boxFacts: Facts | null = null;
  if (caps.interactive) {
    const climb = wizardLadder(term, [{ id: manifest.id, label: `running preflight checks on ${host}` }]);
    climb.start(manifest.id);
    boxFacts = await gatherFacts({ runner, fs, manifest, installDir, fetchImpl });
    const boxChecks = runChecks(boxFacts, manifest, { noIpLookup: true });
    const boxBlocking = boxChecks.filter((c) => c.status === "fail" && ANSWER_INDEPENDENT_BLOCKING.has(c.id));
    if (boxBlocking.length > 0) {
      climb.fail(manifest.id, `${manifest.name}: ${checksFailed(boxBlocking.length)}`);
      if (!parsed.json) renderChecks(caps, judgeable(boxChecks));
      return refuse(term, parsed.json, refusePreflightMessage([{ label: manifest.name, failed: boxBlocking }]), {
        ok: false,
        phase: "preflight",
        checks: judgeable(boxChecks),
      });
    }
    climb.done(manifest.id, `${manifest.name}: this box checks out`);
  }

  // --- 2. Questions: only the steps this selection needs -----------------
  // Same selection filter as the multi path: another product's question must
  // never surface in an Arctic install.
  const asked = await interview(term, parsed, {
    ...(await resumedAnswers(fs, statePath, parsed)),
    args,
    env,
    localFs,
    boxFs: fs,
    boxHost: product.target.host,
    footerHost: host,
    manifests: [manifest],
    ...(envFileVars !== undefined ? { envFile: envFileVars } : {}),
    prompt: deps.prompt,
    ask,
    pullPair,
    dnsGate: makeDnsGate(term, {
      runner,
      ask,
      sleep,
      probe: deps.dnsProbe,
      noIpLookup: parsed.noIpLookup,
      host: product.target.host,
      addrs: () => boxFacts?.interfaceAddrs ?? [],
      names: (domain) => [domain],
      save: (soFar) => saveBeforeInstall(fs, statePath, soFar),
    }),
    offline,
    freeAddress: makeFreeAddress(term, {
      runner,
      boxFs: fs,
      localFs,
      env: runEnv,
      host: product.target.host,
      noIpLookup: parsed.noIpLookup,
      sleep,
      fetch: deps.hostedFetch,
      probe: deps.dnsProbe,
      waits: deps.hostedWaits,
    }),
    freeAddressGiven: () => freeAddressGiven({ localFs, env: runEnv, caps: term.caps, fetch: deps.hostedFetch ?? fetch }),
  });
  if (typeof asked === "number") return asked;
  const { answers } = asked;

  // --- 3. Preflight, the answer half, reported with the box half (§4.4) ---
  // Still one screen: the box rows print beside the domain rows.
  const preflight = wizardLadder(term, [{ id: manifest.id, label: `checking DNS for ${answers.domain}` }]);
  preflight.start(manifest.id);
  // Gathered above interactively; one gather either way.
  const gathered = boxFacts ?? (await gatherFacts({ runner, fs, manifest, installDir, fetchImpl }));
  const resolvedFacts = await domainFacts(gathered, manifest, answers.domain);
  // The public-IP lookup is announced with a `note`, so the block settles first.
  preflight.stop();
  const facts = await withPublicIp(runner, resolvedFacts, answers.domain, caps, { noIpLookup: parsed.noIpLookup });
  const checks = runChecks(facts, manifest, { domain: answers.domain, noIpLookup: parsed.noIpLookup });
  const blockingFailures = checks.filter((c) => c.status === "fail" && BLOCKING_CHECKS.has(c.id));

  if (!parsed.json) renderChecks(caps, checks);
  if (blockingFailures.length > 0) {
    return refuse(term, parsed.json, refusePreflightMessage([{ label: manifest.name, failed: blockingFailures }], asked.addressTaken), {
      ok: false,
      phase: "preflight",
      checks,
    });
  }

  const initFacts = await initFactsFor(fs, manifest, facts, () => cronMarkersPresent(runner), answers.backupPassphraseFile);
  const capacity = installCapacity(manifest, {
    vcpu: facts.nproc,
    ramGb: facts.ramBytes === null ? null : facts.ramBytes / BYTES_PER_GB,
    freeDiskGb: facts.diskAvailBytes === null ? null : facts.diskAvailBytes / BYTES_PER_GB,
  }, facts.envValues, facts.envFileExists, parsed.tier);
  if ("error" in capacity) return failJson(parsed.json, `foxden init: ${capacity.error}`, { caps, code: 2 });
  initFacts.tier = capacity.tier;
  if (!parsed.json && capacity.tier === "fleet-8") note("Eight simultaneous meetings are an unvalidated configuration target. Load-test before production use.", "warn", caps);

  // TAG resolves BEFORE the plan so the review names the commit; without it the
  // env step seeds TAG=latest and says so. `--offline` skips the walk.
  const tag = await resolveInstallTag({ manifest, answers, fetchImpl, offline });
  const pullRefused = registryRefusal(manifest, answers, tag);
  if (pullRefused) return refuse(term, parsed.json, pullRefused, { ok: false, phase: "registry" });
  const plan = buildPlan(manifest, answers, initFacts, {
    installDir,
    force: parsed.force,
    resetFirewall: parsed.resetFirewall,
    sshPort,
    env: firewallEnv,
    tag,
    importedFiles: asked.imported,
  });

  const stackSource = stackSourceLabel();
  if (!parsed.json) renderReview(caps, plan.steps, installDir, plan.newSecretKeys, parsed.config, parsed.envFile, stackSource, reviewDetail(caps, parsed), asked.addressTaken, asked.sources);

  if (parsed.dryRun) {
    note("foxden init --dry-run: nothing was applied.", undefined, term.caps);
    if (parsed.json) {
      emitJson({
        ok: true,
        dryRun: true,
        installDir,
        stackSource,
        configPath: parsed.config ?? null,
        tier: initFacts.tier,
        overlay: plan.overlayId,
        composeFiles: plan.composeFiles,
        plan: plan.steps.map(stepDoc),
      });
    }
    return 0;
  }

  const stop = await confirmApply(caps, parsed, host, deps.confirm ?? askConfirm, asked.addressTaken);
  if (stop !== null) return stop;

  // The state file lands after the FIRST completed step, before staging would
  // create the install dir.
  await fs.mkdir(installDir);
  const resume = await resumeState(fs, statePath, parsed, answers, asked.steps, caps);
  if (typeof resume === "number") return resume;
  const ctx = execContext(runner, fs, fetchImpl, sleep);
  const applied = await applySteps(term, parsed, plan.steps, resume, ctx, runner, statePath, host);
  if (typeof applied === "number") return applied;

  // Remember WHERE it went, so every operate command afterwards finds it
  // without `--install-dir` (install-record.ts). Best effort: an install that
  // worked is not reported as failed because this file could not be written.
  await recordInstall(fs, manifest.id, installDir);

  const handover = {
    url: `https://${answers.domain}`,
    basicAuthUser: answers.basicAuthUser ?? "",
    installDir,
    composeFiles: plan.composeFiles,
    overlay: plan.overlayId,
    tier: initFacts.tier,
    backupCron: manifest.backup.cron,
    backupPassphraseFile: answers.backupPassphraseFile ?? "",
    unrecoverableSecrets: [...plan.generatedKeys, "ARCTIC_BASIC_AUTH_HASH"],
    // The link Arctic's first screen asks for (/signin?setup=<token>): without it the operator had to read the token
    // off the box. Null when a sign-in provider is the door.
    setupUrl: await setupUrlOnBox(fs, manifest, signInFor(manifest, answers, asked.sources), `https://${answers.domain}`, installDir),
  };

  if (parsed.json) {
    emitJson({ ok: true, installDir, applied, handover });
    return 0;
  }

  await splash(term);
  console.log("");
  console.log(`== ${manifest.name} is up ==`);
  console.log("");
  console.log(`  URL:        ${handover.url}  (the first load may take ~30s while Caddy`);
  console.log("              obtains the Let's Encrypt certificate)");
  if (asked.sources.basicAuthPass === "generated") {
    // Made at Enter, kept only as a hash: this line is the one place it is shown (signInFor, handover.ts).
    console.log(`  Basic-Auth: ${handover.basicAuthUser} / ${paint(caps, answers.basicAuthPass ?? "", "accent")}`);
    console.log(paint(caps, "              foxden made this password and keeps only its hash; write it down now", "warn"));
  } else {
    console.log(`  Basic-Auth: ${handover.basicAuthUser} / (the password you just set)`);
  }
  if (handover.setupUrl) {
    console.log(`  Setup link: ${paint(caps, handover.setupUrl, "accent")}`);
    console.log(paint(caps, `              it creates the first account; keep it private. foxden console link prints it again`, "dim"));
  }
  console.log(`  Compose:    cd ${installDir} && docker compose ${plan.composeFiles.map((f) => `-f ${f}`).join(" ")} ps`);
  if (plan.overlayId) {
    console.log(
      paint(caps, `  Overlay:    ${plan.overlayId} (this box fits the "${initFacts.tier}" tier)`, "dim"),
    );
  }
  console.log("");
  console.log("Next steps:");
  console.log("");
  console.log(
    handover.setupUrl
      ? "  1. Open the setup link above, pass the Basic-Auth gate, and create the first account."
      : `  1. Open ${handover.url} and sign in with the Basic-Auth credentials.`,
  );
  console.log("  2. Settings → Connect bot account (a live Chromium opens over noVNC at");
  console.log(`     ${handover.url}/bot-connect/): sign in a dedicated Workspace account.`);
  console.log("  3. Send the bot to a real meeting link from the home screen.");
  console.log("  4. Settings → Updates shows (and moves) the version this box runs.");
  console.log("");
  console.log(`  Yours: this box, the domain, the database, and every secret in ${installDir}/.env`);
  console.log("  Ours:  the container images, pulled under your licence");
  console.log("");
  console.log(
    paint(
      caps,
      `  ${symbol(caps, "warn")} These secrets exist only on this box and cannot be recovered if it is lost:\n` +
        `      ${handover.unrecoverableSecrets.join(", ")} (in ${installDir}/.env, mode 0600)\n` +
        `      ${handover.backupPassphraseFile} (the only key to every backup)\n` +
        "    Escrow them in your own secret manager today.",
      "warn",
    ),
  );
  console.log("");
  console.log(`  Backups: ${handover.backupCron} nightly, encrypted; prove one restores with \`foxden backup --now\`, then \`foxden backup --verify\``);
  console.log("");

  return 0;
}

// The multi-product path (Phase 2): per-product plans + the shared Caddy
// ingress epilogue. Its own function because the single-Arctic flow above is
// under a golden parity diff with install.sh and stays byte-identical.

const MULTI_STATE_DIR = "/opt/foxden";

interface MultiDeps {
  runner: CommandRunner;
  fs: FsPort;
  /** THIS machine's filesystem: the operator's own files (`--*-file`, a
   * `boxPath` answer) are read here, never off the box. */
  localFs: FsPort;
  /** Is the box a different machine? Decides whether path answers are settled. */
  remote: boolean;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  prompt?: Parameters<typeof resolveAnswers>[0]["prompt"];
  confirm?: ConfirmFn;
  /** The command's `ask`, for the one "optional extras?" question. */
  ask: Ask;
  /** Test seam for the DNS gate's lookups (`InitDeps.dnsProbe`). */
  dnsProbe: ((name: string) => Promise<string[] | null>) | undefined;
  /** Test seams for the free address (`InitDeps.hostedFetch`, `hostedWaits`). */
  hostedFetch: FetchLike | undefined;
  hostedWaits: { pollMs: number; giveUpMs: number } | undefined;
  /** The box the plan is about to touch, for the confirmation. */
  host: string;
  /** This machine's name, for the footer (see `InitDeps.hostname`). */
  hostname: () => string;
  /** `--offline` / `FOXDEN_OFFLINE`, decided once in `runInit`. */
  offline: boolean;
  /** `stackSourceLabel()`, for the review screen and the dry-run document. */
  stackSource: string;
  /** The port this session reached the box on: see `firewallArgvs`. */
  sshPort: number | null;
  /** Where the firewall step may read sshd's variables: nothing over `--host`. */
  firewallEnv: SshEnv;
  /** What answers resolve against: the process's, backed by `--env-file`. */
  env: Record<string, string | undefined>;
  /** `--env-file`'s own rung, for the answer sources. */
  envFile?: Record<string, string>;
  /** The registry login found on the box or this machine (detect.ts), answering both registry steps. */
  pullPair: FoundPullPair | null;
}

async function runMulti(
  ids: string[],
  args: string[],
  parsed: ParsedArgs,
  term: Term,
  box: BoxResources,
  deps: MultiDeps,
): Promise<number> {
  const { runner, fs, fetchImpl, sleep } = deps;
  const { caps } = term;
  const runStartedAt = Date.now();
  const manifests: Manifest[] = ids.map((id) => loadManifest(id)).map((m) =>
    m.id === "recall" && ids.length > 1 ? sharedManifest(m) : m);
  const statePath = `${MULTI_STATE_DIR}/${STATE_FILE}`;

  // --- 1. Preflight, the box half: BEFORE the first question (11.9) ------
  // Sizing and every box-level check decided before anything is typed, so no
  // interview is thrown away. Probed ONCE per product (see domainFacts).
  if (box.vcpu === null && box.ramGb === null && box.freeDiskGb === null) {
    box = await readBoxResources(runner, term);
  }
  // Discover installed siblings before sizing: adding a product must leave
  // room for the applications and routes already on this server.
  const installedShared: Manifest[] = [];
  const installedIds: string[] = [];
  let installedArctic: { manifest: Manifest; envValues: Record<string, string> } | undefined;
  let selectedArcticValues: Record<string, string> | undefined;
  for (const id of MANIFEST_IDS) {
    const m = loadManifest(id);
    const envPath = `${m.installDir}/.env`;
    if (!(await fs.exists(envPath))) continue;
    installedIds.push(id);
    if (id === "recall") {
      const envValues = Object.fromEntries(readEnvValues(await fs.readFile(envPath)));
      if (ids.includes(id)) selectedArcticValues = envValues;
      else installedArctic = { manifest: m, envValues };
    } else if (!ids.includes(id) && m.ingress.mode === "shared") installedShared.push(m);
  }
  let sizing: ReturnType<typeof assessSelection>;
  try {
    sizing = combinedCapacity([...manifests, ...installedShared, ...(installedArctic ? [installedArctic.manifest] : [])],
      box, selectedArcticValues ?? installedArctic?.envValues, installedIds);
  } catch (error) {
    return refuse(term, parsed.json, (error as Error).message, { ok: false, phase: "sizing" });
  }
  if (!parsed.json) {
    for (const p of sizing.products) {
      const [kind, role] = p.verdict === "fit" ? (["ok", "ok"] as const) : p.verdict === "headroom-warn" ? (["warn", "warn"] as const) : (["fail", "error"] as const);
      console.log(paint(caps, `${symbol(caps, kind)} ${p.name}: ${fitLabel(p, caps.unicode)} (tier ${p.tier.id})`, role));
    }
  }
  if (sizing.verdict === "refuse") {
    return refuse(term, parsed.json, refuseSizingMessage(sizing, box), { ok: false, phase: "sizing", sizing });
  }
  // The BOX-level check per-product ones structurally cannot make (checkIngressPorts).
  const probeIngress = async () =>
    checkIngressPorts(runner, manifests, await psNames(runner).catch(() => []), await ingressCaddyIsUp(runner));
  /** Refuses with every failed blocking check, grouped by what it is about; null when none failed. */
  const refuseGrouped = (rows: ReadonlyArray<{ product: string; checks: CheckResult[] }>, blocking: ReadonlySet<string>) => {
    const groups = rows
      .map((r) => ({ label: r.product, failed: r.checks.filter((c) => c.status === "fail" && blocking.has(c.id)) }))
      .filter((g) => g.failed.length > 0);
    if (groups.length === 0) return null;
    return refuse(term, parsed.json, refusePreflightMessage(groups, addressTaken), { ok: false, phase: "preflight", products: rows });
  };

  /** The free address this run was given, once the questions are answered (`interview`). */
  let addressTaken: string | null = null;
  // The gate is on the PROBE: see the single-product path.
  const boxFactsById: Record<string, Facts> = {};
  const boxRows: Array<{ product: string; checks: CheckResult[] }> = [];
  let ingressPorts: CheckResult | null = null;
  if (caps.interactive) {
    // One ladder: a rung per product, then the box's shared ingress.
    const climb = wizardLadder(term, [
      ...manifests.map((m) => ({ id: m.id, label: `preflight: ${m.name}` })),
      { id: INGRESS_STEP, label: "preflight: the box's shared ingress (80/443)" },
    ]);
    for (const manifest of manifests) {
      climb.start(manifest.id);
      const facts = await gatherFacts({ runner, fs, manifest, installDir: manifest.installDir, fetchImpl, registry: givenRegistry(manifest, deps.env) });
      boxFactsById[manifest.id] = facts;
      const checks = judgeable(runChecks(facts, manifest, { noIpLookup: true }));
      boxRows.push({ product: manifest.name, checks });
      const failed = checks.filter((c) => c.status === "fail" && ANSWER_INDEPENDENT_BLOCKING.has(c.id)).length;
      if (failed > 0) climb.fail(manifest.id, `${manifest.name}: ${checksFailed(failed)}`);
      else climb.done(manifest.id, `${manifest.name}: this box checks out`);
      // The rest is still probed so the refusal names every failure at once.
    }

    climb.start(INGRESS_STEP);
    ingressPorts = await probeIngress();
    if (ingressPorts?.status === "fail" && ANSWER_INDEPENDENT_BLOCKING.has(ingressPorts.id)) {
      boxRows.push({ product: "This box", checks: [ingressPorts] });
      climb.fail(INGRESS_STEP, `This box: ${checksFailed(1)}`);
    } else {
      climb.done(INGRESS_STEP, ingressPorts ? "This box: 80 and 443 are free for the shared ingress" : "This box: no shared ingress needed");
    }
  }

  if (boxRows.some((r) => r.checks.some((c) => c.status === "fail" && ANSWER_INDEPENDENT_BLOCKING.has(c.id)))) {
    if (!parsed.json) {
      for (const group of boxRows) {
        console.log(`\n${group.product}:`);
        renderChecks(caps, group.checks);
      }
    }
    return refuseGrouped(boxRows, ANSWER_INDEPENDENT_BLOCKING)!;
  }

  const asked = await interview(term, parsed, {
    ...(await resumedAnswers(fs, statePath, parsed)),
    args,
    env: deps.env,
    localFs: deps.localFs,
    boxFs: fs,
    boxHost: deps.remote ? deps.host : null,
    footerHost: deps.hostname(),
    manifests,
    ...(deps.envFile !== undefined ? { envFile: deps.envFile } : {}),
    prompt: deps.prompt,
    ask: deps.ask,
    pullPair: deps.pullPair,
    dnsGate: makeDnsGate(term, {
      runner,
      ask: deps.ask,
      sleep,
      probe: deps.dnsProbe,
      noIpLookup: parsed.noIpLookup,
      host: deps.remote ? deps.host : null,
      addrs: () => Object.values(boxFactsById).flatMap((f) => f.interfaceAddrs),
      names: (domain) => manifests.map((m) => productHost(m, domain)),
      save: (soFar) => saveBeforeInstall(fs, statePath, soFar, ids),
    }),
    offline: deps.offline,
    freeAddress: makeFreeAddress(term, {
      runner,
      boxFs: fs,
      localFs: deps.localFs,
      env: deps.env,
      host: deps.remote ? deps.host : null,
      noIpLookup: parsed.noIpLookup,
      sleep,
      fetch: deps.hostedFetch,
      probe: deps.dnsProbe,
      waits: deps.hostedWaits,
    }),
    freeAddressGiven: () => freeAddressGiven({ localFs: deps.localFs, env: deps.env, caps: term.caps, fetch: deps.hostedFetch ?? fetch }),
  });
  if (typeof asked === "number") return asked;
  const { answers, steps, sources } = asked;
  addressTaken = asked.addressTaken;

  // --- 3. Preflight, the answer half, reported with the box half (§4.4) ---
  // One screen: the box rows gathered above print beside the domain rows.
  const factsById: Record<string, Facts> = {};
  const allChecks: Array<{ product: string; checks: CheckResult[] }> = [];
  // One ladder PER product: `stop()` finishes a ladder, so a shared block drew
  // only the first rung. Stopped, not settled: the announced public-IP lookup
  // (a `note`) may still write.
  for (const manifest of manifests) {
    const host = productHost(manifest, answers.domain ?? "");
    const dnsClimb = wizardLadder(term, [{ id: manifest.id, label: `preflight: ${manifest.name} (${host})` }]);
    dnsClimb.start(manifest.id);
    // Gathered above interactively; the first visit otherwise.
    const gathered =
      boxFactsById[manifest.id] ??
      (await gatherFacts({ runner, fs, manifest, installDir: manifest.installDir, fetchImpl, registry: givenRegistry(manifest, deps.env) }));
    const resolvedFacts = await domainFacts(gathered, manifest, host);
    dnsClimb.stop();
    const facts = await withPublicIp(runner, resolvedFacts, host, caps, { noIpLookup: parsed.noIpLookup });
    factsById[manifest.id] = facts;
    const checks = runChecks(facts, manifest, { domain: host, noIpLookup: parsed.noIpLookup });
    allChecks.push({ product: manifest.name, checks });
    if (!parsed.json) {
      console.log(`\n${manifest.name} (${host}):`);
      renderChecks(caps, checks);
    }
  }

  // Non-interactive: the shared-ingress check happens here, after argv is
  // judged. Never skipped: an occupied 80/443 must stop the install (16-HIGH 5).
  ingressPorts ??= await probeIngress();
  if (ingressPorts) {
    allChecks.push({ product: "This box", checks: [ingressPorts] });
    if (!parsed.json) {
      console.log("\nThis box (shared ingress):");
      renderChecks(caps, [ingressPorts]);
    }
  }
  const refused = refuseGrouped(allChecks, BLOCKING_CHECKS);
  if (refused !== null) return refused;

  const cronMarkers = await cronMarkersPresent(runner);

  const inputs: ProductPlanInput[] = [];
  const { offline } = deps;
  for (const manifest of manifests) {
    const facts = factsById[manifest.id]!;
    const passphrase = passphraseFileFor(manifest.id, answers, facts.envValues);
    const initFacts = await initFactsFor(fs, manifest, facts, async () => cronMarkers, passphrase);
    // The pin, resolved before the plan.
    const registry = givenRegistry(manifest, deps.env);
    const tag = await resolveInstallTag({ manifest, answers, fetchImpl, offline, ...(registry ? { registry } : {}) });
    const pullRefused = registryRefusal(manifest, answers, tag);
    if (pullRefused) return refuse(term, parsed.json, pullRefused, { ok: false, phase: "registry" });
    inputs.push({
      manifest,
      facts: { ...initFacts, tier: sizing.products.find((p) => p.id === manifest.id)!.tier.id },
      options: {
        installDir: manifest.installDir,
        resetFirewall: parsed.resetFirewall,
        force: parsed.force,
        sshPort: deps.sshPort,
        env: deps.firewallEnv,
        tag,
        importedFiles: asked.imported,
        ...(registry ? { registry } : {}),
      },
    });
  }
  const ingressInstalled = await fs.exists(`${INGRESS_DIR}/docker-compose.yml`);
  let multi: MultiPlan;
  let tlsMode: TlsMode = "public";
  try {
    const caddyPath = `${INGRESS_DIR}/Caddyfile`;
    const previousCaddy = await fs.exists(caddyPath) ? await fs.readFile(caddyPath) : null;
    tlsMode = resolveTlsMode(parsed.tlsMode, previousCaddy);
    if (ingressInstalled && previousCaddy === null) throw new Error("The installed shared proxy has no Caddyfile. Restore its certificate policy before running init.");
    multi = buildMultiPlan(inputs, answers, { installedShared, installedArctic, ingressInstalled, box, tlsMode });
  } catch (error) {
    return refuse(term, parsed.json, (error as Error).message, { ok: false, phase: "plan" });
  }

  if (!parsed.json) {
    const detail = reviewDetail(caps, parsed);
    const once = (step: PlanStep) => {
      console.log(`  ${symbol(caps, "ok")} ${step.title}`);
      if (detail) for (const line of step.preview) console.log(paint(caps, `        ${line}`, "dim"));
    };
    console.log("\nFirewall (once for the whole box, before any product):");
    once(multi.firewallStep);
    for (const p of multi.products) {
      renderReview(caps, p.plan.steps, p.installDir, p.plan.newSecretKeys, parsed.config, parsed.envFile, deps.stackSource, detail, addressTaken, sources);
    }
    if (multi.ingressSteps) {
      console.log("Shared ingress (once for the whole box):");
      multi.ingressSteps.forEach(once);
      console.log("");
    }
    if (multi.siblingSteps.length > 0) {
      console.log("The products already here, told about the new ones:");
      multi.siblingSteps.forEach(once);
      console.log("");
    }
  }

  if (parsed.dryRun) {
    note("foxden init --dry-run: nothing was applied.", undefined, term.caps);
    if (parsed.json) {
      const brief = (s: PlanStep) => ({ id: s.id, title: s.title, preview: s.preview });
      emitJson({
        ok: true,
        dryRun: true,
        firewall: brief(multi.firewallStep),
        products: multi.products.map((p) => ({
          id: p.id,
          url: p.url,
          installDir: p.installDir,
          overlay: p.plan.overlayId,
          composeFiles: p.plan.composeFiles,
          plan: p.plan.steps.map(stepDoc),
        })),
        ingress: multi.ingressSteps?.map(brief) ?? null,
        siblings: multi.siblingSteps.map(brief),
      });
    }
    return 0;
  }

  const stop = await confirmApply(caps, parsed, deps.host, deps.confirm ?? askConfirm, addressTaken);
  if (stop !== null) return stop;

  await fs.mkdir(MULTI_STATE_DIR);
  const existing = inputs.filter((i) => i.facts.envExists).map((i) => i.manifest.id);
  const resume = await resumeState(fs, statePath, parsed, answers, steps, caps, ids, existing);
  if (typeof resume === "number") return resume;
  const allSteps: PlanStep[] = [
    multi.firewallStep,
    ...multi.products.flatMap((p) => p.plan.steps),
    ...(multi.ingressSteps ?? []),
    ...multi.siblingSteps,
  ];
  const applied = await applySteps(term, parsed, allSteps, resume, execContext(runner, fs, fetchImpl, sleep), runner, statePath);
  if (typeof applied === "number") return applied;

  // Same record as the single-product path (install-record.ts).
  for (const p of multi.products) await recordInstall(fs, p.id, p.installDir);

  // What the products now agree on is typed once from here on (/etc/foxden/suite.env); `foxden suite` shows it.
  await adoptInstalled(fs);

  const certificates = certificateWait(term, parsed.json, sleep);
  const handover = await gatherHandover({
    products: multi.products.map((p) => ({
      id: p.id,
      name: p.name,
      url: p.url,
      installDir: p.installDir,
      generatedKeys: p.plan.generatedKeys,
      backupPassphraseFile: p.backupPassphraseFile,
      signIn: signInFor(loadManifest(p.id), answers, asked.sources),
    })),
    fs,
    fetchImpl,
    elapsedMs: Date.now() - runStartedAt,
    ...certificates.input,
  });
  certificates.done();
  handover.settings = settingsSummary(suiteProducts(await installedOn(fs)));
  handover.tlsMode = tlsMode;
  // The box as the run first found it, not as now: a resumed first install hands over as a first install.
  const before = new Set(resume.existedBefore);
  handover.joinedLater = before.has(ADMIN_PRODUCT_ID)
    ? inputs.filter((i) => i.manifest.id !== ADMIN_PRODUCT_ID && !before.has(i.manifest.id)).map((i) => i.manifest.name)
    : [];
  if (parsed.json) {
    emitJson({ ok: true, products: handover.products, applied });
    return 0;
  }

  // The one place the mark is allowed to be large (§9.9).
  await splash(term);
  console.log("");
  for (const line of renderHandover(caps, handover, deps.host)) console.log(line);
  console.log("");
  return 0;
}
