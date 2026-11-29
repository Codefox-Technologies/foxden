/**
 * `foxden doctor [--product <id>] [--json] [--install-dir <dir>]
 * [--domain <domain>] [--no-ip-lookup]`: preflight and diagnose (plan T6),
 * at parity with install.sh's preflight and deploy/preflight.sh's gate.
 * Checks are pure functions over `facts.ts`'s `Facts`; this file parses argv,
 * makes the one conditional network call, and renders.
 * Doctor examines the WHOLE box: with several products installed and none
 * named, it sweeps every one of them (the box-wide rows once, the product-bound
 * rows per product) rather than asking which: as `brew doctor` and
 * `gitlab:check` do. `--product` narrows; it is never a prompt.
 * Public-IP method (§4.9 "nothing phones home"): DNS is compared with this
 * box's own interfaces locally first. The third-party fallback runs only when a
 * domain was given, its A record resolved, nothing matched an interface,
 * `--no-ip-lookup` was absent: and only after announcing it on stderr FIRST.
 */
import { dnsResolverVia, publicIpLookup } from "../adapters/dns.ts";
import { productOrRefuse } from "../product.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { resolveProducts, rootedAt } from "./resolve-product.ts";
import { RealFs } from "../ports/fs.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { writeLines } from "../term/streams.ts";
import { runChecks, dnsMatches, type CheckResult } from "./doctor/checks.ts";
import { gatherFacts, type Facts } from "./doctor/facts.ts";
import { plural } from "../term/format.ts";
import { hostProfileLine } from "../adapters/host-facts.ts";
import { emitJson, failJson, note, type EmitJson } from "../term/json.ts";
import { cardFromMessage } from "../term/card.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { editDistance, emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import { statusLine } from "../term/live.ts";
import { asciify, columns, dot, paint, symbol, visibleWidth, type Role } from "../term/render.ts";
import { fitMeterWidth, meter } from "../term/meter.ts";
import { motion as motionAllowed } from "../term/motion.ts";
import { settleRows, type SettleRow } from "../term/settle.ts";
import { writeLastVerdict, type DoctorSummary } from "../last-verdict.ts";
import { loadManifest } from "../manifest/load.ts";
import { isOffline } from "../network.ts";
import { BYTES_PER_GB } from "../sizing/engine.ts";

const USAGE = [
  "foxden doctor: usage: foxden doctor [--product <id>] [--domain <domain>] [--json]",
  "                                    [--install-dir <dir>] [--no-ip-lookup]",
  "                                    [--service <id>] [--check <id>] [--all]",
  "  foxden doctor                              every check on the box you are driving, every product on it",
  "  foxden doctor --product fennec             only that product's rows (the box-wide rows always run)",
  "  foxden doctor --domain meet.example.com    also verify that name's A record points here",
  "  foxden doctor --service enrichment         only the checks tied to one service",
  "  foxden doctor --check bot-session-age      run one check by id",
  "  foxden doctor --all                        every row, passes included, by layer (the default lists only what is wrong)",
  "  foxden doctor --json                       one JSON document for a script or an agent",
  "",
  "Beyond the host/network/install/data checks, doctor also runs the per-service",
  "checks each product's manifest declares. Today: bot-session-age (Arctic's",
  "bot Google account, 14-day session wall) and enrichment-provider (Fennec's",
  "Lusha key, if set). A retired AI key left in a product's .env is named by",
  "retired-keys. Admin's own row admin-control says whether its console can",
  "still change this server's settings. `foxden services` is the operable side",
  "of that matrix: the drill-down page for one service, with mode/env/docs/checks.",
].join("\n");

