/**
 * `foxden install`: questions (steps.ts) → preflight (doctor's checks) → review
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
import { canonicalProductId, displayWord, plainName } from "../../catalog.ts";
import { parseHost } from "../../adapters/ssh-runner.ts";
import { readSshHosts } from "../../ssh-config.ts";
import { psNames } from "../../adapters/docker.ts";
import { refuseOnLaptop } from "../laptop.ts";
import { HELP } from "./help.ts";
import { dnsStep, dnsWatch, ipv4Of, recordLines, type DnsState } from "./dns.ts";
import { askDomain, askEmail, tooSmall, type DomainDeps, type EmailDeps } from "./ask.ts";
import { follow } from "./progress.ts";
import { renderDone, renderSummary } from "./screens.ts";
import { releaseOnInterrupt } from "../../term/cursor.ts";
import { freeAddressGiven, heldAddress, takeFreeAddress, type FreeAddress } from "./address.ts";
import type { FetchLike } from "../../adapters/issuer.ts";
import { readCredentials } from "../../auth/credentials.ts";
import { withRunnerGuard } from "../runner-failure.ts";
import { loadManifest } from "../../manifest/load.ts";
import { manifestAt } from "../resolve-product.ts";
import { recordInstall } from "../../install-record.ts";
import { RealFs, type FsPort } from "../../ports/fs.ts";
import { RunnerError, type CommandRunner, type RunOptions, type RunResult } from "../../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../../term/capabilities.ts";
import { defaultStreams } from "../../term/streams.ts";
import { composeBaseArgv } from "../../stack/compose.ts";
import { emitJson, failJson, note } from "../../term/json.ts";
import { emitHelp, flagFailure, wantsHelp } from "../../term/usage.ts";
import { stripEscapes } from "../../term/untrusted.ts";
import { statusLine } from "../../term/live.ts";
import { ladder, type Ladder, type LadderDeps } from "../../term/ladder.ts";
import { motion } from "../../term/motion.ts";
import { cancelled, clackAsk, type Ask } from "../../term/ask.ts";
import { gatherHandover, setupUrlOnBox, TLS_WAIT_MS, type HandoverInput, type SignIn } from "./handover.ts";
import { ADMIN_PRODUCT_ID } from "./select-products.ts";
import { adoptInstalled } from "../suite.ts";
import { readSuiteRecord } from "../../suite-record.ts";
import { currentBase, installedOn, type Installed } from "../domain.ts";
import { appsOf, firstInstall, loadState, sameApps, STATE_DIR, STATE_FILE, STATE_VERSION, stoppedRun, turnTo, type InitState, type StoppedRun } from "./state.ts";
import { foxBeside, foxBlock, foxMicroBlock } from "../../fox/index.ts";
import { themeOf } from "../../term/theme.ts";
import { effectiveValue } from "../../env/parse.ts";
import { orgIdForDomain, parseList } from "@codefox/shared/tenancy/domains.ts";
import { sentenceList } from "../../term/format.ts";
import { paint, symbol } from "../../term/render.ts";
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
import { capacityWithInstalled, installCapacity, installedSiblings, NOTHING_INSTALLED, readInstalled } from "./capacity.ts";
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
  companyDomain,
  emailForInstall,
  parseStepFlags,
  personalOwnerIssue,
  validateDomain,
  validateEmail,
  type Answers,
  type AnswerSource,
  type InitStep,
  type ResolveFail,
} from "./steps.ts";
import { resolveBoxPathAnswers } from "./box-path.ts";
import { findPullPair, pullPairAnswers, type FoundPullPair } from "./detect.ts";
import { readAllStdin } from "../../term/stdin.ts";
import type { Manifest } from "../../manifest/schema.ts";
import { sleep as defaultSleep } from "../../term/sleep.ts";

/** What somebody who stops an install part way (^C) is told. */
const GOES_ON = "What is done stays done. To go on from here, run foxden install again.";

