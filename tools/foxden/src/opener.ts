/**
 * The opener: with nothing set up yet, ask what the person wants before asking anything about how, then show one plan
 * (each fact the run will use and where it came from) and run only commands that already exist.
 *
 * It is a front door and nothing else. It decides which existing commands run, and in what order, from the answers; it
 * never installs, connects or rents by itself, and it adds no flag to any command. The steps it returns are argv arrays
 * a person could type (`connect <host>`, `init --products <ids>`), dispatched by the caller through the command map, so
 * `init`'s own sequence (tests/fixtures/install-sh-transcript.json) is untouched.
 *
 * Two callers, one question: bare `foxden` (main.ts `runLauncher`) and `foxden init` with no box (commands/init/apply.ts).
 * Both skip it under the one guard `asksIntent` (commands/laptop.ts), and when the situation is not empty: a saved box,
 * something installed here or a rented server means the person is past the opener, and `judgeNext` leads instead.
 *
 * Nothing here reads the process: the environment, terminal and disk arrive as deps.
 */
import { parseHost } from "./adapters/ssh-runner.ts";
import { asksIntent } from "./commands/laptop.ts";
import { jobOptions, jobWords, productsForJobs } from "./jobs.ts";
import type { FsPort } from "./ports/fs.ts";
import { situation as readSituation, type Fact, type Situation } from "./situation.ts";
import { cancelled, type Ask, type Choice } from "./term/ask.ts";
import type { Capabilities, Env } from "./term/capabilities.ts";
import { note } from "./term/json.ts";
import { columns, paint } from "./term/render.ts";

export type Intent = "try" | "install" | "rent" | "connect" | "fix";

/** The opener's rows. Labels are command words (the launcher's house rule); the hint says what the person gets. */
export const INTENTS: ReadonlyArray<Choice<Intent>> = [
  { value: "try", label: "try", hint: "the free playground on Codefox's server, nothing installed" },
  { value: "install", label: "init", hint: "install on a server you have: connect, pick products" },
  { value: "rent", label: "cloud", hint: "rent a server in your own cloud account, then install" },
  { value: "connect", label: "connect", hint: "save a server you already run, install nothing yet" },
  { value: "fix", label: "doctor", hint: "check a server you run and fix what it finds" },
];

/** What each intent has to ask before it can show a plan. */
const QUESTIONS: Record<Intent, ReadonlyArray<"server" | "products">> = {
  try: [],
  install: ["server", "products"],
  rent: ["products"],
  connect: ["server"],
  fix: ["server"],
};

/** Where the cursor starts: the most likely answer, from what the machine already shows. */
export function initialIntent(s: Situation): Intent {
  const known = s.box.known.source === "found" && s.box.known.value.length > 0;
  const saved = s.box.saved.source === "found" && s.box.saved.value.hosts.length > 0;
  if (known || saved) return "install";
  if (s.cloud.accounts.source === "found" && s.cloud.accounts.value.length > 0) return "rent";
  if (s.machine.role.source === "found" && s.machine.role.value === "looks-like-server") return "install";
  return "try";
}

/** No box, nothing installed on this machine, no server rented: the one state the opener is for. */
export function isEmptySituation(s: Situation): boolean {
  if (s.box.host !== null || s.machine.localIsServer) return false;
  if (s.machine.role.source === "found" && s.machine.role.value === "box") return false;
  if (s.box.saved.source === "found" && s.box.saved.value.hosts.length > 0) return false;
  if (s.cloud.rented.source === "found" && s.cloud.rented.value.length > 0) return false;
  if (s.install.installed.source === "found" && s.install.installed.value) return false;
  return true;
}

/** The answers a plan is made from. */
export interface Answers {
  host: string | null;
  /** Where the host came from: a fact's own words, or `what you typed`. */
  hostFrom: string | null;
  /** Job ids (jobs.ts). */
  jobs: string[];
}

/** The words after `foxden`, one array per command, in the order they run. The one place an intent becomes commands. */
export function stepsFor(intent: Intent, a: Answers, env: Env): string[][] {
  const products = productsForJobs(a.jobs, env).join(",");
  switch (intent) {
    case "try":
      return [["try"]];
    case "install":
      return [["connect", a.host ?? ""], ["init", "--products", products]];
    case "rent":
      return [["cloud", "create", "--products", products], ["init", "--products", products]];
    case "connect":
      return [["connect", a.host ?? ""]];
    case "fix":
      return [["connect", a.host ?? ""], ["doctor"]];
  }
}