export interface DoctorDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  fetchImpl?: typeof fetch;
  /** Test seam: the reveal stagger between result lines. */
  sleep?: (ms: number) => Promise<void>;
  /** The pre-`caps` spelling of the platform, still honoured over `caps.platform`. */
  platform?: string;
  /** The run's environment, threaded from `main` (plan §10b). */
  env?: Env;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
  /** Kept for the callers that pass it (`checkup`, tests): doctor asks nothing
   *: a box with several products is swept, not picked from. */
  interactive?: boolean;
  /** Where the `--json` document goes; `restore` passes a collector so the
   * report rides inside its own. */
  emit?: EmitJson;
  /** Where the human report is written (the launcher hands stdout's, plan §7). */
  write?: (s: string) => void;
  /** THIS machine's filesystem, for the last-verdict cache: never the box's
   * (`SshFs.mkdir` drops its mode). An injected `deps.fs` wins. */
  localFs?: FsPort;
  /** No prose on stderr under `--json`: `checkup` draws its own rung. */
  quiet?: boolean;
}

interface ParsedArgs {
  json: boolean;
  installDir?: string;
  domain?: string;
  noIpLookup: boolean;
  /** One service's doctorChecks plus the universal Host section. */
  service?: string;
  /** Run exactly one check by id: no sections rendered, one row of output. */
  check?: string;
  /** Hide pass rows and empty section headers; keep warns, fails and fixes. */
  failOnly: boolean;
  /** Every row by layer, passes and the box profile included. */
  all: boolean;
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { json: false, noIpLookup: false, failOnly: false, all: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--install-dir") {
      parsed.installDir = args[++i];
    } else if (arg === "--domain") {
      parsed.domain = args[++i];
    } else if (arg === "--no-ip-lookup") {
      parsed.noIpLookup = true;
    } else if (arg === "--fail-only") {
      // The default view already lists only what is wrong; kept so a script that passes it still runs.
      parsed.failOnly = true;
    } else if (arg === "--all") {
      parsed.all = true;
    } else if (arg === "--service") {
      parsed.service = args[++i];
    } else if (arg === "--check") {
      parsed.check = args[++i];
    } else if (arg === "--product") {
      i++; // consumed by resolveProduct
    }
  }
  return parsed;
}

/** Products gathered at once after the first. Each is ~17 remote probes; the
 * ssh mux makes them cheap, but not free, and a box's MaxSessions is finite. */
const GATHER_CONCURRENCY = 3;

/** The rows that are about the box, not a product: their checks never read the
 * manifest (only `egress-ghcr`'s fix line names one). A sweep reports each
 * once, off the first product's gather; every other row is per product. */
const BOX_WIDE_IDS: ReadonlySet<string> = new Set([
  "disk",
  "os-supported",
  "pkg-manager-known",
  "init-supported",
  "arch-supported",
  "libc-known",
  "container-runtime-present",
  "container-compose-present",
  "cgroups-v2",
  "ipv4-or-ipv6",
  "virt-hint",
  "host-facts",
  "root",
  "docker-present",
  "docker-version",
  "dns",
  "egress-ghcr",
  "mcp-connected",
]);

type Manifest = import("../manifest/schema.ts").Manifest;

/** Restrict runChecks output to what the flags asked for. `--check` is exact;
 * `--service` intersects services[].doctorChecks, so a typo yields nothing. */
function narrow(all: CheckResult[], parsed: ParsedArgs, manifests: readonly Manifest[]): CheckResult[] {
  if (parsed.check) return all.filter((r) => r.id === parsed.check);
  if (parsed.service) {
    const service = manifests.flatMap((m) => m.services ?? []).find((s) => s.id === parsed.service);
    if (!service) return [];
    const ids = new Set(service.doctorChecks);
    // Host rows too: hiding them would mask a red root cause upstream.
    const hostIds = new Set(SECTIONS.find((s) => s.title === "Host")?.ids ?? []);
    return all.filter((r) => ids.has(r.id) || hostIds.has(r.id));
  }
  return all;
}

const ROLE_BY_STATUS: Record<CheckResult["status"], Role> = { pass: "ok", warn: "warn", fail: "error" };
const SYMBOL_BY_STATUS: Record<CheckResult["status"], "ok" | "warn" | "fail"> = {
  pass: "ok",
  warn: "warn",
  fail: "fail",
};