/** A run that begins again: its domain was put right, and every file is read afresh. */
const AGAIN = -1;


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
    note(`foxden install: no interface matches the DNS A record for ${domain}; public-IP fallback skipped (--no-ip-lookup)`, undefined, caps);
    return facts;
  }
  note(
    `foxden install: no interface on this server matches the DNS A record for ${domain}; ` +
      "looking up this server's public IP via https://checkip.amazonaws.com (skip with --no-ip-lookup)", undefined, caps,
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
      observed: `port(s) ${busy.join(", ")} are held by this server's own foxden stacks; a re-run is fine`,
    };
  }
  return {
    id: "ingress-ports",
    status: "fail",
    observed: `already in use by something that is not a foxden stack: ${unexplained.join(", ")}`,
    fix:
      "stop the existing web server / service on those ports (`ss -tlnp` names it), then run `foxden install` again; " +
      "the shared Caddy ingress binds 80 and 443 on the host and each app publishes on its own loopback port",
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
async function portHolders(runner: CommandRunner, ports: readonly number[]): Promise<Map<number, string>> {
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
  /** What this run sees: `FOXDEN_*`, the SSH session's variables, `HOME`.
   * Nothing here reads `process` (plan §10b). */
  env?: Env;
  /** This machine's name, for the screens. Defaults to the OS's. */
  hostname?: () => string;
  /** Test seam for `--env-file -`. */
  readStdin?: () => Promise<string>;
  /** Whoever answers the questions. */
  ask?: Ask;
  /** The apps were named as words, as somebody picks them (`SelectProductsInput.picked`). */
  picked?: boolean;
  /** The domain was put right a moment ago (`AGAIN`): it is not asked about once more. */
  domainSettled?: boolean;
  /** Test seams for the two checks behind the questions (ask.ts). */
  domainExists?: DomainDeps["exists"];
  takesMail?: EmailDeps["reachable"];
  /** Test seam for the DNS lookups: A records for a name, `[]` none yet, `null` could not ask. */
  dnsProbe?: (name: string) => Promise<string[] | null>;
  /** Test seam: the `fetch` that asks Codefox for a free address (address.ts). Made from this machine, as
   * `foxden server rent`'s is; defaults to the real one. */
  hostedFetch?: FetchLike;
  /** Test seam: how often the wait for a free address to resolve polls, and when it gives up. */
  hostedWaits?: { pollMs: number; giveUpMs: number };
  /** Test seam: the terminal drawn on. Defaults to this process's and stderr. */
  terminal?: InitTerminal;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
}

interface InitTerminal extends LadderDeps {
  caps?: Capabilities;
}

/** The terminal, resolved once per run. `live` mirrors the tier the ladder
 * picks for itself: a disagreement would double-print. */
interface Term extends LadderDeps {
  caps: Capabilities;
  allowMotion: boolean;
  live: boolean;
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

/** The free address this server already has: the one `foxden server rent` got it when it rented it on this machine, or
 * the one an earlier install got it (the box's own record). It is offered as the domain, since the person may have one
 * of their own by now. */
async function heldDomain(o: Pick<InterviewInput, "boxFs" | "localFs" | "env" | "boxHost">): Promise<string | null> {
  const held = await heldAddress(o.boxFs);
  const cloud = cloudDir(o.env);
  const fqdn = held?.fqdn ?? (o.boxHost !== null && cloud !== null ? await hostedAddressForHost(o.localFs, cloud, o.boxHost).catch(() => null) : null);
  return fqdn === null || validateDomain(fqdn) !== null ? null : fqdn;
}

/**
 * What a server `foxden server rent` rented just now, in init's own box picker, already answers: the products it was sized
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

interface InterviewInput {
  args: readonly string[];
  env: Record<string, string | undefined>;
  /** THIS machine's filesystem: `--config` / `--*-file` answers are the operator's files. */
  localFs: FsPort;
  boxFs: FsPort;
  /** The box as reached over `--host`, or null for a local install. */
  boxHost: string | null;
  manifests: readonly Manifest[];
  envFile?: Record<string, string>;
  ask: Ask;
  /** The registry login found on the box or this machine (detect.ts). */
  pullPair: FoundPullPair | null;
  /** `--offline` / `FOXDEN_OFFLINE`: Codefox is not asked for a free address. */
  offline: boolean;
  /** Asks Codefox for a free address for this box, named from the owner's email (address.ts). */
  freeAddress: (email: string) => Promise<FreeAddress>;
  /** Whether Codefox is giving out free addresses (address.ts `freeAddressGiven`): asked only where a person is about
   * to be asked for a domain, and never offered on a no (FL-51). */
  freeAddressGiven: () => Promise<boolean>;
  /** What the server already answers: the domain and the owner of the apps on it, or a stopped run's own answers. */
  known?: Record<string, string>;
  domainExists?: DomainDeps["exists"];
  takesMail?: EmailDeps["reachable"];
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
  return [`foxden install: no free address: ${got.why}.`, ...(got.detail ? [`  Codefox said: "${got.detail}"`] : []), ...ways].join("\n");
}

/** What this selection needs to know, from wherever it was given, then from the person for the two things only they
 * know; then which machine each path answer means (box-path.ts): over `--host` the two filesystems differ, and a laptop
 * path went into the box's `.env` verbatim. An exit code on refusal. */
async function interview(term: Term, parsed: ParsedArgs, o: InterviewInput) {
  const { caps } = term;
  const email = await emailForInstall(o.manifests, o.boxFs);
  const { steps } = email;
  const alone = o.manifests.length === 1 && o.manifests[0]!.ingress.mode === "self" ? o.manifests[0]!.ingress.coInstall?.subdomain : undefined;
  const person = async (soFar: Readonly<Answers>): Promise<Answers | null> => {
    const said: Answers = {};
    if (soFar.domain === undefined && soFar.address !== "hosted") {
      // A dry run changes nothing, and asking Codefox for a name is a change.
      const free = !parsed.dryRun && !o.offline && (await o.freeAddressGiven());
      const held = await heldDomain(o);
      const domain = await askDomain({ ask: o.ask, caps, free, ...(held !== null ? { initial: held } : {}), ...(o.domainExists ? { exists: o.domainExists } : {}) });
      if (domain === null) return null;
      if (domain === "") said.address = "hosted";
      // An app that answers on the domain itself gets the name it would have beside others, not the company's website.
      else said.domain = alone !== undefined && domain !== held ? `${alone}.${domain}` : domain;
    }
    if (soFar.adminEmail === undefined) {
      const signedIn = (await readCredentials(o.localFs, o.env, caps).catch(() => null))?.email ?? "";
      const refuse = (typed: string) => personalOwnerIssue(o.manifests, typed);
      const owner = await askEmail({ ask: o.ask, caps, refuse, ...(validateEmail(signedIn) === null ? { initial: signedIn } : {}), ...(o.takesMail ? { reachable: o.takesMail } : {}) });
      if (owner === null) return null;
      said.adminEmail = owner;
    }
    return said;
  };
  const resolved = await resolveAnswers({
    args: o.args,
    env: o.env,
    fs: o.localFs,
    steps,
    configPath: parsed.config,
    ...(o.envFile !== undefined ? { envFile: o.envFile, envFilePath: parsed.envFile } : {}),
    suiteRecord: await readSuiteRecord(o.boxFs).catch(() => ({})),
    installedAnswers: { ...pullPairAnswers(o.pullPair), ...o.known, ...email.installedAnswers },
    ...(isPerson(caps, parsed) ? { person } : {}),
  });
  if (!resolved.ok) return refuseAnswers(term, parsed.json, resolved);
  const { answers, sources } = resolved;
  const personal = personalOwnerIssue(o.manifests, answers.adminEmail ?? "");
  if (personal !== null) return failJson(parsed.json, `foxden install: ${answers.adminEmail}: ${personal}.`, { code: 2, caps });
  /** The free address Codefox gave in this run: on the server already, whatever is decided at the review. */
  let addressTaken: string | null = null;

  // The free address: the choice was an answer, the name is asked for now that the email (which names it) is known.
  if (answers.address === "hosted") {
    if ((answers.domain ?? "") !== "") {
      return failJson(parsed.json, "foxden install: --address hosted asks Codefox for an address, and a domain was given as well. Give one or the other.", { code: 2, caps });
    }
    if (parsed.dryRun || o.offline) {
      const why = parsed.dryRun ? "a dry run changes nothing" : "foxden is offline (--offline or FOXDEN_OFFLINE)";
      return failJson(
        parsed.json,
        `foxden install: --address hosted asks Codefox for a free address and proves this server is yours on port 80, and ${why}.\n` +
          `  → ${parsed.dryRun ? "run it without --dry-run" : "unset FOXDEN_OFFLINE"}, or pass --domain <yours> for your own domain`,
        { code: 2, caps },
      );
    }
    const got = await o.freeAddress(answers.adminEmail ?? "");
    if (got.ok) {
      answers.domain = got.fqdn;
      if (!got.reused) addressTaken = got.fqdn;
      if (!got.renewing) {
        note(`foxden install: ${got.fqdn} is set, but this server could not be set to renew it, so Codefox lets it lapse in a week. Run foxden install again to set that.`, "warn", caps);
      }
    } else if (isPerson(caps, parsed) && !caps.yes && got.code !== "not_resolving") {
      // A person is here: say why, and ask for their own domain instead of throwing the answers away.
      note(noFreeAddress(got, []), "warn", caps);
      const own = await askDomain({ ask: o.ask, caps, free: false, ...(o.domainExists ? { exists: o.domainExists } : {}) });
      if (own === null) return refuseAnswers(term, parsed.json, STOPPED);
      answers.domain = alone !== undefined ? `${alone}.${own}` : own;
      sources.domain = "prompt";
    } else {
      return failJson(
        parsed.json,
        noFreeAddress(got, got.code === "not_resolving" ? [] : ["  → foxden install --domain <yours>   install on your own domain instead", "  → run it again later: nothing has been installed"]),
        { code: 1, caps, extra: { phase: "address", reason: got.code } },
      );
    }
  }
  // Worked out from the domain, where that is known only now.
  if (answers.orgName === "") answers.orgName = companyDomain(answers) ?? "";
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

/** Does a step do anything on this run? The health gate changes nothing but always waits, so it is never "nothing
 * to do". The review screen and the ladder both ask here, so they cannot disagree. */
function hasWork(step: PlanStep): boolean {
  return step.mutating || step.id === "health-gate";
}

/** Going on with an install whose domain does not reach the server: only the record may be missing, or the domain was
 * typed wrong. Null to go on with it, else the exit code (`AGAIN` once it is put right). */
async function stillThisDomain(
  term: Term,
  parsed: ParsedArgs,
  fs: FsPort,
  o: { ask: Ask; domain: string; given: boolean; record: readonly string[]; prefix?: string | undefined; domainExists?: DomainDeps["exists"] },
): Promise<number | null> {
  const { caps } = term;
  if (!parsed.resume || parsed.dryRun || o.record.length === 0) return null;
  sayAll(["", ...o.record, ""]);
  const stopped = o.given || caps.yes ? null : await stoppedRun(fs, parsed.installDir);
  if (stopped === null || !firstInstall(stopped)) return null;
  const right = await o.ask.select({
    message: `Is ${o.domain} right?`,
    options: [{ value: "yes", label: "Yes, go on" }, { value: "no", label: "No, it is another one" }],
    initialValue: "yes",
  });
  if (cancelled(right)) return refuseAnswers(term, false, STOPPED);
  if (right === "yes") return null;
  const domain = await askDomain({ ask: o.ask, caps, free: false, ...(o.domainExists ? { exists: o.domainExists } : {}) });
  if (domain === null) return refuseAnswers(term, false, STOPPED);
  await turnTo(fs, stopped, o.prefix === undefined ? domain : `${o.prefix}.${domain}`);
  return AGAIN;
}

/** Somebody is at the terminal to be asked and to read along; anything else is a script and its log. */
const isPerson = (caps: Capabilities, parsed: ParsedArgs): boolean => caps.interactive && !parsed.json;

const sayAll = (lines: readonly string[]): void => console.log(lines.join("\n"));

/** The end, under the fox where one is drawn. */
function sayDone(caps: Capabilities, args: readonly string[], env: Env, lines: readonly string[]): void {
  const fox = foxBlock(caps, themeOf(args, env));
  sayAll(["", ...(fox === "" ? [] : [fox, ""]), ...lines, ""]);
}

/** One line that moves while something is looked up. */
async function watched<T>(term: Term, words: string, work: () => Promise<T>): Promise<T> {
  const line = statusLine(term.caps, words, { motion: term.allowMotion, ...(term.write ? { write: term.write } : {}) });
  try {
    return await work();
  } finally {
    line.stop();
  }
}

/** What stops an install before a person has typed anything: each reason once, whichever app found it, and its way on. */
function notReady(failed: readonly CheckResult[]): string {
  const rows = new Map(failed.map((c) => [c.observed, c]));
  return [
    "foxden install: this server is not ready for it yet. Nothing was changed.",
    ...[...rows.values()].flatMap((c) => [`  ${c.observed}`, ...(c.fix ? [`  → ${c.fix}`] : [])]),
    "  → foxden install   again after that",
  ].join("\n");
}

/** What the apps already on the server answer for the ones joining them: their domain, and who owns them. */
function knownHere(here: readonly Installed[]): Record<string, string> {
  const domains = new Set(here.map(currentBase).filter((d): d is string => d !== null));
  // Admin's owner before an app's. Never the address an app's mail comes from: it starts as the owner's, then it is set.
  const adminFirst = [...here].sort((a, b) => Number(b.manifest.id === ADMIN_PRODUCT_ID) - Number(a.manifest.id === ADMIN_PRODUCT_ID));
  const owner = adminFirst
    .flatMap(({ manifest, env }) => manifest.env.flatMap((row) => (row.kind === "derived" && row.from === "adminEmail" && row.shape === "email" && row.key !== manifest.email?.fromEnv ? [(env.get(row.key) ?? "").trim()] : [])))
    .find((email) => validateEmail(email) === null);
  return { ...(domains.size === 1 ? { domain: [...domains][0]! } : {}), ...(owner !== undefined ? { adminEmail: owner } : {}) };
}

/** The domain the apps on the server file the company under. An app joining them takes it, whatever the owner's address
 * or the server's domain have become since: under another one its records would be another company's. */
function companyHere(here: readonly Installed[]): string | undefined {
  const org = here.find(({ manifest }) => manifest.id === ADMIN_PRODUCT_ID)?.env.get("HOME_ORG_ID")?.trim();
  const listed = here.flatMap(({ manifest, env }) => manifest.env.flatMap((row) => (row.kind === "derived" && row.shape === "email-domain" ? parseList(env.get(row.key)) : [])));
  return listed.find((domain) => orgIdForDomain(domain) === org) ?? listed[0];
}

/** The DNS record for a person's install: how to look for it, how it is now, and the lines that ask for it. */
async function dnsFor(
  term: Term,
  parsed: ParsedArgs,
  o: { runner: CommandRunner; host: string | null; probe: ((name: string) => Promise<string[] | null>) | undefined; domain: string; names: readonly string[]; addrs: readonly string[] },
): Promise<{ watch: () => Promise<DnsState>; state: DnsState; record: string[] }> {
  const watch = dnsWatch({
    domain: o.domain,
    names: o.names,
    interfaceAddrs: o.addrs,
    reachedBy: ipv4Of(o.host),
    publicIp: async () => {
      if (parsed.noIpLookup) return null;
      note(paint(term.caps, "Asking checkip.amazonaws.com for this server's public address.", "dim"), undefined, term.caps);
      return publicIpLookup(o.runner);
    },
    ...(o.probe !== undefined ? { probe: o.probe } : {}),
  });
  const state = await watch();
  return { watch, state, record: state.ready ? [] : await recordLines(o.domain, state.rows, term.caps) };
}

const STOPPED: ResolveFail = { ok: false, exitCode: 130, message: "foxden install: stopped. Nothing was installed." };

/** The one yes (§8.2), asked only where a person can answer: flags and `--yes` are consent, `--json` never prompts.
 * Null: go ahead. */
export async function confirmApply(
  caps: Capabilities,
  parsed: ParsedArgs,
  ask: Ask,
  /** The free address this run was given, which the server holds whatever the answer (`interview`). */
  addressTaken: string | null = null,
): Promise<number | null> {
  if (!isPerson(caps, parsed) || caps.yes) return null;
  const answer = await ask.confirm({ message: "Install it now?", initialValue: true });
  if (!cancelled(answer) && answer === true) return null;
  note(addressTaken === null ? "Nothing was installed." : `Nothing was installed. The server keeps its address, ${addressTaken}, for the next time.`, undefined, caps);
  return cancelled(answer) ? 130 : 0;
}

interface ParsedArgs {
  dryRun: boolean;
  json: boolean;
  force: boolean;
  resetFirewall: boolean;
  resume: boolean;
  /** Run over products the box already has (keeping their credentials) instead of stopping. */
  reapply?: boolean;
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
    else if (arg === "--reapply") parsed.reapply = true;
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

// Going on with an install that stopped (state.ts)

/** Answers a resumed run gives that differ from the recorded (non-secret) ones:
 * the earlier ones are already in `.env`/Caddyfile/cron, so a change splits the box. */
function divergingAnswers(previous: Record<string, string>, answers: Answers): string[] {
  return Object.keys(previous)
    .filter((id) => answers[id] !== undefined && answers[id] !== previous[id])
    .sort();
}

/** Secrets are dropped before serialization: losing the state file must cost nothing. */
export function redactAnswers(answers: Answers, steps: readonly InitStep[] = STEPS): Record<string, string> {
  const secrets = new Set(steps.filter((s) => s.secret).map((s) => s.id));
  return Object.fromEntries(Object.entries(answers).filter(([key]) => !secrets.has(key)));
}

/** The answers this run gives that the stopped one had otherwise. */
function otherAnswers({ state }: StoppedRun, args: readonly string[], env: Env, envFile: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const flags = parseStepFlags(args).values;
  return Object.fromEntries(STEPS.flatMap((s) => {
    const given = s.secret === true ? undefined : (flags[s.id] ?? env[s.envVar] ?? envFile?.[s.envVar])?.trim();
    return given === undefined || state.answers[s.id] === undefined || given === state.answers[s.id] ? [] : [[s.id, given] as const];
  }));
}

/** What the stopped run was told, for `interview` to keep: each answer stands, so only a secret is made or asked for
 * again (the state file never holds one). */
async function resumedAnswers(fs: FsPort, statePath: string, parsed: ParsedArgs): Promise<Record<string, string>> {
  return (parsed.resume ? (await loadState(fs, statePath))?.answers : undefined) ?? {};
}

interface Resume {
  completed: Set<string>;
  /** `InitState.existedBefore`: the stopped run's, else the box as this run found it. */
  existedBefore: string[];
  /** Writes the state file (0600, secrets dropped) after each step. */
  save(): Promise<void>;
}

/** The stopped run this one goes on with, and the state writer; exit 2 when this run's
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
  const completed = new Set(previousState?.by === VERSION ? previousState.completedStepIds : []);
  if (parsed.resume && previousState) {
    const changed = divergingAnswers(previousState.answers, answers);
    if (changed.length > 0) {
      // Untrusted: whoever can write `<installDir>` chose these (term/untrusted.ts).
      const shown = changed
        .map((id) => `${id}: "${stripEscapes(previousState.answers[id] ?? "")}" then, "${answers[id]}" now`)
        .join("; ");
      note(
        `foxden install: this run answers differently from the one it goes on with (${shown}). What is done already used the ` +
          "earlier answers, so the server would end up split between the two.\n" +
          "  → give the same answers, or none; or leave out --resume, to install with the new ones over what is there", undefined, caps,
      );
      return 2;
    }
    if (!isPerson(caps, parsed)) note(`foxden install: ${completed.size} step(s) already done, skipping them.`, undefined, caps);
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
    by: VERSION,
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
    // box itself (`curl … | bash && foxden install`) the spawn throws instead, which stopped every local install on a box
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

/** Runs every step not already done, saving the state after each; on a throw, the state and what stopped it. A person
 * follows it in a few lines (progress.ts), a log gets one line for each step. */
async function applySteps(
  term: Term,
  parsed: ParsedArgs,
  steps: readonly PlanStep[],
  resume: Resume,
  ctx: ExecContext,
  runner: CommandRunner,
  statePath: string,
  /** The one app this install is of, when its steps carry no name. */
  alone: string | null = null,
  /** Hears what the DNS wait is waiting for, by handing it the line to write on. */
  onFollow?: (say: (text: string) => void) => void,
): Promise<Applied | number> {
  const { caps } = term;
  const { completed } = resume;
  const applied: Applied = [];
  const total = steps.length;
  let done = 0;

  const shown = term.live ? follow(caps, steps, term, alone, new Set(resume.existedBefore)) : null;
  if (shown !== null) onFollow?.((text) => shown.say(text));
  // ^C between or during steps leaves from the signal handler: the state is on disk from the start, so it can say how
  // to carry on (launch test: a ^C during the pull printed only "interrupted"). A first install's directory
  // is made by its first step, which saves the state as it finishes.
  if (await ctx.exists(statePath.slice(0, statePath.lastIndexOf("/")))) await resume.save();
  const forgetInterrupt = releaseOnInterrupt(() => defaultStreams().err(`\n${GOES_ON}\n`));
  try {
    if (shown !== null) ctx.progress = (p: StepProgress) => shown.progress(p);

    for (const step of steps) {
      done += 1;
      if (completed.has(step.id)) {
        if (shown) shown.done(step);
        else if (!parsed.json) console.log(`${symbol(caps, "ok")} ${step.title} ${paint(caps, "(already done)", "dim")}`);
        continue;
      }
      shown?.start(step);

      const started = Date.now();
      let outcome;
      try {
        outcome = await step.execute(ctx);
      } catch (err) {
        // §9.8 rule 3: nothing animates above an error.
        shown?.fail(step);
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
      await resume.save();
      if (shown) shown.done(step);
      else if (!parsed.json) {
        const detail = outcome.note ?? (outcome.changed ? "done" : "unchanged");
        console.log(`${symbol(caps, "ok")} ${String(done).padStart(String(total).length, " ")}/${total} ${step.title} ${paint(caps, `(${detail}, ${elapsed(ms)})`, "dim")}`);
      }
    }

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

// Box resources: the three cheap probes behind what fits on this server, the same
// probes as doctor's facts.ts (adapters/box-resources.ts); null when a probe fails or prints nothing and the engine then
// declines to judge (doctor's sizing check stays the on-box gate).

async function readBoxResources(runner: CommandRunner, term?: Term): Promise<BoxResources> {
  // Three SSH round trips, and the FIRST thing init does: silence reads as a hang.
  const pulse = term
    ? statusLine(term.caps, "reading this server's cpu, memory and disk", {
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

function checksFailed(n: number): string {
  return `${n === 1 ? "1 check" : `${n} checks`} failed`;
}

/** A step that threw: the title, plan.ts's `commandFailure` account, and the
 * next command. On a colour terminal `failJson` draws it as the M6 card. */
function stepFailureMessage(caps: Capabilities, step: PlanStep, message: string): string {
  // The card draws its own ✗ (failJson's tier rule); other tiers need it in the prose.
  const card = caps.interactive && caps.color !== "none";
  return [
    card ? step.title : `${symbol(caps, "fail")} ${step.title}`,
    message,
    `Stopped at "${step.id}". What is done stays done.\n  → foxden install   goes on from here, once that is put right`,
  ].join("\n");
}

/** The preflight as a newcomer reads it: only what can stop THIS install is a row (a blocking check that did not
 * pass, with its fix); every other result is counted on one line. A fresh box used to print thirty rows, five of
 * them red for things init was about to install itself ("docker is not installed (init fixes this)"): a wall that
 * reads as failure. `foxden status --full` is still every row, and a refusal still names each blocking one. */
function renderChecks(caps: Capabilities, results: readonly CheckResult[]): void {
  const shown = results.filter((r) => r.status !== "pass" && BLOCKING_CHECKS.has(r.id));
  const passed = results.filter((r) => r.status === "pass").length;
  const installs = results.filter((r) => r.status === "fail" && !BLOCKING_CHECKS.has(r.id)).length;
  const notes = results.filter((r) => r.status === "warn" && !BLOCKING_CHECKS.has(r.id)).length;
  const parts = [`${passed} check${passed === 1 ? "" : "s"} passed`];
  if (installs > 0) parts.push(`${installs} missing piece${installs === 1 ? "" : "s"} init installs itself`);
  if (notes > 0) parts.push(`${notes} note${notes === 1 ? "" : "s"} for later (foxden status --full)`);
  console.log(paint(caps, `${symbol(caps, "ok")} ${parts.join(" · ")}`, "ok"));
  for (const r of shown) {
    const warn = r.status === "warn";
    console.log(paint(caps, `${symbol(caps, warn ? "warn" : "fail")} ${r.id}: ${r.observed}`, warn ? "warn" : "error"));
    if (r.fix) console.log(paint(caps, `  → ${r.fix}`, "dim"));
  }
}

/** The preflight refusal (audit 12-copy-errors #18, finding N3): "nothing has
 * been written" leads, observations replace internal check-id tuples. */
function refusePreflightMessage(
  groups: ReadonlyArray<{ label: string; failed: readonly CheckResult[] }>,
  /** The free address this run was given: the one thing already on the server, so it is said. */
  addressTaken: string | null = null,
): string {
  const n = groups.reduce((sum, g) => sum + g.failed.length, 0);
  const lines = [
    addressTaken === null
      ? `foxden install: nothing has been written; ${checksFailed(n)} before install could start.`
      : `foxden install: nothing has been installed (the server keeps its address, ${addressTaken}); ${checksFailed(n)} before install could start.`,
  ];
  for (const g of groups) {
    if (g.failed.length === 0) continue;
    lines.push(`  ${g.label}: ${g.failed.map((c) => c.observed).join("; ")}`);
  }
  lines.push("  Each row above names its own fix.");
  lines.push("  → foxden install   run it again once they pass");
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
  const all = n === 1 ? "it" : `all ${n} apps`;
  const named =
    refused.length === 1
      ? `${refused[0]} would not fit`
      : `${refused.slice(0, -1).join(", ")} and ${refused.at(-1)} would not fit`;
  const num = (v: number | null, unit: string) => (v === null ? `? ${unit}` : `${Math.round(v)} ${unit}`);
  // The words people type (`admin`, not the manifest's `management`), and never Admin alone: it comes with the
  // others and is not what anybody ran init for. With nothing else that fits, the box is what has to change.
  const fits = sizing.products.filter((p) => p.verdict !== "refuse" && p.id !== "management").map((p) => displayWord(p.id));

  return [
    `foxden install: this server is too small for ${all}; ${named}${n > refused.length ? " alongside the others" : ""}.`,
    `  this server: ${num(box.vcpu, "vCPU")} · ${num(box.ramGb, "GB RAM")} · ${num(box.freeDiskGb, "GB free disk")}.` +
      ` ${n === 1 ? "It needs" : `All ${n} need`} at least ` +
      `${sizing.totals.vcpu} vCPU · ${Math.round(sizing.totals.ramGb)} GB RAM · ${Math.round(sizing.totals.diskGb)} GB disk.`,
    `  Nothing has been written.`,
    fits.length > 0
      ? `  → foxden install ${fits.join(",")}   install fewer, or resize the server and run this again`
      : `  → resize the server and run this again`,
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
  /** The free address this run was given: its record and renewal timer are on the server already. */
  addressTaken: string | null = null,
  /** Where each answer came from, for the "Answers from" line. */
  sources: Readonly<Record<string, AnswerSource>> = {},
): void {
  console.log("");
  console.log(`Review what \`foxden install\` will do to this server (${installDir}):`);
  console.log("");
  // Where root-run shell and compose files come from: the binary, not the
  // network; "nothing is downloaded" is load-bearing, not taken on faith.
  console.log(paint(caps, `  App files come from: ${stackSource}`, "dim"));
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
    for (const line of step.preview) console.log(paint(caps, `        ${line}`, "dim"));
  }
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

// The command

export async function run(args: string[], deps: InitDeps = {}): Promise<number> {
  // The terminal, once (plan §10b).
  const term = resolveTerminal(args, deps, deps.env ?? {});
  return withRunnerGuard("foxden install", args, term.caps, async () => {
    const code = await runInit(args, deps, term);
    return code === AGAIN ? runInit([...withoutApps(args), "--resume"], { ...deps, domainSettled: true }, term) : code;
  });
}

/** The words of an install without the apps they name: going on takes the ones of the install that stopped. */
const withoutApps = (args: readonly string[]): string[] =>
  args.filter((a, i) => a !== "--products" && args[i - 1] !== "--products" && !a.startsWith("--products=") && a !== "--resume");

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
    return emitHelp(args, "install", HELP, term.caps);
  }
  // Answer flags come from the step registry, so a new step cannot fall out of
  // sync; `--dryrun` is refused rather than quietly installing for real.
  const badFlag = flagFailure("foxden install", args, term.caps, {
    boolean: ["--dry-run", "--force", "--resume", "--reapply", "--reset-firewall", "--no-ip-lookup"],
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
  const runEnv: Env = deps.env ?? {};
  const hostname = deps.hostname ?? osHostname;
  const offline = isOffline(args, runEnv);

  const product = productOrRefuse(args, term.caps, runEnv);
  if (!product) return 2;
  const { caps } = term;
  // With no box connected the local machine is the target and a Mac/Windows
  // cannot be one: say so before five questions. Real local runner only.
  const refused = refuseOnLaptop({
    command: "foxden install",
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

  // --- 0. Which apps -------------------------------------------------------
  const person = isPerson(caps, parsed);
  let box: BoxResources = { vcpu: null, ramGb: null, freeDiskGb: null };
  if (person) box = await readBoxResources(runner, term);
  const stopped = await stoppedRun(fs, parsed.installDir);
  const named = parseProductsFlag(args, env)?.split(",").map((word) => canonicalProductId(word) ?? word.trim()).filter((id) => id !== "") ?? null;
  // Nothing stopped here: a person who asks to go on is asked what to install, as anybody is.
  if (stopped === null && person) parsed.resume = false;
  if (stopped !== null && !parsed.reapply) {
    const { domain, ...others } = otherAnswers(stopped, args, env, envFileVars);
    // Told to go on (`--resume`), what it was installing is not asked for again, nor taken from anywhere else.
    if ((parsed.resume || sameApps(stopped, named)) && Object.keys(others).length === 0 && (domain === undefined || (firstInstall(stopped) && !parsed.dryRun))) {
      if (domain !== undefined) await turnTo(fs, stopped, domain);
      parsed.resume = true;
      const at = domain ?? stopped.state.answers.domain;
      note(`Going on with the install that stopped: ${sentenceList(appsOf(stopped))}${at === undefined ? "" : ` at ${stripEscapes(at)}`}.`, undefined, caps);
    } else if (person && !parsed.resume) {
      const first = await ask.select({
        message: `The install of ${sentenceList(appsOf(stopped))} stopped part way. Finish it first?`,
        options: [
          { value: "finish", label: "Yes, go on with it" },
          { value: "leave", label: named === null ? "No, begin again" : `No, install ${sentenceList(named.map(plainName))}` },
        ],
        initialValue: "finish",
      });
      if (cancelled(first)) return refuseAnswers(term, false, STOPPED);
      if (first === "finish") return runInit([...withoutApps(args), "--resume"], deps, term);
    }
  }
  // What the box already runs is sized with, and a selection of only these stops here. A stopped install's own
  // half-made apps are not "installed", and `--reapply` is the operator saying "again".
  const installed = parsed.resume ? NOTHING_INSTALLED : await readInstalled(fs);
  if (person && !parsed.resume && installed.ids.length === 0) {
    sayAll(["", ...foxBeside(foxMicroBlock(caps, themeOf(args, env), null), [`${paint(caps, "Foxden", "heading")} ${paint(caps, VERSION, "dim")}`, "Your company's apps, on this server. A few questions, and it does the rest."]), ""]);
  }
  const selection = await resolveProducts({
    args: parsed.resume && stopped !== null ? [...withoutApps(args), "--products", stopped.products.join(",")] : args,
    env,
    caps,
    box,
    installed,
    person,
    ask,
    ...(parsed.reapply ? { reapply: true } : {}),
    ...(deps.picked && !parsed.resume ? { picked: true } : {}),
  });
  if (!selection.ok) {
    // `init --json --non-interactive` used to exit 2 with EMPTY stdout here.
    if (selection.exitCode === 130) return refuseAnswers(term, parsed.json, STOPPED);
    return failJson(parsed.json, selection.message, { code: selection.exitCode, caps: term.caps });
  }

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
    return failJson(parsed.json, "foxden install: --tier requires an Arctic-only installation", { caps, code: 2 });
  }
  // The registry login is looked for once, before anything asks for it.
  const pullPair = await findPullPair({ manifests: selected, boxFs: fs, localFs, env, args, caps });
  const freeAddress = {
    freeAddress: makeFreeAddress(term, {
      runner,
      boxFs: fs,
      localFs,
      env,
      host: product.target.host,
      noIpLookup: parsed.noIpLookup,
      sleep,
      fetch: deps.hostedFetch,
      probe: deps.dnsProbe,
      waits: deps.hostedWaits,
    }),
    freeAddressGiven: () => freeAddressGiven({ localFs, env, caps, fetch: deps.hostedFetch ?? fetch }),
  };
  const asks = { ask, ...(deps.domainSettled ? { domainSettled: true } : {}), ...(deps.domainExists ? { domainExists: deps.domainExists } : {}), ...(deps.takesMail ? { takesMail: deps.takesMail } : {}) };

  if (!(selection.ids.length === 1 && selection.ids[0] === "recall")) {
    return runMulti(selection.ids, args, parsed, term, box, {
      runner,
      fs,
      localFs,
      remote: product.target.host !== null,
      fetchImpl,
      sleep,
      ...asks,
      ...freeAddress,
      dnsProbe: deps.dnsProbe,
      host,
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
  // Every box fact is decided before anything is typed; the box is probed ONCE. Only where there is a person to spare
  // the questions, and the gate is on the PROBE, not just the refusal: gating only the refusal cost a script ~40 SSH
  // round trips before its argv was judged, and hung CI against an unroutable host. Both orders refuse before mutating.
  let boxFacts: Facts | null = null;
  if (person) {
    boxFacts = await watched(term, "looking at this server", () => gatherFacts({ runner, fs, manifest, installDir, fetchImpl }));
    const failed = runChecks(boxFacts, manifest, { noIpLookup: true }).filter((c) => c.status === "fail" && ANSWER_INDEPENDENT_BLOCKING.has(c.id));
    if (failed.length > 0) return failJson(false, notReady(failed), { caps });
  }

  // --- 2. Questions: only the steps this selection needs -----------------
  // Same selection filter as the multi path: another product's question must
  // never surface in an Arctic install.
  const asked = await interview(term, parsed, {
    ...asks,
    ...freeAddress,
    known: await resumedAnswers(fs, statePath, parsed),
    args,
    env,
    localFs,
    boxFs: fs,
    boxHost: product.target.host,
    manifests: [manifest],
    ...(envFileVars !== undefined ? { envFile: envFileVars } : {}),
    pullPair,
    offline,
  });
  if (typeof asked === "number") return asked;
  const { answers } = asked;

  // --- 3. Preflight, the answer half --------------------------------------
  // For a person the record is waited for while the app is put in place (dns.ts); a script is told now.
  let facts: Facts;
  const names = person
    ? await dnsFor(term, parsed, { runner, host: product.target.host, probe: deps.dnsProbe, domain: answers.domain ?? "", names: [answers.domain ?? ""], addrs: boxFacts!.interfaceAddrs })
    : null;
  if (names !== null) {
    facts = boxFacts!;
    const coInstall = manifest.ingress.mode === "self" ? manifest.ingress.coInstall : undefined;
    const settled = await stillThisDomain(term, parsed, fs, { ...asks, domain: answers.domain ?? "", given: deps.domainSettled === true || asked.sources.domain !== "installed", record: names.record, prefix: coInstall?.subdomain });
    if (settled !== null) return settled;
  } else {
    const gathered = await gatherFacts({ runner, fs, manifest, installDir, fetchImpl });
    const resolvedFacts = await domainFacts(gathered, manifest, answers.domain);
    facts = await withPublicIp(runner, resolvedFacts, answers.domain, caps, { noIpLookup: parsed.noIpLookup });
    const checks = runChecks(facts, manifest, { domain: answers.domain, noIpLookup: parsed.noIpLookup });
    const blockingFailures = checks.filter((c) => c.status === "fail" && BLOCKING_CHECKS.has(c.id));

    if (!parsed.json) renderChecks(caps, checks);
    if (blockingFailures.length > 0) {
      return refuse(term, parsed.json, refusePreflightMessage([{ label: manifest.title, failed: blockingFailures }], asked.addressTaken), {
        ok: false,
        phase: "preflight",
        checks,
      });
    }
  }

  const initFacts = await initFactsFor(fs, manifest, facts, () => cronMarkersPresent(runner), answers.backupPassphraseFile);
  const capacity = installCapacity(manifest, {
    vcpu: facts.nproc,
    ramGb: facts.ramBytes === null ? null : facts.ramBytes / BYTES_PER_GB,
    freeDiskGb: facts.diskAvailBytes === null ? null : facts.diskAvailBytes / BYTES_PER_GB,
  }, facts.envValues, facts.envFileExists, parsed.tier);
  if ("error" in capacity) return failJson(parsed.json, `foxden install: ${capacity.error}`, { caps, code: 2 });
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
  const url = `https://${answers.domain}`;
  // The wait for the record comes last: this app's own proxy asks for its certificate again until the name points here.
  const say: { on: (text: string) => void } = { on: () => {} };
  if (names !== null && !names.state.ready && !parsed.dryRun) plan.steps.push(dnsStep(names.watch, (text) => say.on(text)));
  if (person && !parsed.dryRun) {
    if (!parsed.resume) sayAll(renderSummary(caps, { host, apps: [{ id: manifest.id, url }], doing: facts.envFileExists ? "again" : "first", record: names!.record }));
  } else if (!parsed.json) renderReview(caps, plan.steps, installDir, plan.newSecretKeys, parsed.config, parsed.envFile, stackSource, asked.addressTaken, asked.sources);

  if (parsed.dryRun) {
    note("foxden install --dry-run: nothing was applied.", undefined, term.caps);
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

  const startedAt = Date.now();
  const stop = parsed.resume ? null : await confirmApply(caps, parsed, ask, asked.addressTaken);
  if (stop !== null) return stop;

  // The state file lands after the FIRST completed step, before staging would
  // create the install dir.
  await fs.mkdir(installDir);
  const resume = await resumeState(fs, statePath, parsed, answers, asked.steps, caps);
  if (typeof resume === "number") return resume;
  const ctx = execContext(runner, fs, fetchImpl, sleep);
  const applied = await applySteps(term, parsed, plan.steps, resume, ctx, runner, statePath, manifest.id, (on) => (say.on = on));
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

  const signIn = signInFor(manifest, answers, asked.sources);
  const certificates = certificateWait(term, false, sleep);
  const up = await gatherHandover({
    products: [{ id: manifest.id, name: manifest.name, url, installDir, generatedKeys: plan.generatedKeys, backupPassphraseFile: answers.backupPassphraseFile ?? "", signIn }],
    fs,
    fetchImpl,
    elapsedMs: Date.now() - startedAt,
    ...certificates.input,
  });
  certificates.done();
  sayDone(caps, args, env, renderDone(caps, up, { host, person, record: names === null || (await names.watch()).ready ? [] : names.record }));
  return 0;
}

// The multi-product path (Phase 2): per-product plans + the shared Caddy
// ingress epilogue. Its own function because the single-Arctic flow above is
// under a golden parity diff with install.sh and stays byte-identical.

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
  ask: Ask;
  domainExists?: DomainDeps["exists"];
  domainSettled?: boolean;
  takesMail?: EmailDeps["reachable"];
  freeAddress: InterviewInput["freeAddress"];
  freeAddressGiven: InterviewInput["freeAddressGiven"];
  /** Test seam for the DNS lookups (`InitDeps.dnsProbe`). */
  dnsProbe: ((name: string) => Promise<string[] | null>) | undefined;
  /** The box the plan is about to touch, as the screens name it. */
  host: string;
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
  const person = isPerson(caps, parsed);
  const runStartedAt = Date.now();
  const manifests: Manifest[] = ids.map((id) => loadManifest(id)).map((m) =>
    m.id === "recall" && ids.length > 1 ? sharedManifest(m) : m);
  const statePath = `${STATE_DIR}/${STATE_FILE}`;

  // --- 1. Preflight, the box half: BEFORE the first question (11.9) ------
  // Sizing and every box-level check decided before anything is typed, so no
  // interview is thrown away. Probed ONCE per product (see domainFacts).
  if (box.vcpu === null && box.ramGb === null && box.freeDiskGb === null) {
    box = await readBoxResources(runner, term);
  }
  // Discover installed siblings before sizing: adding a product must leave
  // room for the applications and routes already on this server.
  const installed = await readInstalled(fs);
  const { installedShared, installedArctic } = installedSiblings(ids, installed);
  let sizing: ReturnType<typeof assessSelection>;
  try {
    sizing = capacityWithInstalled(manifests, box, installed);
  } catch (error) {
    return refuse(term, parsed.json, (error as Error).message, { ok: false, phase: "sizing" });
  }
  if (!parsed.json && !person) {
    for (const p of sizing.products) {
      const [kind, role] = p.verdict === "fit" ? (["ok", "ok"] as const) : p.verdict === "headroom-warn" ? (["warn", "warn"] as const) : (["fail", "error"] as const);
      console.log(paint(caps, `${symbol(caps, kind)} ${p.name}: ${fitLabel(p, caps.unicode)} (tier ${p.tier.id})`, role));
    }
  }
  if (sizing.verdict === "refuse") {
    const why = person ? tooSmall(ids, { box, installed, noAdmin: true }) : null;
    return refuse(term, parsed.json, why === null ? refuseSizingMessage(sizing, box) : `foxden install: ${why}`, { ok: false, phase: "sizing", sizing });
  }
  // The BOX-level check per-product ones structurally cannot make (checkIngressPorts).
  const probeIngress = async () =>
    checkIngressPorts(runner, manifests, await psNames(runner).catch(() => []), await ingressCaddyIsUp(runner));

  // The gate is on the PROBE: see the single-product path.
  const factsById: Record<string, Facts> = {};
  if (person) {
    const failed = await watched(term, "looking at this server", async () => {
      const [ingress] = await Promise.all([
        probeIngress(),
        ...manifests.map(async (manifest) => {
          factsById[manifest.id] = await gatherFacts({ runner, fs, manifest, installDir: manifest.installDir, fetchImpl, registry: givenRegistry(manifest, deps.env) });
        }),
      ]);
      return [...manifests.flatMap((m) => runChecks(factsById[m.id]!, m, { noIpLookup: true })), ...(ingress ? [ingress] : [])]
        .filter((c) => c.status === "fail" && ANSWER_INDEPENDENT_BLOCKING.has(c.id));
    });
    if (failed.length > 0) return failJson(false, notReady(failed), { caps });
  }

  const here = await installedOn(fs);
  const asked = await interview(term, parsed, {
    ...deps,
    boxFs: fs,
    boxHost: deps.remote ? deps.host : null,
    manifests,
    args,
    known: { ...knownHere(here), ...(await resumedAnswers(fs, statePath, parsed)) },
  });
  if (typeof asked === "number") return asked;
  const { answers, steps, sources, addressTaken } = asked;
  const domain = answers.domain ?? "";

  // --- 3. Preflight, the answer half --------------------------------------
  // For a person the record is waited for while the apps are put in place (dns.ts); a script is told now.
  const names = person
    ? await dnsFor(term, parsed, { runner, host: deps.remote ? deps.host : null, probe: deps.dnsProbe, domain, names: manifests.map((m) => productHost(m, domain)), addrs: Object.values(factsById).flatMap((f) => f.interfaceAddrs) })
    : null;
  if (names !== null && parsed.tlsMode !== "internal") {
    const settled = await stillThisDomain(term, parsed, fs, { ask: deps.ask, domain, given: deps.domainSettled === true || sources.domain !== "installed", record: names.record, ...(deps.domainExists ? { domainExists: deps.domainExists } : {}) });
    if (settled !== null) return settled;
  }
  if (names === null) {
    const allChecks: Array<{ product: string; checks: CheckResult[] }> = [];
    for (const manifest of manifests) {
      const host = productHost(manifest, domain);
      const gathered = await gatherFacts({ runner, fs, manifest, installDir: manifest.installDir, fetchImpl, registry: givenRegistry(manifest, deps.env) });
      const facts = await withPublicIp(runner, await domainFacts(gathered, manifest, host), host, caps, { noIpLookup: parsed.noIpLookup });
      factsById[manifest.id] = facts;
      const checks = runChecks(facts, manifest, { domain: host, noIpLookup: parsed.noIpLookup });
      allChecks.push({ product: manifest.name, checks });
      if (!parsed.json) {
        console.log(`\n${manifest.title} (${host}):`);
        renderChecks(caps, checks);
      }
    }
    // Judged after argv is. Never skipped: an occupied 80/443 must stop the install (16-HIGH 5).
    const ingressPorts = await probeIngress();
    if (ingressPorts) {
      allChecks.push({ product: "This server", checks: [ingressPorts] });
      if (!parsed.json) {
        console.log("\nThis server (shared ingress):");
        renderChecks(caps, [ingressPorts]);
      }
    }
    const groups = allChecks.map((g) => ({ label: g.product, failed: g.checks.filter((c) => c.status === "fail" && BLOCKING_CHECKS.has(c.id)) })).filter((g) => g.failed.length > 0);
    if (groups.length > 0) return refuse(term, parsed.json, refusePreflightMessage(groups, addressTaken), { ok: false, phase: "preflight", products: allChecks });
  }

  const cronMarkers = await cronMarkersPresent(runner);

  const inputs: ProductPlanInput[] = [];
  const { offline } = deps;
  const newest = person ? statusLine(caps, "finding the newest versions", { motion: term.allowMotion, ...(term.write ? { write: term.write } : {}) }) : null;
  try {
    for (const manifest of manifests) {
      const facts = factsById[manifest.id]!;
      const passphrase = passphraseFileFor(manifest.id, answers, facts.envValues);
      const initFacts = await initFactsFor(fs, manifest, facts, async () => cronMarkers, passphrase);
      // The pin, resolved before the plan.
      const registry = givenRegistry(manifest, deps.env);
      const tag = await resolveInstallTag({ manifest, answers, fetchImpl, offline, ...(registry ? { registry } : {}) });
      const pullRefused = registryRefusal(manifest, answers, tag);
      if (pullRefused) {
        newest?.stop();
        return refuse(term, parsed.json, pullRefused, { ok: false, phase: "registry" });
      }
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
  } finally {
    newest?.stop();
  }
  const ingressInstalled = await fs.exists(`${INGRESS_DIR}/docker-compose.yml`);
  let multi: MultiPlan;
  let tlsMode: TlsMode = "public";
  try {
    const caddyPath = `${INGRESS_DIR}/Caddyfile`;
    const previousCaddy = await fs.exists(caddyPath) ? await fs.readFile(caddyPath) : null;
    tlsMode = resolveTlsMode(parsed.tlsMode, previousCaddy);
    if (ingressInstalled && previousCaddy === null) throw new Error("The installed shared proxy has no Caddyfile. Restore its certificate policy before running init.");
    const company = companyHere(here);
    multi = buildMultiPlan(inputs, answers, { installedShared, installedArctic, ingressInstalled, box, tlsMode, ...(company ? { company } : {}) });
  } catch (error) {
    return refuse(term, parsed.json, (error as Error).message, { ok: false, phase: "plan" });
  }

  const existing = here.map((p) => p.manifest.id);
  /** The apps a person is told about: the new ones, or with none new the ones named. An Admin that was here before takes
   * part in either, without being what this is about. */
  const shown = (was: ReadonlySet<string>): string[] => {
    const fresh = ids.filter((id) => !was.has(id));
    const named = ids.filter((id) => id !== ADMIN_PRODUCT_ID);
    return fresh.length > 0 ? fresh : named.length > 0 ? named : ids;
  };
  // An internal certificate authority asks nobody outside, so nothing waits for the public record.
  const record = names === null || tlsMode === "internal" ? [] : names.record;
  if (person && !parsed.dryRun) {
    const ids = shown(new Set(existing));
    const doing = existing.length === 0 ? "first" : ids.some((id) => existing.includes(id)) ? "again" : "more";
    if (!parsed.resume) sayAll(renderSummary(caps, { host: deps.host, apps: multi.products.filter((p) => ids.includes(p.id)), doing, record }));
  } else if (!parsed.json) {
    const once = (step: PlanStep) => {
      console.log(`  ${symbol(caps, "ok")} ${step.title}`);
      for (const line of step.preview) console.log(paint(caps, `        ${line}`, "dim"));
    };
    console.log("\nFirewall (once for the whole server, before any app):");
    once(multi.firewallStep);
    for (const p of multi.products) {
      renderReview(caps, p.plan.steps, p.installDir, p.plan.newSecretKeys, parsed.config, parsed.envFile, deps.stackSource, addressTaken, sources);
    }
    if (multi.ingressSteps) {
      console.log("Shared ingress (once for the whole server):");
      multi.ingressSteps.forEach(once);
      console.log("");
    }
    if (multi.siblingSteps.length > 0) {
      console.log("The apps already here, told about the new ones:");
      multi.siblingSteps.forEach(once);
      console.log("");
    }
  }

  if (parsed.dryRun) {
    note("foxden install --dry-run: nothing was applied.", undefined, term.caps);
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

  const stop = parsed.resume ? null : await confirmApply(caps, parsed, deps.ask, addressTaken);
  if (stop !== null) return stop;
  const startedAt = person ? Date.now() : runStartedAt;

  await fs.mkdir(STATE_DIR);
  const resume = await resumeState(fs, statePath, parsed, answers, steps, caps, ids, existing);
  if (typeof resume === "number") return resume;
  const say: { on: (text: string) => void } = { on: () => {} };
  const allSteps: PlanStep[] = [
    multi.firewallStep,
    ...multi.products.flatMap((p) => p.plan.steps),
    ...(record.length > 0 ? [dnsStep(names!.watch, (text) => say.on(text))] : []),
    ...(multi.ingressSteps ?? []),
    ...multi.siblingSteps,
  ];
  const applied = await applySteps(term, parsed, allSteps, resume, execContext(runner, fs, fetchImpl, sleep), runner, statePath, null, (on) => (say.on = on));
  if (typeof applied === "number") return applied;

  // Same record as the single-product path (install-record.ts).
  for (const p of multi.products) await recordInstall(fs, p.id, p.installDir);

  // What the products now agree on is typed once from here on (/etc/foxden/suite.env); `foxden settings` shows it.
  await adoptInstalled(fs);

  // Without the record no certificate can come: said on the end screen, not waited for.
  const late = record.length > 0 && !(await names!.watch()).ready;
  const certificates = certificateWait(term, parsed.json, sleep);
  const handover = await gatherHandover({
    products: multi.products.map((p) => ({
      id: p.id,
      name: p.name,
      url: p.url,
      installDir: p.installDir,
      generatedKeys: p.plan.generatedKeys,
      backupPassphraseFile: p.backupPassphraseFile,
      signIn: signInFor(loadManifest(p.id), answers, sources),
    })),
    fs,
    fetchImpl,
    elapsedMs: Date.now() - startedAt,
    ...certificates.input,
    ...(late ? { tlsWaitMs: 0 } : {}),
  });
  certificates.done();
  handover.tlsMode = tlsMode;
  // The box as the run first found it, not as now: a resumed first install hands over as a first install.
  const before = new Set(resume.existedBefore);
  handover.joinedLater = before.has(ADMIN_PRODUCT_ID)
    ? inputs.filter((i) => i.manifest.id !== ADMIN_PRODUCT_ID && !before.has(i.manifest.id)).map((i) => i.manifest.title)
    : [];
  if (parsed.json) {
    emitJson({ ok: true, products: handover.products, applied });
    return 0;
  }
  sayDone(caps, args, deps.env, renderDone(caps, handover, { host: deps.host, person, record: late ? record : [], only: shown(before) }));
  return 0;
}
