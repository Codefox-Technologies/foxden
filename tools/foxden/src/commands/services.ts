/**
 * `foxden services`: what each installed product has configured, as the suite's one model says it
 * (`capability-view.ts`: `contracts/config-state.ts` over the product's `.env`), then the operable half of each
 * manifest's `services:` block (schema.ts §"Sovereignty matrix"): where data leaves the box. Never cite "PRD v2
 * §<n>", it resolves to the wrong text in the v1 document.
 * The listing is manifest-wide, not install-wide: only the "current" column
 * reads the box's .env, only --check probes it. On a terminal a picker opens a
 * service's drill-down page; --json/--service/a positional id skip it.
 */
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { localIsServer } from "./menu.ts";
import { RealFs } from "../ports/fs.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { localTarget, targetOrRefuse, type Target } from "../target.ts";
import { catalog, displayWord, productWordsHint } from "../catalog.ts";
import { loadManifest, MANIFEST_IDS } from "../manifest/load.ts";
import { sovereigntyKeys, type Manifest, type ServiceRow } from "../manifest/schema.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { readEnvValues } from "../env/parse.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { motion } from "../term/motion.ts";
import { settleRows, type SettleKind, type SettleRow, type SettleRowsDeps } from "../term/settle.ts";
import { defaultStreams } from "../term/streams.ts";
import { didYouMean, emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import { clackAsk, cancelled, type Ask } from "../term/ask.ts";
import { explainUnknownProduct, locateInstall, manifestAt, operableProductId } from "./resolve-product.ts";
import { readInstallRecord } from "../install-record.ts";
import { capabilitiesOf, capabilityLines, type ProductCapabilities } from "../capability-view.ts";
import { asciify, columns, paint, symbol, dot, wrap } from "../term/render.ts";
import { gatherFacts } from "./doctor/facts.ts";
import { runChecks, type CheckResult } from "./doctor/checks.ts";
import type { OperateDeps } from "./deps.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";

// Not "every outside service the suite talks to": registry, CA and public DNS
// are outside services in no manifest (audit 19, finding 5); this is the
// integrations a product can be pointed at. Comment stays outside the array: a
// docs-parity test greps USAGE's source for internal document references.
const USAGE = [
  "foxden services: usage: foxden services [<service>] [--product <id>] [--json] [--check] [--all] [--install-dir <dir>]",
  "",
  "Options",
  "  --product <id>        narrow to one product",
  "  --service <id>        one service's page (the same as naming it as the word)",
  "  --check               also run each service's doctor checks against the box",
  "  --all                 the full grid of every product and capability, ready ones included",
  "  --install-dir <dir>   with --product: read the .env under this directory instead of the product's own",
  "  --json                one JSON document for a script or an agent",
  "",
  "Examples",
  "  foxden services                       every service every product in this build declares",
  "  foxden services enrichment            one service's page (across every product that declares it)",
  "  foxden services --product fennec      narrow to one product",
  "  foxden services --check               also run each service's doctor checks",
  "",
  "Per installed product, each capability (AI, email, calls, sign-in, links, Google, Microsoft)",
  "as ready, missing or misconfigured, whether the suite or the product's own keys supplied it,",
  "and the fix: the words are the suite's, the same ones Admin's Setup page shows.",
  "",
  "Every optional integration the suite can talk to (sign-in, AI, email, enrichment) and",
  "what each one is set to here. Each is shown in one of three modes:",
  "Codefox-operated / operator-supplied / none (the product degrades gracefully),",
  "with what leaves the box named per mode. Internally: the sovereignty matrix.",
].join("\n");

/** Said once when no box is named; without it a laptop fabricated box state on exit 0. */
const NO_BOX_LINE = "no box connected; these are the catalog's declared defaults, not what a box is set to";

export interface ServicesDeps extends OperateDeps {
  fetchImpl?: typeof fetch;
  env: Env;
  /** Manifest loader seam: tests inject a subset without touching disk. */
  loadManifests?: () => Manifest[];
  write?: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** How a settling row reaches the screen (plan §4, M5): writer + clock. */
type RowSettle = Required<SettleRowsDeps>;

interface ParsedArgs {
  json: boolean;
  check: boolean;
  productFlag: string | undefined;
  serviceFlag: string | undefined;
  installDir: string | undefined;
  positional: string | undefined;
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    json: false,
    check: false,
    productFlag: undefined,
    serviceFlag: undefined,
    installDir: undefined,
    positional: undefined,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--json") parsed.json = true;
    else if (arg === "--check") parsed.check = true;
    else if (arg === "--product") parsed.productFlag = args[++i];
    else if (arg === "--service") parsed.serviceFlag = args[++i];
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    // A global valued flag's value is not a service id (`--theme light`).
    else if (arg === "--theme" || arg === "--host" || arg === "--identity") i++;
    else if (!arg.startsWith("-") && !parsed.positional) parsed.positional = arg;
  }
  return parsed;
}

interface ServiceEntry {
  product: Manifest;
  service: ServiceRow;
  /** Env keys the operator supplied, so a page can say which are wired here. */
  envKeysConfigured: Record<string, boolean>;
  /** Is there an `.env` at all? Else "not set" and "not here" are one empty map,
   * and the manifest default read as an observation about the box (audit 11 §18). */
  envPresent: boolean;
}

/** Selected manifests' services in stable order: manifest × wizardStep, then declaration. */
function selectEntries(manifests: readonly Manifest[], env: EnvFile): ServiceEntry[] {
  const rows: ServiceEntry[] = [];
  for (const product of manifests) {
    for (const service of product.services ?? []) {
      const configured: Record<string, boolean> = {};
      // Effective values (`readEnvValues`): `KEY=   # from lusha.com` is as unset
      // here as `config list` says it is.
      for (const k of sovereigntyKeys(service)) configured[k] = (env.values.get(k) ?? "") !== "";
      rows.push({ product, service, envKeysConfigured: configured, envPresent: env.present });
    }
  }
  return rows;
}

/** Supported modes as "codefox / self / none", unavailable omitted. ASCII-safe. */
function modesLine(service: ServiceRow): string {
  const s = service.sovereignty;
  const parts: string[] = [];
  if (s.codefoxOperated) parts.push("codefox");
  if (s.operatorSupplied) parts.push("self");
  if (s.none) parts.push("none");
  return parts.join(" / ");
}

/** Fulfilment on this box, from env. A Codefox-operated mode that names keys is
 * in force once they are set: an issuer makes the product delegate sign-in
 * whatever else is configured. Otherwise BYO wins: "self" when any one declared
 * key set is complete; then a keyless "codefox"; else "none" if allowed, else
 * "not configured". */
function inferMode(entry: ServiceEntry): "codefox" | "self" | "none" | "not configured" {
  const s = entry.service.sovereignty;
  const complete = (keys: readonly string[]): boolean => keys.every((k) => entry.envKeysConfigured[k] === true);
  if (s.codefoxOperated?.envKeys && complete(s.codefoxOperated.envKeys)) return "codefox";
  const os = s.operatorSupplied;
  if (os && [os.envKeys, ...(os.alternatives ?? [])].some(complete)) return "self";
  if (s.codefoxOperated && !s.codefoxOperated.envKeys) return "codefox";
  if (s.none) return "none";
  return "not configured";
}

/** Service's doctor status from a full runChecks pass; empty without --check. */
function statusFor(service: ServiceRow, results: readonly CheckResult[]): CheckResult[] {
  const ids = new Set(service.doctorChecks);
  return results.filter((r) => ids.has(r.id));
}

function worstOf(rows: readonly CheckResult[]): CheckResult["status"] | null {
  if (rows.length === 0) return null;
  if (rows.some((r) => r.status === "fail")) return "fail";
  if (rows.some((r) => r.status === "warn")) return "warn";
  return "pass";
}

async function loadAllManifests(): Promise<Manifest[]> {
  return MANIFEST_IDS.map((id) => loadManifest(id));
}

/** One row per (product, service); doctor status appended only under --check. */
async function renderList(
  entries: readonly ServiceEntry[],
  results: readonly CheckResult[] | null,
  caps: Capabilities,
  settle: RowSettle | null,
  hasBox: boolean,
): Promise<void> {
  if (entries.length === 0) {
    // 12-M4: old wording named a build-internal YAML file, with no next step.
    note("foxden services: nothing in this selection talks to an outside service.", undefined, caps);
    note("  → foxden services            every product in this build", undefined, caps);
    return;
  }
  // `kind` is the verdict glyph `settleRows` lands bold for one flash.
  const kinds: Array<SettleKind | undefined> = [];
  const grid = entries.map((entry) => {
    const mode = inferMode(entry);
    // A warning is about a box; the catalog's default is not one.
    const modeLabel = mode === "not configured" && hasBox ? paint(caps, mode, "warn") : mode;
    const cells: string[] = [
      paint(caps, entry.product.name, "dim"),
      asciify(caps, entry.service.label),
      `[${modesLine(entry.service)}]`,
      asciify(caps, `→ ${modeLabel}`),
    ];
    let kind: SettleKind | undefined;
    if (results !== null) {
      const status = worstOf(statusFor(entry.service, results));
      if (status === null) cells.push(paint(caps, `no checks`, "dim"));
      else if (status === "pass") cells.push(paint(caps, `${symbol(caps, (kind = "ok"))} healthy`, "ok"));
      else if (status === "warn") cells.push(paint(caps, `${symbol(caps, (kind = "warn"))} warn`, "warn"));
      else cells.push(paint(caps, `${symbol(caps, (kind = "fail"))} fail`, "error"));
    }
    kinds.push(kind);
    return cells;
  });
  console.log(paint(caps, "Where data leaves the box", "heading"));
  const width = Math.max(40, caps.columns - 2);
  if (!hasBox) for (const line of wrap(NO_BOX_LINE, width)) console.log(paint(caps, `  ${line}`, "dim"));
  const lines = columns(grid, width, true);
  // `kinds` is per entry, `lines` per output line (wrapped cells continue with a
  // blank first column): index by head line, or wrapped rows flash wrong.
  let head = 0;
  const rows: SettleRow[] = lines.map((line) => ({ kind: line.startsWith(" ") ? undefined : kinds[head++], line: `  ${line}` }));
  if (settle !== null && results !== null && head === kinds.length) {
    await settleRows(caps, rows, settle);
  } else {
    for (const line of lines) console.log(`  ${line}`);
  }
  // Names the three vocabularies (modes possible / in force / check status).
  console.log("");
  console.log(
    paint(
      caps,
      asciify(caps, `  [modes this service supports] → ${hasBox ? "how it is fulfilled on this box" : "declared default"}`),
      "dim",
    ),
  );
  for (const line of wrap(
    `Next: foxden services <id> for one service's page ${dot(caps)} --check to probe them ${dot(caps)} --json for a script`,
    Math.max(40, caps.columns - 2),
  )) {
    console.log(paint(caps, `  ${line}`, "dim"));
  }
}

/** One service's drill-down page: modes, data egress, env keys, doctor checks, next command. */
function renderPage(entry: ServiceEntry, results: readonly CheckResult[] | null, caps: Capabilities, hasBox: boolean): void {
  const s = entry.service.sovereignty;
  console.log("");
  console.log(
    paint(caps, `${asciify(caps, entry.service.label)}  ${dot(caps)}  ${entry.product.name} (${entry.product.id})`, "heading"),
  );
  console.log(paint(caps, `id: ${entry.service.id}`, "dim"));
  if (!hasBox) for (const line of wrap(NO_BOX_LINE, Math.max(40, caps.columns))) console.log(paint(caps, line, "dim"));
  console.log("");

  console.log(paint(caps, "Sovereignty modes", "heading"));
  const modeRows: string[][] = [];
  // Each key with whether this box sets it.
  const keyList = (keys: readonly string[]): string =>
    keys
      .map((k) => `${k}${entry.envKeysConfigured[k] ? paint(caps, ` ${symbol(caps, "ok")}`, "ok") : paint(caps, ` (unset)`, "warn")}`)
      .join(", ");
  if (s.codefoxOperated) {
    modeRows.push([
      paint(caps, "codefox-operated", "accent"),
      s.codefoxOperated.envKeys ? `${s.codefoxOperated.when} (env: ${keyList(s.codefoxOperated.envKeys)})` : s.codefoxOperated.when,
      entry.service.dataLeavesBox.codefoxOperated
        ? paint(caps, `leaves box: ${entry.service.dataLeavesBox.codefoxOperated}`, "dim")
        : "",
    ]);
  }
  if (s.operatorSupplied) {
    // Any one set is a complete way in, so the sets read as alternatives.
    const keys = [s.operatorSupplied.envKeys, ...(s.operatorSupplied.alternatives ?? [])].map(keyList).join(" or ");
    modeRows.push([
      paint(caps, "operator-supplied", "accent"),
      `env: ${keys}`,
      entry.service.dataLeavesBox.operatorSupplied
        ? paint(caps, `leaves box: ${entry.service.dataLeavesBox.operatorSupplied}`, "dim")
        : "",
    ]);
  }
  if (s.none) {
    modeRows.push([
      paint(caps, "none", "accent"),
      s.none.degrade,
      entry.service.dataLeavesBox.none ? paint(caps, `leaves box: ${entry.service.dataLeavesBox.none}`, "dim") : "",
    ]);
  }
  // Two sentences share the width; neither shaved to a word-breaking sliver.
  for (const line of columns(modeRows, Math.max(40, caps.columns - 2), true)) {
    console.log(`  ${line}`);
  }

  const mode = inferMode(entry);
  console.log("");
  if (!hasBox) {
    // No box to observe, so no "on this box".
    console.log(paint(caps, `declared default: ${mode}`, "dim"));
  } else if (entry.envPresent) {
    console.log(paint(caps, `Current on this box: ${mode}`, mode === "not configured" ? "warn" : "ok"));
    // An unset key with no next step left the operator to find `config`.
    if ((mode === "not configured" || mode === "none") && entry.service.id === "email") {
      // One command writes every product's own email keys and the backend switch (Corsac's EMAIL_FROM is not even
      // settable by `config set`): naming the keys one by one sent the operator down a road that refuses them.
      console.log(paint(caps, asciify(caps, "  → foxden email set   one address and a Resend key: every product, its switch included"), "dim"));
    } else if (mode === "not configured" || mode === "none") {
      for (const k of (s.operatorSupplied?.envKeys ?? []).filter((key) => !entry.envKeysConfigured[key])) {
        console.log(paint(caps, asciify(caps, `  → foxden config set ${k} --product ${entry.product.id}`), "dim"));
      }
    }
  } else {
    // `inferMode` falls back to the manifest default; printing that as "Current on
    // this box" claimed an observation about a machine without the product (audit 11 §18).
    console.log(
      paint(caps, `Not installed on this box; the declared default is: ${mode}`, "dim"),
    );
  }

  if (entry.service.doctorChecks.length > 0) {
    console.log("");
    console.log(paint(caps, "Doctor checks", "heading"));
    if (results === null) {
      for (const id of entry.service.doctorChecks) {
        console.log(`  ${paint(caps, dot(caps), "dim")} ${id}  ${paint(caps, "(run --check to probe)", "dim")}`);
      }
    } else {
      const rows = statusFor(entry.service, results);
      for (const r of rows) {
        const glyph =
          r.status === "pass"
            ? paint(caps, symbol(caps, "ok"), "ok")
            : r.status === "warn"
              ? paint(caps, symbol(caps, "warn"), "warn")
              : paint(caps, symbol(caps, "fail"), "error");
        console.log(`  ${glyph} ${r.id}: ${asciify(caps, r.observed)}`);
        if (r.status !== "pass" && r.fix) console.log(paint(caps, asciify(caps, `    → ${r.fix}`), "dim"));
      }
    }
  }
}

/** Arrow-key picker over `entries`; returns the entry or a symbol on cancel. */
async function pickService(entries: readonly ServiceEntry[], ask: Ask, caps: Capabilities): Promise<ServiceEntry | symbol> {
  const options = entries.map((e, i) => ({
    value: String(i),
    label: asciify(caps, `${e.service.label}  ${paint(caps, `→ ${e.product.name}`, "dim")}`),
    hint: modesLine(e.service),
  }));
  const chosen = await ask.select({ message: "which service?", options });
  if (cancelled(chosen)) return chosen as symbol;
  return entries[Number(chosen)]!;
}

/** Shared line from `resolve-product.ts`, own `→`: this command describes
 * products rather than operating one, so its next step is its own listing. */
function unknownProductRefusal(word: string): string {
  return (
    explainUnknownProduct(word, "foxden services") +
    `\n  → foxden services   every product this build describes: ${productWordsHint()}`
  );
}

/** Services filtered by product and --service/positional; no match → nearest id. */
function filterEntries(entries: readonly ServiceEntry[], parsed: ParsedArgs, productId: string | null): { ok: true; rows: ServiceEntry[] } | { ok: false; error: string } {
  let rows = entries.slice();
  if (productId !== null) rows = rows.filter((r) => r.product.id === productId);
  const target = parsed.serviceFlag ?? parsed.positional;
  if (target) {
    const matches = rows.filter((r) => r.service.id === target);
    if (matches.length === 0) {
      const ids = Array.from(new Set(rows.map((r) => r.service.id)));
      const near = didYouMean(target, ids);
      // 15-C5: every failure names the next command (this ended at "Known: …").
      return {
        ok: false,
        error:
          `foxden services: no service "${target}"${near ? ` (did you mean \`${near}\`?)` : ""}.` +
          `\n  → foxden services   the services in this selection: ${ids.join(", ")}`,
      };
    }
    rows = matches;
  }
  return { ok: true, rows };
}

/** Per-manifest facts + checks under --check, via doctor's own gatherFacts pipeline. */
async function checkAll(
  entries: readonly ServiceEntry[],
  runner: CommandRunner,
  fs: FsPort,
  fetchImpl: typeof fetch,
): Promise<CheckResult[]> {
  const byProduct = new Map<string, Manifest>();
  for (const e of entries) byProduct.set(e.product.id, e.product);
  const all: CheckResult[] = [];
  for (const manifest of byProduct.values()) {
    const facts = await gatherFacts({
      runner,
      fs,
      manifest,
      installDir: manifest.installDir,
      fetchImpl,
      // Listing, not preflight: short DNS timeout, a check returns null on fast fail.
      timeoutMs: 200,
    });
    const results = runChecks(facts, manifest, { noIpLookup: true });
    all.push(...results);
  }
  return all;
}

export async function run(args: string[], deps: ServicesDeps): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  // A failed read of the box is its own error, not "not installed".
  return withRunnerGuard("foxden services", args, caps, () => runServices(args, deps, caps));
}

async function runServices(args: string[], deps: ServicesDeps, caps: Capabilities): Promise<number> {
  const env = deps.env;
  if (wantsHelp(args)) {
    return emitHelp(args, "services", asciify(caps, USAGE), caps);
  }
  // One product word at a time (audit 02 §MEDIUM-3).
  const badFlag = flagFailure("foxden services", args, caps, {
    boolean: ["--json", "--check", "--all"],
    valued: ["--product", "--service", "--install-dir"],
    positionals: 1,
  });
  if (badFlag !== null) return badFlag;

  const parsed = parseArgs(args);
  const platform = deps.platform ?? caps.platform;
  const interactive = deps.interactive ?? caps.interactive;
  const json = parsed.json;
  // `--product`, else FOXDEN_PRODUCT, as every other operate command reads it.
  const word = parsed.productFlag ?? (env.FOXDEN_PRODUCT || undefined);
  const selectedId = word ? operableProductId(word) : null;
  if (word && selectedId === null) return failJson(json, unknownProductRefusal(word), { caps });
  // One directory is one product's: applied to all six, Fennec's .env was
  // reported as every product's configuration.
  if (parsed.installDir !== undefined && selectedId === null) {
    return failJson(json, "foxden services: --install-dir names one product's directory.\n  → foxden services --product <id> --install-dir <dir>", { caps });
  }
  // One predicate (term/motion.ts); settle frames share stdout with the grid.
  const settle: RowSettle | null = motion(caps, args, env)
    ? {
        write: deps.write ?? defaultStreams().out,
        sleep: deps.sleep ?? defaultSleep,
      }
    : null;

  // Laptop with no --host is legal; only --check needs a box (refuseOnLaptop).
  const injectedTarget: Target | null = deps.runner
    ? { ...localTarget([], env), runner: deps.runner, fs: deps.fs ?? localTarget([], env).fs, fetchImpl: deps.fetchImpl ?? fetch }
    : null;
  // Refusal helper: `--identity` with no `--host` threw as exit 1 "something went wrong".
  const target: Target | null = injectedTarget ?? targetOrRefuse(args, caps, env);
  if (!target) return 2;
  // A box to read: named host, injected runner, or the launcher's predicate:
  // being Linux is not being the box.
  const hasBox =
    target.host !== null || deps.runner !== undefined || localIsServer(platform, env);
  if (parsed.check) {
    const refused = refuseOnLaptop({
      command: "foxden services --check",
      verb: "probes",
      target,
      injectedRunner: deps.runner !== undefined,
      json,
      platform,
      caps,
      env,
    });
    if (refused !== null) return refused;
  }

  const compiled = deps.loadManifests ? deps.loadManifests() : await loadAllManifests();
  const fs = deps.fs ?? target.fs;

  // Each manifest re-rooted at the dir that product really lives in: the flag
  // (for the one product it names), else `locateInstall`'s answer: the
  // recorded dir, the compiled one, or a legacy one a hand-deployed Arctic
  // sits in: else the compiled default.
  const record = await readInstallRecord(fs);
  const located = await Promise.all(compiled.map((m) => locateInstall(m.id, fs, record)));
  const manifests = compiled.map((m, i) =>
    manifestAt(m, (m.id === selectedId ? parsed.installDir : undefined) ?? located[i] ?? m.installDir),
  );

  // Install dir's .env if present, blanks otherwise: reads as "not configured".
  const envByProduct = new Map<string, EnvFile>();
  for (const manifest of manifests) {
    envByProduct.set(manifest.id, await readEnvFile(fs, manifest.installDir));
  }

  const allEntries = manifests.flatMap((m) =>
    selectEntries([m], envByProduct.get(m.id) ?? { present: false, values: new Map() }),
  );
  const filtered = filterEntries(allEntries, parsed, selectedId);
  if (!filtered.ok) {
    // Refusals go to stderr AND the document (`→` as `hints`); this printed to one.
    return failJson(json, filtered.error, { caps });
  }

  const results = parsed.check ? await checkAll(filtered.rows, target.runner, fs, target.fetchImpl) : null;

  // The suite's capability model over each installed product's `.env` (an absent `.env` is not installed: no row).
  const capabilityViews: ProductCapabilities[] = manifests
    .filter((m) => (selectedId === null || m.id === selectedId) && envByProduct.get(m.id)?.present === true)
    .flatMap((m) => capabilitiesOf(m, envByProduct.get(m.id)!.values) ?? []);

  if (json) {
    emitJson({
      // config-state's shape: `items` are its `ConfigItem`s (id, status, via?, detail?) with `label`, `state`, `off` and
      // `fix` beside them, the words `describeConfigItem` gives Admin's Setup page.
      capabilities: capabilityViews,
      services: filtered.rows.map((e) => ({
        product: { id: e.product.id, name: e.product.name },
        id: e.service.id,
        label: e.service.label,
        modes: {
          // Keyed like operatorSupplied: a paired box's issuer is the answer to
          // "why is this Codefox-operated", and the document did not carry it.
          codefoxOperated: e.service.sovereignty.codefoxOperated
            ? {
                ...e.service.sovereignty.codefoxOperated,
                ...(e.service.sovereignty.codefoxOperated.envKeys
                  ? {
                      envKeysConfigured: Object.fromEntries(
                        e.service.sovereignty.codefoxOperated.envKeys.map((k) => [k, e.envKeysConfigured[k] === true]),
                      ),
                    }
                  : {}),
              }
            : null,
          operatorSupplied: e.service.sovereignty.operatorSupplied
            ? {
                envKeys: e.service.sovereignty.operatorSupplied.envKeys,
                ...(e.service.sovereignty.operatorSupplied.alternatives
                  ? { alternatives: e.service.sovereignty.operatorSupplied.alternatives }
                  : {}),
                envKeysConfigured: e.envKeysConfigured,
              }
            : null,
          none: e.service.sovereignty.none ?? null,
        },
        dataLeavesBox: e.service.dataLeavesBox,
        doctorChecks: e.service.doctorChecks,
        current: inferMode(e),
        checks: results === null ? null : statusFor(e.service, results),
      })),
    });
    return 0;
  }

  // Positional or --service → the page; multiple matches become the pick list.
  if ((parsed.positional || parsed.serviceFlag) && filtered.rows.length === 1) {
    renderPage(filtered.rows[0]!, results, caps, hasBox);
    return 0;
  }

  if (hasBox) {
    console.log(paint(caps, "Capabilities", "heading"));
    if (capabilityViews.length === 0) console.log(paint(caps, "  nothing is installed on this box yet", "dim"));
    else for (const line of capabilityLines(capabilityViews, caps, args.includes("--all"))) console.log(line);
    console.log("");
  }
  await renderList(filtered.rows, results, caps, settle, hasBox);

  // Arrow into a row and the same page renders in place; off a terminal, done.
  if (interactive && !json && filtered.rows.length > 1) {
    const ask = deps.ask ?? clackAsk;
    const picked = await pickService(filtered.rows, ask, caps);
    if (cancelled(picked)) return 130;
    renderPage(picked as ServiceEntry, results, caps, hasBox);
  }

  return 0;
}

/** One install dir's `.env`; `present` is separate: absent and empty are one map,
 * not one fact (see `ServiceEntry.envPresent`). */
interface EnvFile {
  present: boolean;
  values: ReadonlyMap<string, string>;
}

/** .env values for one install dir. A read failure propagates: swallowed, an
 * ssh error printed as "Not installed on this box". */
async function readEnvFile(fs: FsPort, installDir: string): Promise<EnvFile> {
  const path = `${installDir}/.env`;
  if (!(await fs.exists(path))) return { present: false, values: new Map() };
  return { present: true, values: readEnvValues(await fs.readFile(path)) };
}