/** One row of the plan card. A `change` row can be reopened; the rest are only said. */
export interface PlanRow {
  key: string;
  label: string;
  value: string;
  from: string;
  change: "server" | "products" | null;
}

export function planRows(intent: Intent, a: Answers, s: Situation): PlanRow[] {
  const rows: PlanRow[] = [];
  const asks = QUESTIONS[intent];
  if (asks.includes("server") && a.host !== null) {
    rows.push({ key: "server", label: "server", value: a.host, from: a.hostFrom ?? "what you typed", change: "server" });
  }
  if (intent === "rent") {
    const accounts = s.cloud.accounts.source === "found" ? s.cloud.accounts.value : [];
    const first = accounts[0];
    rows.push(
      first !== undefined
        ? { key: "cloud", label: "cloud", value: `${first.provider} (${first.accounts[0] ?? "signed in"})`, from: factFrom(s.cloud.accounts), change: null }
        : { key: "cloud", label: "cloud", value: "your own account", from: "chosen next, by foxden cloud", change: null },
    );
  }
  if (asks.includes("products")) {
    rows.push({ key: "products", label: "products", value: jobWords(a.jobs), from: "your answer", change: "products" });
  }
  if (intent === "try") rows.push({ key: "where", label: "where", value: "Codefox's server, nothing installed", from: "foxden try", change: null });
  return rows;
}

function factFrom<T>(f: Fact<T>): string {
  return f.source === "found" ? f.from : "not found";
}

/** `foxden connect deploy@host`, as typed; only these words are ever shown or run. */
function typed(argv: readonly string[]): string {
  return `foxden ${argv.join(" ")}`;
}

/** The plan card: each fact the run will use and where it came from, then the commands. House review style: plain
 * lines, the where-from column dimmed (init's review, `commands/init/apply.ts renderReview`). */
export function planCard(caps: Capabilities, rows: readonly PlanRow[], steps: readonly string[][]): string {
  const grid: string[][] = rows.map((r) => [paint(caps, r.label, "dim"), r.value, paint(caps, `from ${r.from}`, "dim")]);
  steps.forEach((argv, i) => grid.push([i === 0 ? paint(caps, "runs", "dim") : "", typed(argv), ""]));
  const width = Math.max(30, Math.min(caps.columns, 100) - 2);
  return ["Here is the plan.", "", ...columns(grid, width, true).map((l) => `  ${l}`)].join("\n");
}

export interface OpenerDeps {
  /** The run's argv as given (global flags included): the guard reads it. */
  args: readonly string[];
  /** A box is already named (a flag, or the saved connection folded in). */
  hasHost: boolean;
  caps: Capabilities;
  env: Env;
  /** This machine's disk, for the situation read. */
  fs: FsPort;
  ask: Ask;
  /** Test seam: the plan card's sink. Defaults to the CLI's own note. */
  say?: (text: string) => void;
  /** Test seam: a situation already read. */
  situation?: Situation;
}

export type OpenerOutcome =
  | { kind: "skip" }
  | { kind: "cancelled" }
  | { kind: "run"; intent: Intent; steps: string[][]; products: string[] | null };

const OTHER = "\0other";

/** A server answer worth running `connect` with: an ssh destination, never something ssh would read as an option. */
function badHost(value: string): string | undefined {
  const v = value.trim();
  if (v === "") return "Type the server's address, like deploy@203.0.113.7";
  if (v.startsWith("-") || /\s/.test(v) || parseHost(v) === null) return `"${v}" does not look like a server address (deploy@203.0.113.7)`;
  return undefined;
}