/** The layer an operator has to fix: machine, network, install or data.
 * Render-only: `section` on CheckResult would change `--json`'s `checks[]`. */
const SECTIONS: ReadonlyArray<{ title: string; ids: readonly string[] }> = [
  {
    title: "Host",
    // Host portability rows land under Host too (the "no Other section" invariant).
    ids: [
      "os-supported",
      "pkg-manager-known",
      "init-supported",
      "arch-supported",
      "libc-known",
      "container-runtime-present",
      "container-compose-present",
      "cgroups-v2",
      "virt-hint",
      "host-facts",
      "root",
      "docker-present",
      "docker-version",
      "sizing",
      "disk",
    ],
  },
  { title: "Network", ids: ["ports-80-443", "dns", "egress-ghcr", "ipv4-or-ipv6"] },
  { title: "Install", ids: ["env-file", "retired-keys", "stack-name", "health", "stack-files", "updater-auto", "people-managed-by", "suite-env"] },
  {
    title: "Data",
    ids: ["db-major", "db-app-superuser", "db-drill-image", "backup-cron", "backup-fresh", "backup-passphrase", "escrow-warning"],
  },
  { title: "Email", ids: ["email-spf", "email-dkim", "email-dmarc", "email-webhook-registered"] },
  { title: "Services", ids: ["bot-session-age", "enrichment-provider", "mcp-connected"] },
];

export interface RenderHumanOptions {
  sleep?: (ms: number) => Promise<void>;
  /** Print only the rows that are not `pass` (`--fail-only`). */
  failOnly?: boolean;
  /** Motion allowed: `--no-anim` / `FOXDEN_NO_ANIM`; doctor staggered anyway. */
  motion?: boolean;
  /** The sink. Defaults to `writeLines` (`term/streams.ts`). */
  write?: (s: string) => void;
}

/** Draw the report. Every row settles (M5, `settleRows`): the glyph lands bold,
 * then relaxes to the plain line a pipe gets in one burst: the settled output
 * is the contract. Grid widths are fixed first, so no row shifts on screen. */
export async function renderHuman(
  results: CheckResult[],
  caps: Capabilities,
  { sleep, failOnly = false, motion = true, write = writeLines }: RenderHumanOptions = {},
): Promise<void> {
  // One grid over all findings so `observed` starts at the same column
  // everywhere; colour lives on the glyph.
  // `observed` and `fix` quote the box back, so both cross the untrusted filter
  // (audit 17 §F5). `--json` `checks[]` keeps the bytes: the published shape.
  const lines = columns(
    results.map((r) => [
      paint(caps, symbol(caps, SYMBOL_BY_STATUS[r.status]), ROLE_BY_STATUS[r.status]),
      `${r.id}:`,
      asciify(caps, stripEscapes(r.observed)),
    ]),
    // Two in from the heading; the id column yields before the finding.
    Math.max(40, caps.columns - 2),
  );
  const rowById = new Map(results.map((r, i) => [r.id, { result: r, line: lines[i]! }]));

  // A check added to runChecks and forgotten here must still be reported.
  const mapped = new Set(SECTIONS.flatMap((s) => s.ids));

  // A sweep's rows carry `product`: the box-wide ones (none) come first, then
  // one block per product, in the order the sweep ran them. A single-product
  // run has no `product` anywhere and draws as it always did.
  const blocks: Array<{ product: string | undefined; rows: Array<{ result: CheckResult; line: string }> }> = [];
  results.forEach((r, i) => {
    const row = { result: r, line: lines[i]! };
    const last = blocks[blocks.length - 1];
    if (last && last.product === r.product) last.rows.push(row);
    else blocks.push({ product: r.product, rows: [row] });
  });
  const swept = blocks.some((b) => b.product !== undefined);

  // Only a finding carries a verdict (`kind`).
  const rows: SettleRow[] = [];
  for (const block of blocks) {
    const byId = new Map(block.rows.map((row) => [row.result.id, row]));
    const unmapped = block.rows.filter((row) => !mapped.has(row.result.id)).map((row) => row.result.id);
    const groups = unmapped.length > 0 ? [...SECTIONS, { title: "Other", ids: unmapped }] : SECTIONS;
    // Under a product heading the sections step in by two, as a block within a block.
    const indent = swept && block.product !== undefined ? "  " : "";
    let headed = false;
    for (const group of groups) {
      let found = group.ids.map((id) => byId.get(id)).filter((row) => row !== undefined);
      if (failOnly) found = found.filter((r) => r!.result.status !== "pass");
      if (found.length === 0) continue;
      if (rows.length > 0) rows.push({ line: "" });
      if (!headed && indent !== "") {
        rows.push({ line: paint(caps, productHeading(block.product!), "heading") });
        headed = true;
      }
      rows.push({ line: `${indent}${paint(caps, group.title, "heading")}` });
      for (const { result, line } of found) {
        // Two in from the heading; the grid's first cell is the glyph.
        rows.push({ kind: SYMBOL_BY_STATUS[result.status], line: `${indent}  ${line}` });
        if (result.status !== "pass" && result.fix) {
          // Two spaces in from its own finding, as before.
          rows.push({ line: paint(caps, asciify(caps, `${indent}    → ${stripEscapes(result.fix)}`), "dim") });
        }
      }
    }
  }

  // The settle needs a screen and a colour; anything less gets plain rows, no
  // cursor byte.
  if (motion && caps.interactive && caps.color !== "none") {
    await settleRows(caps, rows, { write, sleep });
  } else {
    for (const row of rows) write(`${row.line}\n`);
  }
}

