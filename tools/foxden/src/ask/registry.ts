/**
 * The ActionRegistry: every thing `foxden ask` can do, as data.
 *
 * A plan is a list of `{ action, args }`; this file is the ONLY place an action becomes an argv. The argv is built
 * from validated, typed arguments (an enum, a product id the manifests know, a domain, a key name), never from
 * prose, so whatever wrote the plan (the rule planner today, a model later) cannot make foxden run a word it was
 * not written to run. The one other source of argv is a doctor row's literal `fixCommand.argv`, which `fix.run`
 * re-validates the way `fixit.dispatchFix` does (scripts/security-check.sh, check 7).
 *
 * Each action carries an effect class, which is what the executor gates on:
 *  - `read`        runs without asking.
 *  - `change`      one confirmation covers every change in a plan.
 *  - `destructive` its own typed confirmation: data is lost if it is wrong.
 *  - `paid`        its own typed confirmation: it spends money at a cloud.
 *
 * Pure: no runner, no fs, no process. Words are the ones after `foxden`.
 */
import { canonicalProductId, displayWord, productWords } from "../catalog.ts";
import { isServerName } from "../cloud/workspace.ts";
import { looksSecretName } from "../secret-names.ts";

export type Effect = "read" | "change" | "destructive" | "paid";

/** What a plan step carries: JSON values only, nothing a box wrote. */
export type Args = Readonly<Record<string, unknown>>;
type Clean = Record<string, string>;

type Kind = "enum" | "product" | "products" | "domain" | "key" | "server" | "value" | "archive";
interface Param {
  kind: Kind;
  required?: boolean;
  /** An enum's whole vocabulary. */
  values?: readonly string[];
}

/** A secret an action needs asked for rather than planned: the executor prompts masked and writes a 0600 file. */
export interface SecretNeed {
  prompt: string;
  render(value: string): string;
}

export interface ActionDef {
  id: ActionId;
  /** The words a plan row shows. */
  label: string;
  effect: Effect;
  /** Exit codes that mean the command did its job. Doctor and checkup exit 1 for "ran, found problems". */
  okCodes: readonly number[];
  params: Readonly<Record<string, Param>>;
  /** The words after `foxden`, from validated arguments. `valueFile` is the 0600 file the executor wrote. */
  build(args: Clean): string[];
  secret?(args: Clean): SecretNeed | null;
  /** The word a person types to confirm a destructive or paid step. */
  typed?(args: Clean): string;
  /** The argv with any value that may be sensitive blanked, for the audit log. */
  redact?(argv: string[]): string[];
}

export const ACTION_IDS = [
  "status",
  "doctor",
  "checkup",
  "list",
  "logs.errors",
  "backup.verify",
  "init.plan",
  "init.apply",
  "config.set",
  "domain.set",
  "email.set",
  "mcp.install",
  "update",
  "backup",
  "backup.restore",
  "cloud.create",
  "cloud.destroy",
  "fix.run",
] as const;

export type ActionId = (typeof ACTION_IDS)[number];

/** Where `mcp install` can register the server (its own `--client` vocabulary). */
export const MCP_CLIENTS = ["claude-code", "claude-desktop", "cursor", "opencode", "codex", "manual"] as const;

const OPT_PRODUCT: Param = { kind: "product" };
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const KEY = /^[A-Z][A-Z0-9_]{0,63}$/;
/** A value written on a command line: one line, no leading dash, bounded. A secret's value is never one of these. */
const PLAIN_VALUE = /^[^\s\0\r\n-][^\0\r\n]{0,199}$/;
const ARCHIVE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/;
const SAFE_WORD = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** Commands a doctor `fixCommand` may name. Anything else (restore, cloud, db, terminal) is a person's own call. */
export const FIX_COMMANDS: ReadonlySet<string> = new Set([
  "config",
  "domain",
  "email",
  "link",
  "suite",
  "mcp",
  "update",
  "restart",
  "backup",
  "services",
  "doctor",
  "checkup",
]);

const withFlag = (words: string[], flag: string, value: string | undefined): string[] => (value === undefined ? words : [...words, flag, value]);

