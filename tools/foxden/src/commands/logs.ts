/**
 * `foxden logs [service…]`: reads, follows and searches a product's docker
 * compose logs. Several services, or every one when none is named (a terminal
 * asks instead, with every service the recommended answer). `--grep`,
 * `--exclude`, `--level`/`--errors` and `-C` search the lines (`src/logs/search.ts`),
 * the same way whether the window is read once or followed, and `--json` hands
 * a script or an agent the lines as data, each with its service and level.
 * The service name is never trusted: validated against `docker compose ps
 * --services` before it reaches argv, and all argv is arrays, never a shell string.
 * `--follow` is the one path outside the CommandRunner port: the runner buffers
 * until exit, which defeats following: so it spawns via `runInherit()` with stdio
 * inherited; still an argv array, still no shell.
 */
import { plainName } from "../catalog.ts";
import { productOrRefuse } from "../product.ts";
import { boxUpdaterComposeArgv } from "../stack/box-updater.ts";
import { handDeployedNote, presentComposeFiles, productCompose } from "../stack/compose.ts";
import { isProgramLine, mergedArgv, SUITE_PROGRAMS, suiteLogsArgv, suiteProduct, type SuiteProduct } from "../stack/suite-container.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { Target } from "../target.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";
import type { FsPort } from "../ports/fs.ts";
import { askIf, notInstalledRefusal, resolveProduct, rootedAt } from "./resolve-product.ts";
import { failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import { paint, whereLine } from "../term/render.ts";
import { cancelled, clackAsk } from "../term/ask.ts";
import { emitJson } from "../term/json.ts";
import { badTerm, isFiltering, LEVEL_WORDS, lineFilter, matcher, type Emitted, type Level, type LineFilter, type Matcher, type SearchSpec } from "../logs/search.ts";
import { escapeFilter, stripEscapes } from "../term/untrusted.ts";
import type { OperateDeps } from "./deps.ts";

const DEFAULT_TAIL = "200";
/** A search reads further back than a glance: 200 lines is a screen, not a haystack. Per container, as docker counts. */
const SEARCH_TAIL = "5000";
/** grep's -C, bounded so one flag cannot ask for a whole window around every line. */
const MAX_CONTEXT = 50;

/** Services are positional and may be several; every one is validated against `ps --services`. */
const LOGS_FLAGS = {
  boolean: ["--follow", "-f", "--raw", "--errors", "--timestamps"],
  valued: ["--since", "--until", "--tail", "--install-dir", "--grep", "--exclude", "--level", "--context", "-C"],
} as const;
const USAGE = [
  "foxden logs: usage: foxden logs [app] [part…] [--errors | --follow] [--grep <text>] [--since <time>]",
  "",
  "What an app has been saying. On its own it asks which app, and what to look for.",
  "",
  "  foxden logs                           pick an app, then its errors, what it says now, or a search",
  "  foxden logs customers --errors        only what went wrong",
  "  foxden logs customers --follow        as it happens (Ctrl-C stops)",
  "  foxden logs customers --grep timeout -C 3",
  '                                        every line with "timeout", and three lines either side',
  "  foxden logs customers app caddy --since 1h",
  "                                        two parts of it, the last hour",
  "",
  "Options",
  `  --level ${LEVEL_WORDS.join("|")}         that serious, or worse`,
  "  --grep, --exclude <text>              text, or /a pattern/; either may be repeated",
  "  --since, --until <time>, --tail <n>   from when, until when, and how many lines",
  "  --timestamps                          when each line was written",
  "  --json                                each line as data (not with --follow)",
  "  --raw                                 keep the control characters an app printed",
].join("\n");

export interface LogsDeps extends OperateDeps {
  /** Only product auto-detection reads the filesystem. */
  fs?: FsPort;
}

/** Spawns with stdio inherited so a stream reaches the terminal live: deliberately
 * outside the CommandRunner port (see header). The child sees the run's environment
 * plus compose variables, never the process's own. With `onLine` the stream is
 * split into lines and each is handed over (a followed search); without, the
 * filtered bytes go straight to stdout. */
async function runInherit(argv: string[], env: Env, raw: boolean, onLine?: (line: string) => void): Promise<number> {
  let proc;
  try {
    proc = Bun.spawn(argv, {
      env,
      stdin: "inherit",
      // Inheriting stdout wholesale is audit 17 §F5's worst case (a live tail of a
      // misbehaving box), so it is piped and filtered; the child still shares this
      // process group, so Ctrl-C works. `--raw` restores the inherit.
      stdout: raw && !onLine ? "inherit" : "pipe",
      stderr: "inherit",
    });
  } catch (cause) {
    throw new RunnerError(`failed to spawn: ${argv.join(" ")}`, argv, "spawn", cause);
  }
  if (proc.stdout && (!raw || onLine)) {
    const decoder = new TextDecoder();
    const filter = raw ? (t: string) => t : escapeFilter();
    let partial = "";
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      const text = filter(decoder.decode(chunk, { stream: true }));
      if (!onLine) {
        if (text) defaultStreams().out(text);
        continue;
      }
      const lines = (partial + text).split("\n");
      partial = lines.pop()!;
      for (const line of lines) onLine(line);
    }
    if (onLine && partial !== "") onLine(partial);
  }
  return proc.exited;
}