/** A sweep's product heading: the brand name, with the id where it differs. */
function productHeading(id: string): string {
  const name = loadManifest(id).name;
  return name.toLowerCase() === id ? name : `${name} (${id})`;
}

/** The resources block under the `host:` line. The bar is the FLOOR as a share
 * of what the box has, NOT utilisation: half filled means half is headroom:
 * the same comparison `checkSizing` decides in words. [] when the box did not
 * yield all three numbers; an empty bar would read as "zero", not "unknown". */
export function resourceBlock(
  facts: Facts,
  manifest: import("../manifest/schema.ts").Manifest,
  caps: Capabilities,
): string[] {
  const { nproc: vcpu, ramBytes, diskAvailBytes } = facts;
  if (vcpu === null || ramBytes === null || diskAvailBytes === null) return [];

  const floor = [...manifest.sizing.tiers].sort((a, b) => a.vcpu - b.vcpu)[0];
  if (!floor) return [];

  const ramGb = ramBytes / BYTES_PER_GB;
  const diskGb = diskAvailBytes / BYTES_PER_GB;

  // Mirrors `checkSizing`: once the product is installed, free disk is judged
  // against the tier's operating headroom rather than the fresh-install floor
  // (the images have already eaten the difference). Drawing the floor there
  // would paint a red bar under a passing verdict.
  const diskNeed = facts.envFileExists ? manifest.sizing.headroomGb : floor.diskGb;

  const spec = [
    { label: "vCPU", have: vcpu, need: floor.vcpu, unit: "" },
    { label: "RAM", have: ramGb, need: floor.ramGb, unit: " GB" },
    { label: "disk", have: diskGb, need: diskNeed, unit: " GB free" },
  ];
  const fmt = (v: number, unit: string) => (unit === "" ? String(v) : v.toFixed(1));
  const numbers = spec.map(
    (r) => `needs ${fmt(r.need, r.unit)} ${dot(caps)} has ${fmt(r.have, r.unit)}${r.unit}`,
  );

  // Size the bar against `columns()`'s widest cell, not a guessed 80: a
  // wrapped meter reads as two bars at wrong lengths.
  const labelWidth = Math.max(...spec.map((r) => r.label.length)) + 2; // the two-space indent
  const numbersWidth = Math.max(...numbers.map(visibleWidth));
  const width = fitMeterWidth(caps, labelWidth + 2 + 2 + numbersWidth);

  const row = (i: number): string[] => {
    const { label, have, need } = spec[i]!;
    // Zero of something is short by definition, rather than a non-finite need/0.
    const fraction = have > 0 ? need / have : 1;
    const role: Role = have < need ? "error" : "ok";
    if (width === 0) return [`  ${label}`, paint(caps, numbers[i]!, role)];
    return [`  ${label}`, meter(caps, fraction, role, width), numbers[i]!];
  };

  const headings = [
    `Resources: what ${manifest.name}'s ${floor.id} tier claims of this box`,
    `Resources: ${manifest.name} ${floor.id} tier`,
    "Resources",
  ].map((h) => asciify(caps, h));
  const heading =
    headings.find((h) => visibleWidth(h) <= caps.columns) ?? headings[headings.length - 1]!;

  // No `maxWidth` budget: the grid's budget wraps the widest NON-FINAL column
  // (the meter), splitting a bar. `fitMeterWidth` already guarantees the fit.
  return [paint(caps, heading, "heading"), ...columns([row(0), row(1), row(2)])];
}

