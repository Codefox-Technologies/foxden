import { randomUUID } from "node:crypto";
import { unknownToolMessage } from "@codefox/shared/mcp/contract.ts";
import { ADMIN_GONE } from "@/mcp/gone";
import { fileBytesRefusal } from "../body";
import { callTimeoutFor, callTool, directiveRefusal, fileVerbOf, LARGE_BODY_CALL_TIMEOUT_MS, LONG_CALL_TOOLS, ownTool, recorder } from "../call";
import { findTools, listToolsets, searchEverywhere } from "../discover";
import { mapStrings } from "../file-handles";
import { documentText } from "../files";
import { SHELL_TOOL_NAME } from "../gateway-tools";
import { printed, runSql, schemaTool } from "../query";
import { collect, listFailureExplanation, skipExplanation } from "../listing";
import { mountName, productName, SUITE_PRODUCTS, type SuiteProduct } from "../names";
import { toolError } from "../results";
import { cancelScheduledTool, listScheduledTool, scheduleScript } from "../schedule-tools";
import { unschedulable } from "../schedule";
import { statusTool } from "../status";
import { cachedIndex, effect, search, summary, type IndexableTool } from "../toolindex";
import { filterAllows, readOnlyFilter } from "../toolsets";
import type { GatewayDeps, UpstreamTool } from "../types";
import { rpc } from "../upstream";
import { parseArgs, RETRY_KEY } from "./args";
import { Mounts } from "./mounts";
import { listWaitingTool, WAITING_TOOL_NAME } from "../outside";
import { fail, out, scriptAnswer, toolHelp, toOutput, toWords, type Output } from "./output";
import { runScript } from "./process";
import { shellSlot } from "./slots";

/**
 * What the script's process asks for is answered here, as the person: an app's command is a `callTool`, a file
 * is `mounts.ts`, and `foxden` is the gateway's own tools. Each is routed, narrowed, checked, minted for and
 * recorded as if called alone, so a script reaches nothing a run of single calls would not.
 */

/** Its wait for a place included, under the 150 s nginx's suite location waits. */
const REQUEST_MS = 140_000;
const SLOT_WAIT_MS = 10_000;
/**
 * A stored script has nobody waiting. The wait is part of its `REQUEST_MS`, which keeps a full tick of them
 * inside `ABANDONED_RUN_MS`.
 */
const STORED_SLOT_WAIT_MS = 40_000;
/** The interpreter stops this long before the process is killed, so what it holds can still be saved. */
const SAVING_MS = 15_000;
const CALLS_MAX = 300;
/** Help and refused requests included. */
const ASKS_MAX = 5_000;
const SCRIPT_MAX_CHARS = 200_000;
/** They are read on the server's own thread, so a long list goes as `--json`. */
const WORDS_MAX = 2_000;
const QUERY_MAX_CHARS = 200;
/** A tool that waits on a model needs this much of the script's time left to start. */
const LONG_CALL_NEEDS_MS = 100_000;
const HELP_LINES_MAX = 60;

const isHelp = (word: string | undefined) => word === "--help" || word === "-h" || word === "help";

export class ShellSession {
  private readonly deps: GatewayDeps;
  private readonly now: () => number;
  private readonly endsAt: number;
  readonly mounts: Mounts;
  private calls = 0;
  /** Said once a script: forty commands need no forty warnings. */
  private said = new Set<string>();
  private asks = 0;
  /** The script's process is gone: nothing it had asked for starts after that. */
  over = false;

  constructor(deps: GatewayDeps, now: () => number, endsAt: number) {
    this.deps = deps;
    this.now = now;
    this.endsAt = endsAt;
    const budget: GatewayDeps = {
      ...deps,
      get callTimeoutMs() {
        return Math.min(deps.callTimeoutMs ?? callTimeoutFor(""), Math.max(1_000, endsAt - now()));
      },
    };
    this.mounts = new Mounts(budget, now, () => this.spend());
  }

  private spend() {
    if (this.over) throw new Error("the script has ended");
    if (++this.calls > CALLS_MAX) throw new Error(`a script makes at most ${CALLS_MAX} calls; do the rest in another one`);
  }

