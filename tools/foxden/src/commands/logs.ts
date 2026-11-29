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
import { productOrRefuse } from "../product.ts";
import { composeBaseArgv, readComposeEnv, handDeployedNote, presentComposeFiles } from "../stack/compose.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import type { FsPort } from "../ports/fs.ts";
import { askIf, notInstalledRefusal, resolveProduct, rootedAt } from "./resolve-product.ts";
import { failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure, truncateArg, wantsHelp } from "../term/usage.ts";
import { paint } from "../term/render.ts";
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
  "foxden logs: usage: foxden logs [service…] [--follow] [--grep <text>] [--exclude <text>] [--level <lvl>] [--errors]",
  "                   [-C <n>] [--since <dur>] [--until <dur>] [--tail <n>] [--timestamps] [--product <id>] [--json]",
  "  foxden logs                        on a terminal: pick the service, then follow, errors, or a search",
  "  foxden logs app --follow           tail app live (Ctrl-C to stop)",
  "  foxden logs app caddy --since 1h   two services, the last hour",
  "  foxden logs --errors               errors from every service (no service = all of them)",
  '  foxden logs --grep timeout -C 3    every line saying "timeout", three lines either side',
  '  foxden logs app --grep "/5\\d\\d /" --exclude healthz   a regex between slashes; drop the noise',
  "  --grep / --exclude                 case-insensitive text, or /regex/; repeat either for more terms",
  `  --level ${LEVEL_WORDS.join("|")}      that loud or louder (read from JSON, logfmt or the words)`,
  "  --json                             the lines as data, each with service and level (not with --follow)",
  "  --raw                              do not strip terminal escapes from the box's own output",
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
function again(parsed: ParsedArgs, extra: string[]): string {
  const words = ["foxden", "logs", ...parsed.services];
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
    verb: "reads",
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
  const resolved = await resolveProduct(args, deps.fs ?? product.target.fs, runEnv, askIf(interactive, deps.ask));
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(json, resolved.error, { caps: resolvedCaps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);
  const installDir = parsed.installDir ?? manifest.installDir;
  // Not installed is foxden's refusal, not docker's: same `→` and exit 3 as
  // `status` and `restart`.
  if (!(await (deps.fs ?? product.target.fs).exists(`${installDir}/.env`))) {
    return failJson(json, notInstalledRefusal("logs", manifest, installDir), { code: 3, caps: resolvedCaps });
  }
  const env = await readComposeEnv(deps.fs ?? product.target.fs, installDir);
  // Files present on the box, else the manifest's list, so docker's own "no such
  // file" stays the error.
  const files = await presentComposeFiles(deps.fs ?? product.target.fs, installDir, manifest);
  const handDeployed = handDeployedNote(manifest, files);
  if (handDeployed && framed) note(paint(caps, handDeployed, "dim"), undefined, resolvedCaps);
  const baseArgv = composeBaseArgv(installDir, files.present.length > 0 ? files.present : manifest.stack.composeFiles);

  const psResult = await runner.run([...baseArgv, "ps", "--services"], { env });
  if (psResult.code !== 0) {
    // Not a raw stderr dump under a foxden prefix (audit 12 §H3, rewrite #14); box
    // output, so stripped like every other remote byte.
    const said = (parsed.raw ? psResult.stderr || psResult.stdout : stripEscapes(psResult.stderr || psResult.stdout)).trimEnd();
    return failJson(
      json,
      `foxden logs: docker could not list ${manifest.name}'s services.\n` +
        (said ? `  docker said:\n${said.split("\n").map((line) => `    ${line}`).join("\n")}\n` : "") +
        "  → foxden doctor   whether docker is running and the stack is installed",
      { caps: resolvedCaps, code: psResult.code || 1 },
    );
  }

  const validServices = psResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (validServices.length === 0) {
    // `→`, not `Next:`, the house grammar (audit 12 §H2/§M4).
    return failJson(
      json,
      `foxden logs: nothing is running for ${manifest.name}, so there are no logs.\n` +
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

  // A person with nothing named and nothing asked: which service (every one is the usual answer), then what to see.
  if (parsed.services.length === 0 && interactive) {
    const ALL = "\u0000all";
    const picked = await ask.select({
      message: `Which ${manifest.name} service?`,
      options: [
        { value: ALL, label: "every service", hint: "each line says which one it came from", recommended: true },
        ...validServices.map((s) => ({ value: s, label: s })),
      ],
    });
    if (cancelled(picked)) return 130;
    if (picked !== ALL) parsed.services.push(picked);
    if (!parsed.follow && !isFiltering(spec)) {
      const want = await ask.select<Want>({
        message: "What would you like to see?",
        options: [
          { value: "follow", label: "follow it live", hint: "new lines as they come; Ctrl-C stops", recommended: true },
          { value: "errors", label: "warnings and errors", hint: `from the last ${SEARCH_TAIL} lines` },
          { value: "search", label: "search for something…", hint: "any text, any case, or /regex/" },
          { value: "recent", label: `the last ${DEFAULT_TAIL} lines`, hint: "everything, nothing filtered" },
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
  logsArgv.push(...parsed.services);

  // Never above an error (PRD 9.8 rule 3): only after the names validate.
  if (framed) {
    const who = parsed.services.length > 0 ? parsed.services.join(", ") : "every service";
    const each = parsed.services.length === 1 ? "" : " each";
    const segments = [installDir, tail === "all" ? "every line docker kept" : `last ${tail} lines${each}`];
    if (parsed.since) segments.push(`since ${parsed.since}`);
    if (parsed.until) segments.push(`until ${parsed.until}`);
    if (spec.grep.length > 0) segments.push(`matching ${spec.grep.map((g) => `"${g}"`).join(" or ")}`);
    if (spec.exclude.length > 0) segments.push(`without ${spec.exclude.map((g) => `"${g}"`).join(" or ")}`);
    if (spec.level !== undefined) segments.push(spec.level === "error" ? "errors only" : `${spec.level} and louder`);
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
            : `→ ${again(parsed, ["--follow"])}   watch it live\n→ ${again(parsed, ["--grep", "<text>"])}   search it`,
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
      note(paint(caps, `${summaryLine(caps, filter)}\n→ ${again(parsed, ["--follow"])}   keep watching for more`, "dim"), undefined, resolvedCaps);
    } else {
      const wider = tail !== "all" ? `→ ${again(parsed, ["--tail", "all"])}   search every line docker kept` : `→ ${again(parsed, ["--since", "24h"])}   a wider window`;
      note(
        paint(caps, `nothing matched in ${filter.scanned.toLocaleString("en-GB")} lines.\n${wider}`, "dim"),
        undefined,
        resolvedCaps,
      );
    }
  }
  return result.code;
}

/** stdout as lines, without the empty one after the last newline. */
function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