/** The one-line verdict plus the next edge in the command graph. Advisories (a warning nothing is wrong without) are
 * named apart and never counted as something to look at. */
function renderSummary(
  results: CheckResult[],
  caps: Capabilities,
  write: (s: string) => void,
  /** Every product examined already has a .env: `init` is not the next step on a running box. */
  installed = false,
): void {
  const pass = results.filter((r) => r.status === "pass").length;
  const advisory = results.filter((r) => r.advisory === true).length;
  const warn = results.filter((r) => r.status === "warn" && r.advisory !== true).length;
  const fail = results.filter((r) => r.status === "fail").length;

  const found: string[] = [];
  if (fail > 0) found.push(paint(caps, plural(fail, "failure"), "error"));
  if (warn > 0) found.push(paint(caps, plural(warn, "warning"), "warn"));
  const head = found.length > 0 ? found.join(", ") : "Nothing to fix";
  const tail = [`${plural(pass, "check")} pass`, ...(advisory > 0 ? [`${advisory} good to know`] : [])];
  write("\n");
  write(`${asciify(caps, `${head}; ${tail.join("; ")}`)}\n`);

  if (fail > 0) {
    write(`${paint(caps, `Fix the ${symbol(caps, "fail")} items above, then re-run foxden doctor.`, "dim")}\n`);
  } else if (installed) {
    write(`${paint(caps, warn > 0 ? "Nothing blocking. Review the warnings above; foxden status shows what is running." : "foxden status shows what is running.", "dim")}\n`);
  } else if (warn > 0) {
    write(`${paint(caps, "Nothing blocking. Review the warnings, then: foxden init", "dim")}\n`);
  } else {
    write(`${paint(caps, "This box is ready. Next: foxden init", "dim")}\n`);
  }
}

/** The run's verdict for the hub badge (last-verdict.ts): ids and counts only,
 * never `observed`. Best effort: an unwritable cache is a missing hint. */
async function rememberVerdict(fs: FsPort, env: Env, host: string | null, results: CheckResult[]): Promise<void> {
  const fail = results.filter((r) => r.status === "fail");
  const advisory = results.filter((r) => r.advisory === true).length;
  const warn = results.filter((r) => r.status === "warn" && r.advisory !== true);
  const summary: DoctorSummary = {
    pass: results.filter((r) => r.status === "pass").length,
    advisory,
    warn: warn.length,
    fail: fail.length,
    failing: fail.map((r) => r.id),
    warning: warn.map((r) => r.id),
    verdictWord: fail.length > 0 ? "not ready" : warn.length > 0 ? "running but" : "fit",
  };
  try {
    await writeLastVerdict(fs, env, host, "doctor", summary);
  } catch {
    // The verdict is on screen; the cache is only a hint.
  }
}