  /** The process is not trusted: everything it names is looked up again. */
  answer = async (message: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const words = (error: unknown) => (error instanceof Error ? error.message : "failed").slice(0, 500);
    if (++this.asks > ASKS_MAX) return { ok: false, message: "the script asked for too much", ...fail("foxden_shell: the script asked for too much") };
    if (message.op === "run") {
      const argv = Array.isArray(message.argv) && message.argv.every((a) => typeof a === "string") ? (message.argv as string[]) : [];
      const stdin = typeof message.stdin === "string" ? message.stdin : "";
      const name = argv[0] ?? "";
      const done = await this.run(name, argv.slice(1), stdin).catch((error: unknown) => fail(`${name.slice(0, 40)}: ${words(error)}`));
      return { ...done };
    }
    return this.mounts.answer(String(message.op), typeof message.path === "string" ? message.path : "", message).catch((error: unknown) => ({ ok: false, message: words(error) }));
  };

  private async run(command: string, argv: string[], stdin: string): Promise<Output> {
    const unsaved = [...this.mounts.kept.values()].filter((k) => k.outcome === "refused");
    if (unsaved.length) return fail(`${command}: not run, because ${unsaved.map((k) => k.path).join(", ")} was not saved.`);
    if (argv.length > WORDS_MAX) return fail(`${command}: more than ${WORDS_MAX} words on one command line; pass a long list with --json -.`);
    if (command === "foxden") return this.foxden(argv, stdin);
    const product = SUITE_PRODUCTS.find((p) => (p.prefix === command || mountName(p) === command) && filterAllows(this.deps.filter, p.prefix));
    return product ? this.app(product, command, argv, stdin) : fail(`${command.slice(0, 40)}: command not found`, 127);
  }

  private async app(product: SuiteProduct, command: string, argv: string[], stdin: string): Promise<Output> {
    const label = productName(product.app);
    if (argv[0] === undefined || isHelp(argv[0])) return this.appHelp(product, command, argv.slice(1).join(" "));
    // `list-deals`, or the gateway's own `fennec_list_deals`.
    const word = argv[0].replace(/-/g, "_");
    const tool = word.startsWith(`${product.prefix}_`) ? word.slice(product.prefix.length + 1) : word;
    const name = `${product.prefix}_${tool}`;
    const rest = argv.slice(1);

    let schema: unknown = { type: "object", properties: { name: { type: "string" }, confirm: { type: "string" }, cursor: { type: "string" }, query: { type: "string" } } };
    if (!fileVerbOf(tool)) {
      const listed = await this.listed(product);
      if (typeof listed === "string") return fail(`${command}: ${listed}`);
      const found = listed.find((t) => t.name === name);
      if (!found) {
        const gone = await this.gone(product, tool);
        if (gone) return fail(`${command}: ${gone}`, 127);
        const near = search(cachedIndex(listed), tool.slice(0, QUERY_MAX_CHARS).replace(/_/g, " "), { limit: 4 }).tools.map((t) => t.name.slice(product.prefix.length + 1));
        return fail(`${command}: there is no ${tool.slice(0, 64)} for you in ${label}.${near.length ? ` Nearest: ${near.join(", ")}.` : ""} See: ${command} --help`, 127);
      }
      if (rest.some((w) => w === "--help" || w === "-h")) return out(toolHelp(found, `${command} ${tool}`));
      schema = found.inputSchema;
    }
    const parsed = parseArgs(rest, stdin, schema, tool);
    if (!parsed.ok) return fail(`${command} ${tool}: ${parsed.message}`, 2);
    if (this.deps.scheduledRun) {
      const never = unschedulable(name) ?? fileBytesRefusal(name, parsed.args);
      if (never) return fail(`${command} ${tool}: ${never}`);
    }
    const args = await this.fileNames(parsed.args);
    // One command is one act: a script that means the same one twice gives the key itself.
    if (args[RETRY_KEY] === undefined && Object.hasOwn((schema as { properties?: object }).properties ?? {}, RETRY_KEY)) args[RETRY_KEY] = randomUUID();

    const left = this.endsAt - this.now();
    if (LONG_CALL_TOOLS.has(name) && left < LONG_CALL_NEEDS_MS) {
      return fail(`${command} ${tool}: it waits on a model for up to two minutes, longer than this script has left. Run it first in a script, or with foxden_call.`);
    }
    this.spend();
    const usual = JSON.stringify(args).includes("foxden-file:") ? LARGE_BODY_CALL_TIMEOUT_MS : callTimeoutFor(name);
    const result = await callTool(name, args, { ...this.deps, callTimeoutMs: Math.min(this.deps.callTimeoutMs ?? usual, Math.max(1_000, left)) }, this.now);
    this.mounts.forgetMine();
    const answer = toOutput(result, this.said);
    if (answer.stdout === "null\n" && tool.startsWith("get_")) return fail(`${command} ${tool}: it answered nothing: there is no such record, none you may see, or nothing there yet.`);
    if (parsed.stdinUnread && (answer.exitCode !== 0 || (rest.length === 0 && /^\s*\{[^\n]*\}\s*$/.test(stdin)))) answer.stderr += "(stdin was not read: add --json - to take the arguments from it.)\n";
    return answer;
  }