interface ParsedArgs {
  services: string[];
  follow: boolean;
  raw: boolean;
  since?: string;
  until?: string;
  /** As typed; undefined = the default for what is being asked (a glance or a search). */
  tail?: string;
  timestamps: boolean;
  installDir?: string;
  grep: string[];
  exclude: string[];
  level?: string;
  errors: boolean;
  context?: string;
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { services: [], follow: false, raw: false, timestamps: false, grep: [], exclude: [], errors: false };
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (rest) {
      if (arg !== undefined) parsed.services.push(arg);
    } else if (arg === "--follow" || arg === "-f") {
      parsed.follow = true;
    } else if (arg === "--raw") {
      parsed.raw = true;
    } else if (arg === "--errors") {
      parsed.errors = true;
    } else if (arg === "--timestamps") {
      parsed.timestamps = true;
    } else if (arg === "--since") {
      parsed.since = args[++i];
    } else if (arg === "--until") {
      parsed.until = args[++i];
    } else if (arg === "--tail") {
      parsed.tail = args[++i];
    } else if (arg === "--grep") {
      parsed.grep.push(args[++i] ?? "");
    } else if (arg === "--exclude") {
      parsed.exclude.push(args[++i] ?? "");
    } else if (arg === "--level") {
      parsed.level = args[++i];
    } else if (arg === "--context" || arg === "-C") {
      parsed.context = args[++i];
    } else if (arg === "--install-dir") {
      parsed.installDir = args[++i];
    } else if (arg === "--product") {
      i++; // consumed by resolveProduct: its value must not be taken as the service
    } else if (arg === "--") {
      rest = true;
    } else if (arg !== undefined && !arg.startsWith("-")) {
      parsed.services.push(arg);
    }
  }
  return parsed;
}

/** `--level`/`--errors`, `--context`, the terms and the tail, judged before the box is asked anything. */
function judgeSearch(parsed: ParsedArgs): { spec: SearchSpec; context: number } | { error: string } {
  let level: Level | undefined;
  if (parsed.level !== undefined) {
    if (!(LEVEL_WORDS as readonly string[]).includes(parsed.level)) {
      return { error: `foxden logs: --level takes ${LEVEL_WORDS.join(", ")}, not "${truncateArg(parsed.level)}".\n  → foxden logs --level warn   warnings and everything louder` };
    }
    level = parsed.level as Level;
  }
  if (parsed.errors) {
    if (level !== undefined && level !== "error") {
      return { error: `foxden logs: --errors is --level error, and --level ${level} says otherwise.\n  → keep one of the two` };
    }
    level = "error";
  }
  let context = 0;
  if (parsed.context !== undefined) {
    const n = Number(parsed.context);
    if (!Number.isInteger(n) || n < 0 || n > MAX_CONTEXT) {
      return { error: `foxden logs: -C takes 0 to ${MAX_CONTEXT} lines of context, not "${truncateArg(parsed.context)}".\n  → foxden logs --grep timeout -C 3   three lines either side of each match` };
    }
    context = n;
  }
  const spec: SearchSpec = { grep: parsed.grep, exclude: parsed.exclude, ...(level !== undefined ? { level } : {}) };
  const bad = badTerm(spec);
  if (bad !== null) {
    return { error: `foxden logs: "${truncateArg(bad.term)}" is not a search foxden can run: ${bad.why}.\n  → plain text matches anywhere in a line, any case; /regex/ is a regular expression` };
  }
  if (context > 0 && spec.grep.length === 0 && level === undefined) {
    return { error: "foxden logs: -C is context around a match, and nothing is being searched for.\n  → foxden logs --grep <text> -C 3   or --errors -C 3" };
  }
  return { spec, context };
}