export const ACTIONS: Readonly<Record<ActionId, ActionDef>> = {
  status: { id: "status", label: "status", effect: "read", okCodes: [0], params: { product: OPT_PRODUCT }, build: (a) => withFlag(["status"], "--product", a.product) },
  doctor: { id: "doctor", label: "doctor", effect: "read", okCodes: [0, 1], params: { product: OPT_PRODUCT }, build: (a) => withFlag(["doctor"], "--product", a.product) },
  checkup: { id: "checkup", label: "checkup", effect: "read", okCodes: [0, 1], params: { product: OPT_PRODUCT }, build: (a) => withFlag(["checkup"], "--product", a.product) },
  list: { id: "list", label: "list", effect: "read", okCodes: [0], params: {}, build: () => ["list"] },
  "logs.errors": {
    id: "logs.errors",
    label: "logs --errors",
    effect: "read",
    okCodes: [0],
    params: { product: OPT_PRODUCT },
    build: (a) => withFlag(["logs", "--errors"], "--product", a.product),
  },
  "backup.verify": {
    id: "backup.verify",
    label: "backup --verify",
    effect: "read",
    okCodes: [0],
    params: { product: OPT_PRODUCT },
    build: (a) => withFlag(["backup", "--verify"], "--product", a.product),
  },
  "init.plan": {
    id: "init.plan",
    label: "init --dry-run",
    effect: "read",
    okCodes: [0],
    params: { products: { kind: "products" } },
    build: (a) => withFlag(["init", "--dry-run"], "--products", a.products),
  },
  "init.apply": {
    id: "init.apply",
    label: "init",
    effect: "change",
    okCodes: [0],
    params: { products: { kind: "products" } },
    build: (a) => withFlag(["init"], "--products", a.products),
  },
  "config.set": {
    id: "config.set",
    label: "config set",
    effect: "change",
    okCodes: [0],
    params: { key: { kind: "key", required: true }, value: { kind: "value" } },
    // A secret key's value is asked for masked and read from a file by `config import`; it is never in a plan.
    build: (a) => (a.valueFile !== undefined ? ["config", "import", a.valueFile] : ["config", "set", a.key!, a.value!]),
    secret: (a) =>
      looksSecretName(a.key!) ? { prompt: `Value for ${a.key} (hidden)`, render: (v) => `${a.key}=${JSON.stringify(v)}\n` } : null,
    redact: (argv) => (argv[1] === "set" ? [...argv.slice(0, 3), "<value>"] : argv),
  },
  "domain.set": {
    id: "domain.set",
    label: "domain set",
    effect: "change",
    okCodes: [0],
    params: { domain: { kind: "domain", required: true } },
    build: (a) => ["domain", "set", a.domain!],
  },
  "email.set": {
    id: "email.set",
    label: "email set",
    effect: "change",
    okCodes: [0],
    params: { from: { kind: "value", required: true } },
    // The Resend key is the command's own `--resend-key-file` convention: asked masked, written 0600, passed as a path.
    build: (a) => withFlag(["email", "set", "--from", a.from!], "--resend-key-file", a.valueFile),
    secret: () => ({ prompt: "Resend API key (hidden)", render: (v) => `${v}\n` }),
  },
  "mcp.install": {
    id: "mcp.install",
    label: "mcp install",
    effect: "change",
    okCodes: [0],
    params: { client: { kind: "enum", values: MCP_CLIENTS } },
    build: (a) => withFlag(["mcp", "install"], "--client", a.client),
  },
  update: { id: "update", label: "update", effect: "change", okCodes: [0], params: { product: OPT_PRODUCT }, build: (a) => withFlag(["update"], "--product", a.product) },
  backup: { id: "backup", label: "backup --now", effect: "change", okCodes: [0], params: { product: OPT_PRODUCT }, build: (a) => withFlag(["backup", "--now"], "--product", a.product) },
  "backup.restore": {
    id: "backup.restore",
    label: "backup restore",
    effect: "destructive",
    okCodes: [0],
    params: { archive: { kind: "archive", required: true }, product: { kind: "product", required: true } },
    build: (a) => ["backup", "restore", a.archive!, "--product", a.product!],
    typed: (a) => a.product!,
  },
  "cloud.create": {
    id: "cloud.create",
    label: "cloud create",
    effect: "paid",
    okCodes: [0],
    params: { products: { kind: "products" } },
    build: (a) => withFlag(["cloud", "create"], "--products", a.products),
    typed: () => "rent",
  },
  "cloud.destroy": {
    id: "cloud.destroy",
    label: "cloud destroy",
    effect: "destructive",
    okCodes: [0],
    params: { server: { kind: "server", required: true } },
    build: (a) => ["cloud", "destroy", a.server!],
    typed: (a) => a.server!,
  },
  // A doctor row's own `fixCommand.argv`, carried verbatim and re-checked by `resolveStep`.
  "fix.run": { id: "fix.run", label: "fix", effect: "change", okCodes: [0], params: {}, build: () => [] },
};

export interface Refusal {
  ok: false;
  why: string;
}

export interface Resolved {
  ok: true;
  id: ActionId;
  def: ActionDef;
  args: Clean;
  /** What will run, with `<asked>` standing where a secret's file will be. */
  argv: string[];
  effect: Effect;
  label: string;
  secret: SecretNeed | null;
  /** The argv fix.run carries, verbatim from the doctor row. */
  fixed?: string[];
}

export function isActionId(word: unknown): word is ActionId {
  return typeof word === "string" && (ACTION_IDS as readonly string[]).includes(word);
}

/** Checks one doctor `fixCommand.argv` the way `fixit.dispatchFix` does, plus an allowlist of commands. */
export function fixArgvProblem(argv: unknown): string | null {
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > 12) return "the remedy has no usable command line";
  for (const word of argv) {
    if (typeof word !== "string" || word.length > 200) return "the fix carries a non-string or an overlong word";
    if (/[\0\r\n]/.test(word)) return "the fix carries a NUL or a line break";
    if (word.startsWith("--host") || word.startsWith("--identity") || word.startsWith("--box")) return `the fix would retarget the box (\`${word}\`)`;
    if (word === "--yes" || word === "-y") return "the fix would answer its own confirmation";
  }
  if (!FIX_COMMANDS.has(argv[0] as string)) return `\`${String(argv[0])}\` is not a command a remedy may run`;
  return null;
}