  private async listed(product: SuiteProduct): Promise<readonly UpstreamTool[] | string> {
    const c = await collect(this.deps, this.now(), new Set([product.prefix]));
    if (c.counts.has(product.app)) return c.tools;
    const failure = c.failures.find((f) => f.app === product.app);
    if (failure) return listFailureExplanation(product.app, failure.outcome);
    const skip = c.reach.skipped.find((s) => s.app === product.app);
    return skip ? skipExplanation(skip) : `You don't have access to ${productName(product.app)}.`;
  }

  /** In the app's words; null when the app never had one of that name, or did not say. */
  private async gone(product: SuiteProduct, tool: string): Promise<string | null> {
    // Admin is this app: there is nowhere to ask.
    if (product.app === "management") return Object.hasOwn(ADMIN_GONE, tool) ? unknownToolMessage(tool, ADMIN_GONE) : null;
    const upstream = (await this.deps.reach()).upstreams.find((u) => u.app === product.app);
    if (!upstream) return null;
    this.spend();
    const minted = await this.deps.mint(product.app);
    if (!minted.ok) return null;
    const answer = await rpc({ url: upstream.url, token: minted.token, method: "tools/gone", params: { name: tool.slice(0, 64) }, timeoutMs: this.deps.listTimeoutMs ?? 8_000, fetchImpl: this.deps.fetchImpl });
    const message = answer.kind === "ok" ? (answer.message.result as { message?: unknown } | undefined)?.message : null;
    return typeof message === "string" && message ? message.slice(0, 500) : null;
  }

  private async appHelp(product: SuiteProduct, command: string, words: string): Promise<Output> {
    const listed = await this.listed(product);
    if (typeof listed === "string") return fail(`${command}: ${listed}`);
    const bare = (t: { name: string }) => t.name.slice(product.prefix.length + 1);
    const tools: readonly IndexableTool[] = words ? search(cachedIndex(listed), words.slice(0, QUERY_MAX_CHARS), { limit: 30 }).tools : listed;
    const usage = `Usage: ${command} <command> --flag value ...   (${command} <command> --help says its flags; ${command} --help <words> finds a command)`;
    const head = `${productName(product.app)}: ${listed.length} commands. Its guide: foxden status ${mountName(product)}\n${usage}\n`;
    if (!words && tools.length > HELP_LINES_MAX) return out(`${head}\n${tools.map(bare).join(" ")}`);
    return out(`${head}\n${tools.map((t) => `  ${bare(t)} [${effect(t.annotations)}] ${summary(t.description)}`).join("\n") || "  no command matches"}`);
  }

  /** `foxden-file:contract.pdf` to that file's id, which is what a tool is handed. */
  private async fileNames(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const named = /^foxden-file:(?!fil_[a-z0-9]{1,60}$)(?:\/files\/)?([^/]+)$/;
    if (!JSON.stringify(args).includes("foxden-file:")) return args;
    const mine = this.deps.files ? await this.mounts.myFiles() : new Map<string, { id: string }>();
    return mapStrings(args, (text) => {
      const name = named.exec(text)?.[1];
      if (!name) return text;
      const file = mine.get(name);
      if (!file) throw new Error(`there is no file called ${name.slice(0, 100)} in /files`);
      return `foxden-file:${file.id}`;
    }) as Record<string, unknown>;
  }