async function askServer(deps: OpenerDeps, s: Situation, current: string | null): Promise<{ host: string; from: string } | symbol> {
  const rows: Array<{ spec: string; from: string }> = [];
  const add = (specs: readonly string[], from: string) => {
    for (const spec of specs) if (!rows.some((r) => r.spec === spec)) rows.push({ spec, from });
  };
  if (s.box.saved.source === "found") add(s.box.saved.value.hosts, s.box.saved.from);
  if (s.box.known.source === "found") add(s.box.known.value, s.box.known.from);
  if (rows.length > 0) {
    const options: Array<Choice<string>> = [
      ...rows.map((r) => ({ value: r.spec, label: r.spec, hint: `from ${r.from}` })),
      { value: OTHER, label: "another server", hint: "type user@host" },
    ];
    const picked = await deps.ask.select({
      message: "Which server?",
      options,
      initialValue: current !== null && rows.some((r) => r.spec === current) ? current : rows[0]!.spec,
    });
    if (cancelled(picked)) return picked;
    if (picked !== OTHER) return { host: picked, from: rows.find((r) => r.spec === picked)!.from };
  }
  const typedHost = await deps.ask.text({
    message: "Server address",
    placeholder: "deploy@203.0.113.7",
    ...(current !== null ? { initialValue: current } : {}),
    validate: badHost,
  });
  if (cancelled(typedHost)) return typedHost;
  return { host: typedHost.trim(), from: "what you typed" };
}

async function askJobs(deps: OpenerDeps, current: readonly string[]): Promise<string[] | symbol> {
  const options = jobOptions(deps.env);
  const initial = current.filter((id) => options.some((o) => o.id === id));
  return deps.ask.multiselect({
    message: "What should it do for you?",
    options: options.map((o) => ({ value: o.id, label: o.label, hint: o.hint })),
    ...(initial.length > 0 ? { initialValues: initial } : {}),
    required: true,
  });
}

/** Ask what the person wants, then the one or two things that intent needs, then show the plan and confirm it. */
export async function openWithIntent(deps: OpenerDeps): Promise<OpenerOutcome> {
  if (!asksIntent({ args: deps.args, hasHost: deps.hasHost, caps: deps.caps, json: deps.caps.json, env: deps.env })) return { kind: "skip" };
  const s = deps.situation ?? (await readSituation({ fs: deps.fs, boxFs: null, host: null, env: deps.env, caps: deps.caps }));
  if (!isEmptySituation(s)) return { kind: "skip" };
  const say = deps.say ?? ((text: string) => note(text, undefined, deps.caps));

  let intent: Intent = initialIntent(s);
  for (;;) {
    const picked = await deps.ask.select<Intent>({ message: "What do you want to do?", options: INTENTS, initialValue: intent });
    if (cancelled(picked)) return { kind: "cancelled" };
    intent = picked;

    const answers: Answers = { host: null, hostFrom: null, jobs: [] };
    const asked = QUESTIONS[intent];
    for (const question of asked) {
      if (question === "server") {
        const server = await askServer(deps, s, null);
        if (cancelled(server)) return { kind: "cancelled" };
        answers.host = server.host;
        answers.hostFrom = server.from;
      } else {
        const jobs = await askJobs(deps, []);
        if (cancelled(jobs)) return { kind: "cancelled" };
        answers.jobs = jobs;
      }
    }

    // One confirm: run, change one line, or back to the first question. "Change" reopens only that question.
    for (;;) {
      const steps = stepsFor(intent, answers, deps.env);
      const rows = planRows(intent, answers, s);
      say(planCard(deps.caps, rows, steps));
      const options: Array<Choice<string>> = [
        { value: "run", label: "run it" },
        ...rows.filter((r) => r.change !== null).map((r) => ({ value: `change:${r.change}`, label: `change ${r.label}` })),
        { value: "back", label: "back" },
      ];
      const decision = await deps.ask.select({ message: "Go ahead?", options, initialValue: "run" });
      if (cancelled(decision)) return { kind: "cancelled" };
      if (decision === "run") {
        const products = QUESTIONS[intent].includes("products") ? productsForJobs(answers.jobs, deps.env) : null;
        return { kind: "run", intent, steps, products };
      }
      // Back leaves this loop, and the outer one asks what the person wants again.
      if (decision === "back") break;
      if (decision === "change:server") {
        const server = await askServer(deps, s, answers.host);
        if (cancelled(server)) return { kind: "cancelled" };
        answers.host = server.host;
        answers.hostFrom = server.from;
      } else {
        const jobs = await askJobs(deps, answers.jobs);
        if (cancelled(jobs)) return { kind: "cancelled" };
        answers.jobs = jobs;
      }
    }
  }
}