function cleanParam(name: string, p: Param, raw: unknown): string | undefined | Refusal {
  if (raw === undefined || raw === null || raw === "") {
    return p.required === true ? { ok: false, why: `${name} is required` } : undefined;
  }
  if (typeof raw !== "string") return { ok: false, why: `${name} must be text` };
  switch (p.kind) {
    case "enum":
      return p.values?.includes(raw) === true ? raw : { ok: false, why: `${name} must be one of ${(p.values ?? []).join(", ")}` };
    case "product": {
      const id = canonicalProductId(raw);
      return id === null ? { ok: false, why: `${name} "${raw.slice(0, 40)}" is not a product (try ${productWords().slice(0, 6).join(", ")})` } : displayWord(id);
    }
    case "products": {
      const words = raw.split(",").map((w) => w.trim()).filter((w) => w !== "");
      if (words.length === 0 || words.length > 12) return { ok: false, why: `${name} needs one to twelve product names` };
      const ids: string[] = [];
      for (const w of words) {
        const id = canonicalProductId(w);
        if (id === null) return { ok: false, why: `${name} "${w.slice(0, 40)}" is not a product` };
        ids.push(displayWord(id));
      }
      return [...new Set(ids)].join(",");
    }
    case "domain":
      return DOMAIN.test(raw.toLowerCase()) ? raw.toLowerCase() : { ok: false, why: `${name} "${raw.slice(0, 60)}" is not a domain name` };
    case "key":
      return KEY.test(raw) ? raw : { ok: false, why: `${name} "${raw.slice(0, 40)}" is not an environment key name` };
    case "server":
      return isServerName(raw) ? raw : { ok: false, why: `${name} "${raw.slice(0, 40)}" is not a server name` };
    case "archive":
      return ARCHIVE.test(raw) && !raw.includes("..") ? raw : { ok: false, why: `${name} is not a plain archive path` };
    case "value":
      return PLAIN_VALUE.test(raw) ? raw : { ok: false, why: `${name} must be one plain line that does not start with a dash` };
  }
}

/** Validates one step against the registry and builds its argv. Never throws: a bad step is a refusal. */
export function resolveStep(step: { action: unknown; args?: Args }): Resolved | Refusal {
  if (!isActionId(step.action)) return { ok: false, why: `"${String(step.action).slice(0, 40)}" is not an action foxden ask knows` };
  const d = ACTIONS[step.action];
  const raw = step.args ?? {};
  if (d.id === "fix.run") {
    const bad = fixArgvProblem(raw.argv);
    if (bad !== null) return { ok: false, why: bad };
    const fixed = (raw.argv as string[]).slice();
    const check = typeof raw.check === "string" && SAFE_WORD.test(raw.check) ? raw.check : "check";
    const label = `fix ${check}`;
    return { ok: true, id: d.id, def: d, args: { check }, argv: fixed, effect: d.effect, label, secret: null, fixed };
  }
  for (const key of Object.keys(raw)) {
    if (!(key in d.params)) return { ok: false, why: `${d.id} takes no "${key}"` };
  }
  const args: Clean = {};
  for (const [name, p] of Object.entries(d.params)) {
    const got = cleanParam(name, p, raw[name]);
    if (typeof got === "object") return got;
    if (got !== undefined) args[name] = got;
  }
  const secret = d.secret?.(args) ?? null;
  if (d.id === "config.set") {
    // A secret's value is asked for, so a plan that carries one is refused: it would reach the audit log and the screen.
    if (secret !== null && args.value !== undefined) return { ok: false, why: `${args.key} holds a secret; its value is asked for, never planned` };
    if (secret === null && args.value === undefined) return { ok: false, why: "value is required" };
  }
  const shown = secret === null ? args : { ...args, valueFile: "<asked>" };
  const suffix = args.product ?? args.products ?? args.domain ?? args.server ?? args.key;
  return { ok: true, id: d.id, def: d, args, argv: d.build(shown), effect: d.effect, label: suffix ? `${d.label} ${suffix}` : d.label, secret };
}

/** The argv a step runs with once its secret's file (if it has one) exists. */
export function finalArgv(r: Resolved, valueFile?: string): string[] {
  if (r.fixed !== undefined) return r.fixed;
  return r.def.build(valueFile === undefined ? r.args : { ...r.args, valueFile });
}

/** The argv for the audit log: values that may be sensitive are blanked. */
export function loggedArgv(r: Resolved, argv: string[]): string[] {
  return r.def.redact ? r.def.redact(argv) : argv;
}

/** The word a person types to confirm a destructive or paid step. */
export function confirmWord(r: Resolved): string {
  return r.def.typed?.(r.args) ?? r.id;
}