  private async foxden(argv: string[], stdin: string): Promise<Output> {
    const [verb, ...rest] = argv;
    if (verb === undefined || isHelp(verb) || rest.some((w) => w === "--help" || w === "-h")) return out(FOXDEN_HELP);
    const cut = rest.findIndex((w) => w.startsWith("--"));
    const words = (cut < 0 ? rest : rest.slice(0, cut)).join(" ");
    const flags = (properties: Record<string, unknown>) => parseArgs(cut < 0 ? [] : rest.slice(cut), "", { properties });
    const own = async (name: string, args: Record<string, unknown>, run: () => Promise<unknown>): Promise<Output> => {
      this.spend();
      return toWords(await ownTool(name, args, this.deps, this.now, run));
    };
    const list = { type: "array", items: { type: "string" } };
    const whole = { type: "integer" };
    const word = { type: "string" };
    const bad = (p: { message: string }) => fail(`foxden ${verb}: ${p.message}`, 2);

    switch (verb) {
      case "find": {
        const p = flags({ app: word, effect: word, limit: whole, tools: list });
        if (!p.ok) return bad(p);
        const args = { ...p.args, ...(words ? { query: words } : {}) };
        return own("foxden_find_tools", args, () => findTools(args, this.deps, this.now()));
      }
      case "search": {
        const p = flags({ apps: list, limit: whole });
        if (!p.ok) return bad(p);
        const args: Record<string, unknown> = { ...p.args, query: words };
        return own("foxden_search", args, () => searchEverywhere(args, this.deps, this.now));
      }
      case "sql": {
        const ran = await runSql(rest.join(" ").trim() || stdin, this.deps, this.now, () => this.spend(), Math.max(1_000, this.endsAt - this.now()));
        return ran.ok ? { ...printed(ran.answer), exitCode: 0 } : fail(`foxden sql: ${ran.message}`, ran.exitCode);
      }
      case "schema":
        return own("foxden_schema", { types: rest }, () => schemaTool(rest, this.deps));
      case "status":
        return own("foxden_status", words ? { app: words } : {}, () => statusTool({ app: words }, this.deps, this.now()));
      case "toolsets":
        return own("foxden_list_toolsets", {}, () => listToolsets(this.deps, this.now()));
      case "files": {
        if (!this.deps.files) return fail("foxden files: Foxden files are not available on this connection.");
        const rows = [...(await this.mounts.myFiles())].map(([name, f]) => `${f.id}\t${name}\t${f.mimeType}\t${f.size}\t${f.expiresAt}`);
        return out(rows.length ? `id\tname\ttype\tbytes\texpires\n${rows.join("\n")}` : "You have no Foxden files.");
      }
      case "read": {
        if (!this.deps.files) return fail("foxden read: Foxden files are not available on this connection.");
        const p = flags({ pages: word });
        if (!p.ok) return bad(p);
        const name = words.replace(/^\/files\//, "");
        const mine = await this.mounts.myFiles();
        const file = mine.get(name) ?? [...mine.values()].find((f) => f.id === name.replace(/^foxden-file:/, ""));
        if (!file) return fail(`foxden read: ${name.slice(0, 100) || "name a file"}: no such file in /files`);
        const read = await this.mounts.record("foxden_read_file", { file_id: file.id }, (store) => documentText(store, file.id, typeof p.args.pages === "string" ? p.args.pages : undefined));
        return read.ok ? { ...out(read.text), stderr: read.note ? `${read.note}\n` : "" } : fail(`foxden read: ${read.message}`);
      }
      case "waiting":
        return own(WAITING_TOOL_NAME, {}, () => listWaitingTool(this.deps));
      case "schedule":
        return this.schedule(rest, stdin, own);
      default:
        return fail(`foxden: there is no ${verb.slice(0, 40)}.\n${FOXDEN_HELP}`, 127);
    }
  }

  private async schedule(argv: string[], stdin: string, own: (name: string, args: Record<string, unknown>, run: () => Promise<unknown>) => Promise<Output>): Promise<Output> {
    const [verb = "list", ...rest] = argv;
    if (verb === "list") return own("foxden_list_scheduled", {}, () => listScheduledTool(this.deps));
    if (this.deps.filter?.readOnly) return fail("foxden schedule: read-only: this script may change nothing");
    if (verb === "cancel" || verb === "pause" || verb === "resume") {
      const args = { id: rest[0] ?? "", action: verb };
      return own("foxden_cancel_scheduled", args, () => cancelScheduledTool(args, this.deps));
    }
    if (verb !== "add") return fail(`foxden schedule: there is no ${verb.slice(0, 40)}.\n${FOXDEN_HELP}`, 127);
    const given = rest[0] !== undefined && !rest[0].startsWith("--") ? rest[0] : null;
    const p = parseArgs(given === null ? rest : rest.slice(1), "", {
      properties: { "run-at": { type: "string" }, every: { type: "integer" }, at: { type: "string" }, days: { type: "array", items: { type: "string" } }, timezone: { type: "string" }, label: { type: "string" } },
    });
    if (!p.ok) return fail(`foxden schedule: ${p.message}`, 2);
    const a = p.args;
    const repeat =
      a.every !== undefined
        ? { everyMinutes: a.every }
        : a.at !== undefined
          ? { at: a.at, ...(a.days ? { days: (a.days as string[]).flatMap((d) => d.split(",")) } : {}), ...(a.timezone ? { timezone: a.timezone } : {}) }
          : undefined;
    const job = { script: given ?? stdin, runAt: a["run-at"], repeat, label: a.label };
    return own("foxden_schedule", job, () => scheduleScript(job, this.deps, this.now));
  }
}

const FOXDEN_HELP = `foxden find <words> [--app fennec] [--effect read]   find a command by what it does; --tools fennec_get_deal for its full schema
foxden search <words> [--apps fennec --apps arctic]   look for a record by name in every app
foxden sql "select title, idle_days from fennec.deal where status = 'open' order by idle_days desc limit 5"
                                                       count, filter and join records in one read-only query (or on stdin): a JSON row a line
foxden schema [fennec.deal]                            what foxden sql can read: the record types, or one's fields, values, links and an example
foxden waiting                                         what waits for the person before it goes outside the company, and what became of each
foxden status [app]                                    which apps you reach and why one is missing; with an app, its guide: where to start, where ids come from
foxden files                                           your Foxden files with their ids (they are also in /files)
foxden read /files/contract.pdf [--pages 2-5]          the words of a PDF or an office document
foxden schedule add '<script>' --at 09:00 --days weekdays --timezone Europe/London [--label "..."]
                    --days takes weekdays, weekend, or a day each: --days monday --days thursday
                    or --every <minutes>, or --run-at 2026-12-24T09:00:00Z for once; the script may also come on stdin
                    what a run prints is shown to nobody: have the script leave it where you read it (a task, a Library page)
foxden schedule [list]                                 your scheduled scripts and how each last ran
foxden schedule cancel|pause|resume <id>
foxden toolsets                                        the named sets a connection's address can be narrowed to`;

export async function runShell(args: Record<string, unknown>, incoming: GatewayDeps, now: () => number): Promise<unknown> {
  const script = args.script;
  if (typeof script !== "string" || !script.trim()) return toolError("foxden_shell needs script: a bash script, e.g. foxden --help");
  if (script.length > SCRIPT_MAX_CHARS) return toolError("That script is too long; put what it writes in files.");
  const files = args.files ?? {};
  if (typeof files !== "object" || files === null || Array.isArray(files) || Object.keys(files).length > 100 || Object.values(files).some((t) => typeof t !== "string")) {
    return toolError('files must be an object of path to text, at most 100: { "/tmp/rows.csv": "..." }.');
  }
  const deps = args.readonly === true ? { ...incoming, filter: readOnlyFilter(incoming.filter) } : incoming;
  const record = recorder(deps, "management", SHELL_TOOL_NAME, args, now);
  const refusal = await directiveRefusal(deps, SHELL_TOOL_NAME);
  if (refusal) {
    await record("refused", refusal);
    return toolError(`Refused: ${refusal}`);
  }
  const endsAt = now() + REQUEST_MS;
  const release = await shellSlot(deps.identityId, deps.scheduledRun ? STORED_SLOT_WAIT_MS : SLOT_WAIT_MS, Boolean(deps.scheduledRun));
  if (!release) {
    await record("refused", "shell_busy");
    return toolError("Other scripts are running and this one did not start. Nothing was done; try again in a moment.");
  }
  try {
    const reach = await deps.reach();
    const has = (p: SuiteProduct) => filterAllows(deps.filter, p.prefix) && (p.app === "management" ? reach.admin !== null : [...reach.upstreams, ...reach.skipped].some((u) => u.app === p.app));
    const apps = SUITE_PRODUCTS.filter(has);
    const names = (list: string[]) => [...new Set(list)];
    const timeoutMs = endsAt - now();
    const session = new ShellSession(deps, now, endsAt - 2_000);
    const end = await runScript(
      {
        script,
        files: files as Record<string, string>,
        roots: names([...(deps.files ? ["files"] : []), ...apps.map(mountName)]),
        commands: names(["foxden", ...apps.flatMap((p) => [p.prefix, mountName(p)])]),
        scriptMs: timeoutMs - SAVING_MS,
      },
      session.answer,
      { timeoutMs, ...(deps.signal ? { signal: deps.signal } : {}) },
    ).finally(() => {
      session.over = true;
    });
    for (const path of session.mounts.pending) {
      session.mounts.kept.set(path, { path, outcome: "refused", notes: ["the script was stopped before this was saved"] });
    }
    const answer = scriptAnswer(end, [...session.mounts.kept.values()]);
    const failed = "isError" in answer;
    await record(failed ? "failed" : "succeeded", failed ? "script_failed" : null, answer);
    return answer;
  } catch (error) {
    await record("failed", "gateway_error");
    throw error;
  } finally {
    release();
  }
}