export async function run(args: string[], deps: DoctorDeps = {}): Promise<number> {
  const resolvedCaps = deps.caps ?? processCapabilities(args);
  if (wantsHelp(args)) {
    return emitHelp(args, "doctor", asciify(resolvedCaps, USAGE), resolvedCaps);
  }
  const badFlag = flagFailure("foxden doctor", args, resolvedCaps, {
    boolean: ["--no-ip-lookup", "--fail-only", "--all"],
    valued: ["--domain", "--install-dir", "--service", "--check"],
    // No words: `foxden doctor zzextra --json` ran the full doctor.
    positionals: 0,
  });
  if (badFlag !== null) return badFlag;
  const env = deps.env ?? {};
  const caps = deps.platform === undefined ? resolvedCaps : { ...resolvedCaps, platform: deps.platform };
  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;

  // Doctor examines "this box", which on an unconnected Mac is the laptop: it
  // read the local Docker's unrelated compose project and reported seven scary
  // failures about a machine nothing will be installed on.
  const refused = refuseOnLaptop({
    command: "foxden doctor",
    verb: "examines",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json: args.includes("--json"),
    caps,
    env,
  });
  if (refused !== null) return refused;

  const emit = deps.emit ?? emitJson;
  const runner = deps.runner ?? product.target.runner;
  const fs = deps.fs ?? product.target.fs;
  const fetchImpl = deps.fetchImpl ?? product.target.fetchImpl;
  const parsed = parseArgs(product.rest);

  const resolved = await resolveProducts(args, fs, env);
  // `--install-dir` re-roots ONE manifest; with several on the box and none
  // named it would move every product to the same directory.
  const refusal = !resolved.ok
    ? resolved.error
    : parsed.installDir !== undefined && resolved.manifests.length > 1
      ? `foxden doctor: several products are installed on this box (${resolved.manifests.map((m) => m.id).join(", ")}); ` +
        "--install-dir names one product's directory, so pass --product <id> with it."
      : null;
  if (!resolved.ok || refusal !== null) {
    const error = refusal!;
    // The one refusal helper: the resolver's words and `hints` (product.ts),
    // through the caller's seam where one carries the document.
    if (deps.emit === undefined) return failJson(parsed.json, error, { caps: resolvedCaps });
    if (!deps.quiet) note(error, undefined, resolvedCaps);
    const hints = cardFromMessage(error).fix ?? [];
    if (parsed.json) emit({ ok: false, error, ...(hints.length > 0 ? { hints } : {}) });
    return 2;
  }
  // Re-rooted at the dir this run operates on, so every `<installDir>/…` path
  // the manifest states (backups, the bot last-auth marker) names the real one
  // rather than the compiled default.
  const manifests = resolved.manifests.map((m) => rootedAt(m, parsed.installDir));
  const sweep = manifests.length > 1;

  // Several checks render the product's own numbers and docs URL, so a guessed
  // product must never read as a stated one.
  if (resolved.defaulted && !parsed.json) {
    note(
      paint(
        caps,
        `nothing installed on this box yet; checking it against ${manifests[0]!.name}'s requirements ` +
          "(`--product <id>` for another; `foxden list` for all of them)",
        "dim",
      ), undefined, resolvedCaps,
    );
  }

  const allowMotion = motionAllowed(caps, args, env);
  const write = deps.write ?? writeLines;
  // Plan §7: one stream owns the owned screen. The launcher's stdout writer
  // draws inside the alternate buffer; with none it keeps stderr (`2> log`).
  const pulse = statusLine(
    caps,
    sweep ? `examining this box (${manifests.length} products)` : "examining this box",
    { motion: allowMotion, write: deps.write },
  );
  // One gather per product; the box-wide facts (host profile, Claude Code's
  // registry) are read with the first and reused, so a five-product box does
  // not run `claude mcp list` five times.
  // DNS is the box's view, not this laptop's: resolved over the same runner, once per name for every product.
  const dnsResolver = product.target.host === null ? undefined : dnsResolverVia(runner);
  const gatherOne = (manifest: Manifest, reuse?: { hostFacts: Facts["hostFacts"]; mcp: Facts["mcp"] }) =>
    gatherFacts({
      ...(dnsResolver ? { dnsResolver } : {}),
      runner,
      fs,
      manifest,
      installDir: manifest.installDir,
      domain: parsed.domain,
      fetchImpl,
      // `claude` lives where the operator sits. Not under --offline: `claude mcp
      // list` health-checks every server it holds, which is egress from here.
      ...(isOffline(args, env) ? {} : { localRunner: product.target.host === null ? runner : new LocalRunner(env) }),
      ...(reuse ? { reuse } : {}),
    });

  // The first gather is what establishes `reuse`. The rest depend on nothing in
  // each other, so they go out together rather than one wave of ~17 probes per
  // product: the difference between a five-product doctor and one product's.
  // Capped: an ssh mux makes each exec cheap, but a box with a low MaxSessions
  // will throttle a whole fleet's worth at once. Results stay in manifest order.
  const [first, ...rest] = manifests;
  const gathered: Array<{ manifest: Manifest; facts: Facts }> = [];
  if (first !== undefined) {
    const facts = await gatherOne(first);
    gathered.push({ manifest: first, facts });
    const reuse = { hostFacts: facts.hostFacts, mcp: facts.mcp };
    for (let i = 0; i < rest.length; i += GATHER_CONCURRENCY) {
      const batch = rest.slice(i, i + GATHER_CONCURRENCY);
      const done = await Promise.all(batch.map((manifest) => gatherOne(manifest, reuse)));
      batch.forEach((manifest, j) => gathered.push({ manifest, facts: done[j]! }));
    }
  }
  pulse.stop();

  // The one conditional, announced, third-party call (see file header). The
  // DNS facts are the box's, so one lookup serves every product.
  const facts = gathered[0]!.facts;
  let publicIp: Pick<Facts, "publicIp" | "lookupPerformed"> | null = null;
  if (facts.domain && facts.dnsA && facts.dnsA.length > 0 && !dnsMatches(facts.dnsA, facts.interfaceAddrs)) {
    if (parsed.noIpLookup) {
      note(`foxden doctor: no interface matches the DNS A record for ${facts.domain}; public-IP fallback skipped (--no-ip-lookup)`, undefined, resolvedCaps);
    } else {
      note(
        `foxden doctor: no interface on this box matches the DNS A record for ${facts.domain}; ` +
          "looking up this box's public IP via https://checkip.amazonaws.com (skip with --no-ip-lookup)", undefined, resolvedCaps,
      );
      publicIp = { publicIp: await publicIpLookup(runner), lookupPerformed: true };
    }
  }
  const finalFacts: Facts = { ...facts, ...(publicIp ?? {}) };

  // The box-wide rows once, off the first product; every other row per
  // product, tagged so the render and `--json` can tell whose it is.
  const fullResults: CheckResult[] = [];
  gathered.forEach(({ manifest, facts: own }, i) => {
    const checks = runChecks({ ...own, ...(publicIp ?? {}) }, manifest, { domain: parsed.domain, noIpLookup: parsed.noIpLookup });
    if (!sweep) {
      fullResults.push(...checks);
      return;
    }
    for (const r of checks) {
      if (BOX_WIDE_IDS.has(r.id)) {
        if (i === 0) fullResults.push(r);
      } else {
        fullResults.push({ ...r, product: manifest.id });
      }
    }
  });
  const results = narrow(fullResults, parsed, manifests);

  // A --check/--service naming nothing is a wrong command, not a passing one:
  // exit 2 naming the closest match, as --product does.
  if ((parsed.check || parsed.service) && results.length === 0) {
    const knownChecks = fullResults.map((r) => r.id);
    const knownServices = manifests.flatMap((m) => m.services ?? []).map((s) => s.id);
    const target = parsed.check ?? parsed.service!;
    const pool = parsed.check ? knownChecks : knownServices;
    // The suite's one edit distance (term/usage.ts); the threshold is local.
    const near = (() => {
      let best: string | null = null;
      let bestD = Infinity;
      for (const cand of pool) {
        const d = editDistance(target.toLowerCase(), cand.toLowerCase());
        if (d < bestD && d <= Math.min(3, cand.length)) {
          best = cand;
          bestD = d;
        }
      }
      return best;
    })();
    const label = parsed.check ? "check" : "service";
    const msg = `foxden doctor: unknown ${label} "${target}"${near ? ` (did you mean \`${near}\`?)` : ""}. Known ${label}s: ${pool.join(", ") || "(none for this product)"}`;
    if (parsed.json) emit({ ok: false, error: msg });
    else note(msg, undefined, resolvedCaps);
    return 2;
  }

  const anyFail = results.some((r) => r.status === "fail");
  const exitCode = anyFail ? 1 : 0;

  // Under --json and --quiet too. Not under --check/--service: a partial run
  // must not overwrite the full verdict.
  if (!parsed.check && !parsed.service) {
    await rememberVerdict(deps.localFs ?? deps.fs ?? new RealFs(), env, product.target.host, results);
  }

  if (parsed.json) {
    // `error` names the rows and ends in the `→` line, on stderr too: `ok:false`
    // with `checks[]` alone was an undocumented third shape.
    const failed = results.filter((r) => r.status === "fail").map((r) => r.id);
    const said = anyFail
      ? `foxden doctor: ${failed.length} check${failed.length === 1 ? "" : "s"} failed: ${failed.join(", ")}.\n` +
        "  → foxden doctor --fail-only   each failing row with its fix"
      : null;
    if (said !== null && !deps.quiet) note(said, undefined, resolvedCaps);
    emit({
      // `ok` tracks the exit code, not "doctor ran". Warnings move neither.
      ok: !anyFail,
      ...(said !== null ? { error: said, hints: cardFromMessage(said).fix } : {}),
      ...(sweep ? { products: manifests.map((m) => m.id) } : {}),
      checks: results,
      summary: {
        pass: results.filter((r) => r.status === "pass").length,
        warn: results.filter((r) => r.status === "warn").length,
        fail: results.filter((r) => r.status === "fail").length,
      },
    });
    return exitCode;
  }

  // The default view is what is wrong. The box profile and the three meters are reference figures: drawn when the sizing
  // check is not passing (a number a person acts on), or for `--all`.
  const focus = !parsed.all && !parsed.check;
  const sizingBad = results.some((r) => r.id === "sizing" && r.status !== "pass");
  const showFigures = !focus || sizingBad;
  if (showFigures && finalFacts.hostFacts) {
    // Every field in that line was read off the box.
    note(paint(caps, `host: ${stripEscapes(hostProfileLine(finalFacts.hostFacts))}`, "dim"), undefined, resolvedCaps);
  }

  // Then the shape of the box, which the sizing check's verdict is about. One
  // product's floor: a sweep has a `sizing` row per product instead.
  const resources = sweep || !showFigures ? [] : resourceBlock(finalFacts, manifests[0]!, caps);
  if (resources.length > 0) {
    console.log("");
    for (const line of resources) console.log(line);
    console.log("");
  }

  const shown = focus ? results.filter((r) => r.advisory !== true) : results;
  await renderHuman(shown, caps, {
    sleep: deps.sleep,
    failOnly: parsed.failOnly || focus,
    motion: allowMotion,
    write,
  });
  const goodToKnow = focus ? results.filter((r) => r.advisory === true) : [];
  if (goodToKnow.length > 0) {
    write("\n");
    write(`${paint(caps, "Good to know", "dim")}\n`);
    await renderHuman(goodToKnow, caps, { sleep: deps.sleep, failOnly: true, motion: false, write });
  }
  // --check is "one row" mode: a summary footer would misreport a partial run.
  if (!parsed.check) renderSummary(results, caps, write, gathered.every(({ facts: own }) => own.envFileExists));
  return exitCode;
}