/** A shell-safe word for a `→` line: plain words as they are, anything else single-quoted. */
function shellWord(word: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

/** This run's own command, plus `extra`: the search to widen or follow. */
function again(app: string, parsed: ParsedArgs, extra: string[]): string {
  const words = ["foxden", "logs", app, ...parsed.services];
  for (const g of parsed.grep) words.push("--grep", g);
  for (const x of parsed.exclude) words.push("--exclude", x);
  if (parsed.errors) words.push("--errors");
  else if (parsed.level !== undefined) words.push("--level", parsed.level);
  if (parsed.since !== undefined && !extra.includes("--since")) words.push("--since", parsed.since);
  return [...words, ...extra].map(shellWord).join(" ");
}

/** One emitted line for a person: matches lit, context dim, a gap as grep draws it. */
function drawLine(caps: Capabilities, e: Emitted, spec: SearchSpec, lit: Matcher): string {
  if (e.kind === "gap") return paint(caps, "--", "dim");
  if (e.kind === "context") return paint(caps, e.line.raw, "dim");
  if (caps.color === "none") return e.line.raw;
  if (spec.grep.length > 0) {
    const spans = lit.spans(e.line.raw);
    let out = "";
    let at = 0;
    for (const [from, to] of spans) {
      out += e.line.raw.slice(at, from) + paint(caps, e.line.raw.slice(from, to), "accent");
      at = to;
    }
    return out + e.line.raw.slice(at);
  }
  // A level search with no words: the loudness is what was asked about, so it is the colour.
  if (e.line.level === "error" || e.line.level === "fatal") return paint(caps, e.line.raw, "error");
  if (e.line.level === "warn") return paint(caps, e.line.raw, "warn");
  return e.line.raw;
}

/** `12 matching lines of 1,834 read · app 9 · caddy 3`. */
function summaryLine(caps: Capabilities, filter: LineFilter): string {
  const n = (x: number) => x.toLocaleString("en-GB");
  const sep = caps.unicode ? " · " : " | ";
  const per = [...filter.byService.entries()]
    .filter(([service]) => service !== "")
    .sort((a, b) => b[1] - a[1])
    .map(([service, count]) => `${service} ${n(count)}`);
  const head = `${n(filter.matched)} matching ${filter.matched === 1 ? "line" : "lines"} of ${n(filter.scanned)} read`;
  return [head, ...(per.length > 1 ? per : [])].join(sep);
}

export async function run(args: string[], deps: LogsDeps = {}): Promise<number> {
  const resolvedCaps = deps.caps ?? processCapabilities(args);
  // Help first, before any refusal: `logs --help` on a Mac exited 2 with empty
  // stdout, the one call that must never fail.
  if (wantsHelp(args)) {
    return emitHelp(args, "logs", USAGE, resolvedCaps);
  }
  const badFlag = flagFailure("foxden logs", args, resolvedCaps, LOGS_FLAGS);
  if (badFlag !== null) return badFlag;
  // A window read once is a document; a followed tail never ends, so it cannot be one (audit 03 §9).
  if (args.includes("--json") && (args.includes("--follow") || args.includes("-f"))) {
    const message =
      "foxden logs: --json with --follow is not a thing this command can do: a followed tail is a stream, not a document.\n" +
      "  → drop --follow: `foxden logs app --json --since 10m` is the window as one document.";
    return failJson(true, message, { caps: resolvedCaps });
  }
  return withRunnerGuard("foxden logs", args, resolvedCaps, () => runLogs(args, deps, resolvedCaps));
}

/** What a person picks when they named no service and asked for nothing in particular. */
type Want = "follow" | "errors" | "search" | "recent";

async function runLogs(args: string[], deps: LogsDeps, resolvedCaps: Capabilities): Promise<number> {
  const runEnv = deps.env ?? {};
  const caps = deps.platform === undefined ? resolvedCaps : { ...resolvedCaps, platform: deps.platform };
  const json = args.includes("--json");
  const product = productOrRefuse(args, caps, runEnv);
  if (!product) return 2;
  const parsed = parseArgs(product.rest);
  // Argv is wrong regardless of the box, so this precedes the laptop refusal.
  // `all` is docker's own spelling for "everything".
  if (parsed.tail !== undefined && parsed.tail !== "all" && !(Number.isInteger(Number(parsed.tail)) && Number(parsed.tail) >= 0)) {
    return failJson(
      json,
      `foxden logs: --tail takes a line count, not "${truncateArg(parsed.tail)}".\n` +
        "  → foxden logs app --tail 200   the last 200 lines (or `--tail all`)", { caps: resolvedCaps },
    );
  }
  const judged = judgeSearch(parsed);
  if ("error" in judged) return failJson(json, judged.error, { caps: resolvedCaps });
  let spec = judged.spec;
  const context = judged.context;
  const refused = refuseOnLaptop({
    command: "foxden logs",
    target: product.target,
    injectedRunner: deps.runner !== undefined,
    json,
    caps,
    env: runEnv,
  });
  if (refused !== null) return refused;
  const runner = deps.runner ?? product.target.runner;
  // Frame is stderr-only prose, so stdout stays the child's bytes verbatim.
  const framed = !caps.quiet && !json;
  const sep = caps.unicode ? " · " : " | ";
  const interactive = (deps.interactive ?? caps.interactive) && !json;
  const ask = deps.ask ?? clackAsk;

  // The box's filesystem, not this machine's: the probe read the laptop's /opt.
  const resolved = await resolveProduct(args, deps.fs ?? product.target.fs, runEnv, askIf(interactive, deps.ask), deps.runner ?? product.target.runner);
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(json, resolved.error, { caps: resolvedCaps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;
  // Not installed is foxden's refusal, not docker's: same `→` and exit 3 as
  // `status` and `restart`.
  if (!(await (deps.fs ?? product.target.fs).exists(`${installDir}/.env`))) {
    // Not installed on its own, but perhaps one of the suite container's programs: its lines are in the container's.
    if (parsed.installDir === undefined && (resolved.defaulted || SUITE_PROGRAMS[manifest.id] !== undefined)) {
      const suite = await suiteProduct(runner, resolved.defaulted ? null : manifest.id);
      if (suite !== null && suite.programs.length > 0) {
        return suiteLogs({ parsed, spec, context, json, framed, caps, manifest: resolved.defaulted ? null : manifest, suite, target: product.target, runner, runEnv });
      }
    }
    return failJson(json, notInstalledRefusal("logs", manifest, installDir, resolved.defaulted && parsed.installDir === undefined), { code: 3, caps: resolvedCaps });
  }
  // Files present on the box, else the manifest's list, so docker's own "no such
  // file" stays the error.
  const files = await presentComposeFiles(deps.fs ?? product.target.fs, installDir, manifest);
  const handDeployed = handDeployedNote(manifest, files);
  if (handDeployed && framed) note(paint(caps, handDeployed, "dim"), undefined, resolvedCaps);
  // The updater is one container for the whole box, in a compose project of its own: `foxden logs updater` reads that.
  const forUpdater = parsed.services.length === 1 && parsed.services[0] === "updater";
  // Alone, the product's own project; inside the suite project, the suite's argv narrowed to this product's services.
  const pc = await productCompose(deps.fs ?? product.target.fs, installDir, manifest, files.present);
  const own = forUpdater ? null : pc.services;
  const env = pc.env;
  const baseArgv = forUpdater ? boxUpdaterComposeArgv() : pc.base;

  const psResult = await runner.run([...baseArgv, "ps", "--services"], { env });
  if (psResult.code !== 0) {
    // Not a raw stderr dump under a foxden prefix (audit 12 §H3, rewrite #14); box
    // output, so stripped like every other remote byte.
    const said = (parsed.raw ? psResult.stderr || psResult.stdout : stripEscapes(psResult.stderr || psResult.stdout)).trimEnd();
    return failJson(
      json,
      `foxden logs: docker could not list ${manifest.title}'s services.\n` +
        (said ? `  docker said:\n${said.split("\n").map((line) => `    ${line}`).join("\n")}\n` : "") +
        "  → foxden status --full   whether docker is running and the stack is installed",
      { caps: resolvedCaps, code: psResult.code || 1 },
    );
  }

  const validServices = psResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    // In the suite project `ps` lists every product's services: keep this product's, under the names a person types.
    .filter((svc) => own === null || own.includes(svc))
    .map((svc) => (own === null ? svc : pc.fromSuite(svc)));

  if (validServices.length === 0) {
    // `→`, not `Next:`, the house grammar (audit 12 §H2/§M4).
    return failJson(
      json,
      `foxden logs: nothing is running for ${manifest.title}, so there are no logs.\n` +
        "  → foxden status    what the stack should be running\n" +
        "  → foxden restart   bring it back up",
      { caps: resolvedCaps, code: 1 },
    );
  }

  // Named, every one is checked before docker is asked for logs: a typo is a refusal, not a silent empty window.
  const unknown = parsed.services.filter((s) => !validServices.includes(s));
  if (unknown.length > 0) {
    return failJson(
      json,
      `foxden logs: unknown service "${truncateArg(unknown[0]!)}". Valid services: ${validServices.join(", ")}\n` +
        "  → foxden logs   with no service, every one of them",
      { caps: resolvedCaps, extra: { services: validServices } },
    );
  }

  // A person who asked for nothing in particular: what to see. Every service of the app is read, each line saying which.
  if (parsed.services.length === 0 && interactive) {
    if (!parsed.follow && !isFiltering(spec)) {
      const want = await ask.select<Want>({
        message: `What do you want to see of ${plainName(manifest.id)}?`,
        options: [
          { value: "errors", label: "What went wrong lately", hint: "errors and warnings" },
          { value: "recent", label: "The latest lines" },
          { value: "follow", label: "What it says from now on", hint: "Ctrl-C stops" },
          { value: "search", label: "Search for something" },
        ],
      });
      if (cancelled(want)) return 130;
      if (want === "follow") parsed.follow = true;
      if (want === "errors") {
        parsed.level = "warn";
        spec = { ...spec, level: "warn" };
      }
      if (want === "search") {
        const term = await ask.text({
          message: "Search for? (plain text matches any case; /regex/ is a regular expression)",
          validate: (v) => {
            if (v.trim() === "") return "type something to look for";
            const bad = badTerm({ grep: [v.trim()], exclude: [] });
            return bad === null ? undefined : bad.why;
          },
        });
        if (cancelled(term)) return 130;
        parsed.grep.push(term.trim());
        spec = { ...spec, grep: [...spec.grep, term.trim()] };
      }
    }
  }

  const filtering = isFiltering(spec);
  const tail = parsed.tail ?? (filtering ? SEARCH_TAIL : DEFAULT_TAIL);
  const logsArgv = [...baseArgv, "logs", "--tail", tail];
  if (parsed.since) logsArgv.push("--since", parsed.since);
  if (parsed.until) logsArgv.push("--until", parsed.until);
  if (parsed.timestamps) logsArgv.push("--timestamps");
  if (parsed.follow) logsArgv.push("--follow");
  // Inside the suite, "every service" is this product's, never the whole project's.
  logsArgv.push(...(own === null ? parsed.services : parsed.services.length > 0 ? parsed.services.map(pc.toSuite) : own));

  // Never above an error (PRD 9.8 rule 3): only after the names validate.
  if (framed) {
    const who = parsed.services.length > 0 ? `${manifest.title}: ${parsed.services.join(", ")}` : manifest.title;
    const each = parsed.services.length === 1 ? "" : " of each part";
    const segments = [tail === "all" ? "every line there is" : `the last ${tail} lines${each}`];
    if (parsed.since) segments.push(`since ${parsed.since}`);
    if (parsed.until) segments.push(`until ${parsed.until}`);
    if (spec.grep.length > 0) segments.push(`matching ${spec.grep.map((g) => `"${g}"`).join(" or ")}`);
    if (spec.exclude.length > 0) segments.push(`without ${spec.exclude.map((g) => `"${g}"`).join(" or ")}`);
    if (spec.level !== undefined) segments.push(spec.level === "error" ? "errors only" : `${spec.level} and worse`);
    if (parsed.follow) segments.push(`following (Ctrl-C to stop)`);
    note(paint(caps, who, "heading") + paint(caps, sep + segments.join(sep), "dim"), undefined, resolvedCaps);
  }

  const streams = defaultStreams();
  const filter = lineFilter(spec, context);
  const lit = matcher(spec);
  const print = (emitted: Emitted[]) => {
    for (const e of emitted) streams.out(`${drawLine(caps, e, spec, lit)}\n`);
  };

  if (parsed.follow) {
    const argv = await product.target.inheritArgv(logsArgv, env);
    const childEnv = product.target.host ? runEnv : { ...runEnv, ...env };
    return filtering
      ? runInherit(argv, childEnv, parsed.raw, (line) => print(filter.push(line)))
      : runInherit(argv, childEnv, parsed.raw);
  }

  const result = await runner.run(logsArgv, { env });
  // The one bulk path for attacker-writable output (term/untrusted.ts), so it is
  // filtered; `--raw` gives back the bytes.
  const clean = parsed.raw ? (t: string) => t : stripEscapes;

  if (json) {
    if (result.code !== 0) {
      const said = clean(result.stderr || result.stdout).trimEnd();
      return failJson(true, `foxden logs: docker could not read the logs.${said ? `\n  docker said: ${said.split("\n")[0]}` : ""}\n  → foxden status   whether the stack is running`, {
        caps: resolvedCaps,
        code: result.code || 1,
      });
    }
    const lines: Array<{ service: string | null; level: Level; text: string; context?: true }> = [];
    for (const raw of splitLines(clean(result.stdout))) {
      for (const e of filter.push(raw)) {
        if (e.kind === "gap") continue;
        lines.push({ service: e.line.service, level: e.line.level, text: e.line.text, ...(e.kind === "context" ? { context: true as const } : {}) });
      }
    }
    emitJson({
      product: manifest.id,
      services: parsed.services.length > 0 ? parsed.services : validServices,
      window: { tail, ...(parsed.since ? { since: parsed.since } : {}), ...(parsed.until ? { until: parsed.until } : {}) },
      search: { grep: spec.grep, exclude: spec.exclude, level: spec.level ?? null, context },
      scanned: filter.scanned,
      matched: filter.matched,
      byService: Object.fromEntries([...filter.byService.entries()].filter(([k]) => k !== "")),
      lines,
    });
    return 0;
  }

  if (!filtering) {
    if (result.stdout) streams.out(clean(result.stdout));
    if (result.stderr) streams.err(clean(result.stderr));
    if (framed) {
      note(
        paint(
          caps,
          result.stdout === ""
            ? "no log lines in that window.\n  → foxden status   whether the service is running at all"
            : `→ ${again(manifest.word, parsed, ["--follow"])}   watch it live\n→ ${again(manifest.word, parsed, ["--grep", "<text>"])}   search it`,
          "dim",
        ), undefined, resolvedCaps,
      );
    }
    return result.code;
  }

  for (const raw of splitLines(clean(result.stdout))) print(filter.push(raw));
  if (result.stderr) streams.err(clean(result.stderr));
  if (framed) {
    if (filter.matched > 0) {
      note(paint(caps, `${summaryLine(caps, filter)}\n→ ${again(manifest.word, parsed, ["--follow"])}   keep watching for more`, "dim"), undefined, resolvedCaps);
    } else {
      const wider = tail !== "all" ? `→ ${again(manifest.word, parsed, ["--tail", "all"])}   look through every line there is` : `→ ${again(manifest.word, parsed, ["--since", "24h"])}   look further back`;
      note(
        paint(caps, `nothing matched in ${filter.scanned.toLocaleString("en-GB")} lines.\n${wider}`, "dim"),
        undefined,
        resolvedCaps,
      );
    }
  }
  return result.code;
}

/** One product's logs (or every program's, when none was named) from the suite container. Services are its
 * programs (`cape`, `cape-engine`); the search, `--json` and `--follow` behave as they do for a compose project. */
async function suiteLogs(input: {
  parsed: ParsedArgs;
  spec: SearchSpec;
  context: number;
  json: boolean;
  framed: boolean;
  caps: Capabilities;
  manifest: Manifest | null;
  suite: SuiteProduct;
  target: Target;
  runner: CommandRunner;
  runEnv: Env;
}): Promise<number> {
  const { parsed, spec, context, json, framed, caps, manifest, suite, target, runner, runEnv } = input;
  const valid = suite.programs.map((p) => p.name);
  const unknown = parsed.services.filter((s) => !valid.includes(s));
  if (unknown.length > 0) {
    return failJson(
      json,
      `foxden logs: the suite container runs no program "${truncateArg(unknown[0]!)}" for ${manifest?.title ?? "this server"}. Valid: ${valid.join(", ")}\n` +
        "  → foxden logs   with no name, every one of them",
      { caps, extra: { services: valid } },
    );
  }
  const wanted = parsed.services.length > 0 ? parsed.services : valid;
  const filtering = isFiltering(spec);
  // The container's window holds every product's lines; read further back so one product still has its share.
  const tail = parsed.tail ?? (filtering ? SEARCH_TAIL : "2000");
  const argv = suiteLogsArgv(suite.container, {
    tail,
    ...(parsed.since ? { since: parsed.since } : {}),
    ...(parsed.until ? { until: parsed.until } : {}),
    timestamps: parsed.timestamps,
    follow: parsed.follow,
  });
  // `--timestamps` puts docker's time before the program's name.
  const own = (line: string): boolean => isProgramLine(parsed.timestamps ? line.replace(/^\S+\s/, "") : line, wanted);
  const streams = defaultStreams();
  const filter = lineFilter(spec, context);
  const lit = matcher(spec);
  const print = (line: string) => {
    if (!own(line)) return;
    if (!filtering) return streams.out(`${line}\n`);
    for (const e of filter.push(line)) streams.out(`${drawLine(caps, e, spec, lit)}\n`);
  };
  if (framed) {
    const sep = caps.unicode ? " · " : " | ";
    note(whereLine(caps, { product: manifest?.title ?? "the suite", box: target.host ?? "this server", container: suite.container }), undefined, caps);
    const segments = [wanted.join(", "), parsed.follow ? "following (Ctrl-C to stop)" : `from the container's last ${tail} lines`];
    if (spec.grep.length > 0) segments.push(`matching ${spec.grep.map((g) => `"${g}"`).join(" or ")}`);
    if (spec.level !== undefined) segments.push(spec.level === "error" ? "errors only" : `${spec.level} and worse`);
    note(paint(caps, segments.join(sep), "dim"), undefined, caps);
  }
  if (parsed.follow) {
    return runInherit(mergedArgv(await target.inheritArgv(argv)), runEnv, parsed.raw, print);
  }
  const result = await runner.run(mergedArgv(argv));
  const clean = parsed.raw ? (t: string) => t : stripEscapes;
  if (result.code !== 0) {
    const said = clean(result.stdout || result.stderr).trimEnd();
    return failJson(json, `foxden logs: docker could not read the suite container's logs.${said ? `\n  docker said: ${said.split("\n")[0]}` : ""}\n  → foxden status   whether the container is running`, {
      caps,
      code: result.code || 1,
    });
  }
  const lines = splitLines(clean(result.stdout)).filter(own);
  if (json) {
    const out: Array<{ service: string | null; level: Level; text: string; context?: true }> = [];
    for (const raw of lines) {
      for (const e of filter.push(raw)) {
        if (e.kind === "gap") continue;
        out.push({ service: e.line.service, level: e.line.level, text: e.line.text, ...(e.kind === "context" ? { context: true as const } : {}) });
      }
    }
    emitJson({
      ...(manifest ? { product: manifest.id } : {}),
      layout: "suite",
      container: suite.container,
      services: wanted,
      window: { tail, ...(parsed.since ? { since: parsed.since } : {}), ...(parsed.until ? { until: parsed.until } : {}) },
      search: { grep: spec.grep, exclude: spec.exclude, level: spec.level ?? null, context },
      scanned: filter.scanned,
      matched: filter.matched,
      lines: out,
    });
    return 0;
  }
  for (const line of lines) print(line);
  if (framed && lines.length === 0) note(paint(caps, `no lines from ${wanted.join(", ")} in that window.\n  → foxden status   whether it is running at all`, "dim"), undefined, caps);
  return 0;
}

/** stdout as lines, without the empty one after the last newline. */
function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
