/**
 * The control service's fixed list: each read and each operation, and the `foxden` command it runs.
 *
 * The service never accepts a command line. A request names a read or an operation and gives typed fields; this file
 * judges every field (a product from the installed set, a key from that product's contract, a value through the
 * validator `config set` applies, a domain through `init`'s) and builds the argv itself. Anything else is refused
 * before a process starts, in a sentence.
 *
 * Three rules every plan here keeps:
 *  - no value in argv: a value a person typed goes to the child on stdin (`config set KEY --stdin`), and the two
 *    words that do ride argv (a domain, a sender address) are shapes that cannot be a flag;
 *  - no value comes back: a read is the command's own `--json` document, and the two that could carry a value
 *    (`config`, `backups`) are rebuilt field by field from a list of names and states;
 *  - the keys in `web-keys.ts` are refused whatever the product's contract says.
 *
 * Pure: it plans, `jobs.ts` runs. Nothing here spawns or reads a file.
 */
import { SUITE_PROJECTED_KEYS, suiteFactKeyFor, type SuiteFactKey } from "@codefox/shared/env/suite.ts";
import { adminConnectionGaps } from "@codefox/shared/ai/mode.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { classify, refusal as setRefusal, unsetRefusal, valueRefusal } from "../commands/config.ts";
import { currentBase, type Installed } from "../commands/domain.ts";
import { heldMail, RESEND_KEY, sendingDomain } from "../commands/email.ts";
import { peopleKeyOf, declaresKey } from "../commands/init/suite-answers.ts";
import { STEPS, validateDomain } from "../commands/init/steps.ts";
import { operableProductId } from "../commands/resolve-product.ts";
import { effectiveValue } from "../env/parse.ts";
import { LINKS } from "../links.ts";
import { INSTALLABLE_IDS, loadManifest, NOT_INSTALLABLE } from "../manifest/load.ts";
import { offsiteKeys, offsiteTarget } from "../offsite.ts";
import { contractKeys, STEP_SUITE_FACT } from "../suite-record.ts";
import { hintsIn } from "../term/json.ts";
import { OPS, READS, type OpName, type ReadName } from "./contract.ts";
import { plainError, plainHints } from "./plain.ts";
import { webRefusal, webSettable, webValueRefusal } from "./web-keys.ts";

/** One `foxden` run: the words after the binary and its mode flags. */
export interface Step {
  /** What this step is, in a multi-step result. */
  label: string;
  argv: string[];
  /** What the child reads on stdin: the one way a value reaches it. */
  stdin?: string;
  timeoutMs: number;
}

/** What one step answered. */
export interface StepAnswer {
  label: string;
  /** The exit code, or null when the binary could not be run. */
  code: number | null;
  /** The command's `--json` document, or null when it printed none. */
  doc: Record<string, unknown> | null;
  /** Why `doc` is null, in one line. */
  error: string | null;
}

/** What a finished plan comes to: for a read, its result or its refusal; for a job, done or failed and its result. */
export interface Outcome {
  ok: boolean;
  result: Record<string, unknown>;
}

export interface Plan {
  steps: Step[];
  /** A later step is not run once one fails (a restart after a refused setting would be downtime for nothing). */
  stopOnFailure: boolean;
  fold: (answers: readonly StepAnswer[]) => Outcome;
  /** What the host's log says of this request: parameter names, and the values that are not secrets. */
  logged: Record<string, unknown>;
  /** Values the request carried, never to appear in a result or a log line. */
  secrets: string[];
}

export type Planned = { ok: true; plan: Plan } | { ok: false; error: string; hints: string[] };

/** What a plan is judged against: the products on the box, each with its manifest and what its `.env` holds. */
export interface Box {
  installed: readonly Installed[];
  /** The address the box was installed with (Admin's first-owner address, else the certificate contact), or null
   * when the box no longer holds one. It is the administrator answer an added product is installed with. */
  adminEmail?: string | null;
  /** An off-site destination is set (`foxden backup offsite set`), so an added product is pointed at it too. */
  offsite?: boolean;
}

const MINUTE = 60_000;
const READ_TIMEOUT_MS = 2 * MINUTE;
const DOCTOR_TIMEOUT_MS = 5 * MINUTE;
const CHANGE_TIMEOUT_MS = 20 * MINUTE;
/** An update pulls images and waits on a health gate; the updater's own cap is an hour. */
const UPDATE_TIMEOUT_MS = 70 * MINUTE;
const BACKUP_TIMEOUT_MS = 3 * 60 * MINUTE;
/** An install pulls every image of the product and waits for it to come up. */
const INSTALL_TIMEOUT_MS = 90 * MINUTE;

const KEY_SHAPE = /^[A-Z][A-Z0-9_]*$/;
const DOMAIN_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const ADMIN_ID = "management";

/** A refusal as the console shows it: the sentence, then what to do about it as sentences of their own, so the two
 * are never the same words twice (`plain.ts`). */
function refuse(message: string): Planned {
  return { ok: false, error: plainError(message), hints: plainHints(hintsIn(message)) };
}

/** The whole-result fold of one step: the command's own document, and whether it counts as having worked. A read
 * that ran and found something wrong (doctor's failing check, an unhealthy service) still answered: exit 1 with a
 * document is a result. A change worked only on exit 0. */
function single(mode: "read" | "op", shape: (doc: Record<string, unknown>) => Record<string, unknown> = (d) => d) {
  return (answers: readonly StepAnswer[]): Outcome => {
    const answer = answers[0]!;
    if (answer.doc === null) return { ok: false, result: { ok: false, error: answer.error ?? "the command printed no document" } };
    const worked = mode === "read" ? (answer.code === 0 || answer.code === 1) && !isRefusal(answer) : answer.code === 0 && answer.doc.ok !== false;
    return { ok: worked, result: worked ? shape(answer.doc) : answer.doc };
  };
}

/** A read's document that is only a refusal: `ok: false` and an `error`, with nothing found beside them. */
function isRefusal(answer: StepAnswer): boolean {
  const doc = answer.doc!;
  if (doc.ok !== false || typeof doc.error !== "string") return false;
  return !("checks" in doc) && !("schedules" in doc) && !("products" in doc) && !("services" in doc);
}

function installedProduct(box: Box, word: unknown, forWhat: string): Installed | Planned {
  if (typeof word !== "string" || word.trim() === "") return refuse(`${forWhat}: a product is required.\n  → one of: ${installedIds(box).join(", ") || "(none installed)"}`);
  const id = operableProductId(word.trim());
  const found = id === null ? undefined : box.installed.find((p) => p.manifest.id === id);
  if (found === undefined) {
    return refuse(`${forWhat}: ${JSON.stringify(word.slice(0, 60))} is not a product installed on this box.\n  → one of: ${installedIds(box).join(", ") || "(none installed)"}`);
  }
  return found;
}

function isPlanned(x: Installed | Planned): x is Planned {
  return "ok" in x;
}

export function installedIds(box: Box): string[] {
  return box.installed.map((p) => p.manifest.id);
}

/** A word that may ride argv: text with no control character that cannot be read as a flag. */
function argvSafe(word: string): boolean {
  return word !== "" && !word.startsWith("-") && !/[\u0000-\u001f\u007f]/.test(word);
}

/** A value that may be written to a `.env` line: one line, not blank. */
function valueProblem(value: unknown): string | null {
  if (typeof value !== "string") return "a value is text";
  if (value.trim() === "") return "a value cannot be blank (unset the key instead)";
  if (/[\r\n\u0000]/.test(value)) return "a value is one line";
  if (value.length > 16_384) return "a value is at most 16 KB";
  return null;
}

/** The fields a request may carry: any other name is refused, so a typo is never silently dropped. */
function unknownField(params: Record<string, unknown>, allowed: readonly string[], op: string): Planned | null {
  const extra = Object.keys(params).filter((k) => !allowed.includes(k));
  return extra.length === 0 ? null : refuse(`${op}: unknown parameter ${extra.map((k) => JSON.stringify(k.slice(0, 40))).join(", ")}. It takes: ${allowed.join(", ") || "nothing"}.`);
}

/** `status` for the whole box is one shape whatever is installed: `products`, one entry each. With one product the
 * command prints that product's report alone, so it is wrapped. */
function statusShape(box: Box) {
  return (doc: Record<string, unknown>): Record<string, unknown> => {
    if (Array.isArray(doc.products)) return doc;
    const only = box.installed[0]?.manifest.id;
    return { v: doc.v, ok: doc.ok !== false, products: [{ product: only ?? null, ...doc }] };
  };
}

/** The fields of a `config list` key that are names and states. `value` is not among them, and nothing added to that
 * document later reaches the web until it is named here. */
const CONFIG_KEY_FIELDS = ["key", "kind", "secret", "state", "set", "duplicate", "suite", "settable", "refusal", "required", "shape", "shapeHint", "about", "retired"] as const;

function configShape(product: Installed) {
  return (doc: Record<string, unknown>): Record<string, unknown> => {
    const keys = Array.isArray(doc.keys) ? (doc.keys as Array<Record<string, unknown>>) : [];
    return {
      v: doc.v,
      ok: true,
      product: product.manifest.id,
      keys: keys.map((row) => {
        const out: Record<string, unknown> = {};
        for (const field of CONFIG_KEY_FIELDS) if (row[field] !== undefined) out[field] = row[field];
        const key = typeof row.key === "string" ? row.key : "";
        // Whether the web may change it: the CLI's own answer, less the keys that stay on the box.
        out.web = row.settable === true && webSettable(product.manifest, key);
        return out;
      }),
    };
  };
}

/** The five time fields of a cron line, or null: the rest of the line is a command, which is not the web's to read. */
function cronFields(line: unknown): string | null {
  if (typeof line !== "string") return null;
  const fields = line.trim().split(/\s+/).slice(0, 5);
  return fields.length === 5 && fields.every((f) => /^[0-9*/,-]+$/.test(f)) ? fields.join(" ") : null;
}

/** One product's off-site destination as `foxden backup offsite` says it: whether it is the typed one, and the
 * remote's provider and bucket. Never a key, and nothing at all of a destination that is not the plain form. */
function destinationOf(offsite: Record<string, unknown> | null, id: string): Record<string, unknown> | null {
  const rows = Array.isArray(offsite?.products) ? (offsite.products as Array<Record<string, unknown>>) : [];
  const row = rows.find((r) => r.id === id);
  if (!row || row.state === "none" || (row.state !== "managed" && row.state !== "own")) return null;
  return { managed: row.state === "managed", provider: typeof row.provider === "string" ? row.provider : null, bucket: typeof row.bucket === "string" ? row.bucket : null };
}

/** The typed destination of the box, without its keys, or null when none is set. */
function offsiteOf(offsite: Record<string, unknown> | null): Record<string, unknown> | null {
  const remote = offsite?.configured === true && offsite.remote && typeof offsite.remote === "object" ? (offsite.remote as Record<string, unknown>) : null;
  if (remote === null) return null;
  const word = (v: unknown): string | null => (typeof v === "string" ? v : null);
  return { provider: word(remote.provider), bucket: word(remote.bucket), prefix: word(remote.prefix), endpoint: word(remote.endpoint), region: word(remote.region) };
}

function backupsFold(products: readonly Installed[], now: () => number) {
  return (answers: readonly StepAnswer[]): Outcome => {
    const seen = answers.find((a) => a.label === "offsite");
    const offsite = seen?.doc && seen.doc.ok !== false ? seen.doc : null;
    return {
    ok: true,
    result: {
      ok: true,
      offsite: offsiteOf(offsite),
      products: products.map((p, i) => {
        const answer = answers[i];
        const base = { product: p.manifest.id, name: p.manifest.name };
        if (!answer || answer.doc === null) return { ...base, ok: false, error: answer?.error ?? "not read" };
        const doc = answer.doc;
        if (!Array.isArray(doc.schedules)) return { ...base, ok: false, error: firstLine(doc.error) };
        const latest = doc.latest && typeof doc.latest === "object" ? (doc.latest as Record<string, unknown>) : null;
        const mtimeMs = typeof latest?.mtimeMs === "number" ? latest.mtimeMs : null;
        const configured = typeof doc.offsiteRemote === "string" && doc.offsiteRemote !== "";
        // What the backup script last said of its copy counts for the newest backup only when both are one run.
        const copy = doc.offsiteCopy && typeof doc.offsiteCopy === "object" ? (doc.offsiteCopy as Record<string, unknown>) : null;
        const ofLatest = copy !== null && typeof latest?.stamp === "string" && copy.stamp === latest.stamp;
        return {
          ...base,
          // The command's own verdict: scheduled exactly once.
          ok: doc.ok === true,
          scheduled: doc.scheduled === true,
          scheduleCount: doc.schedules.length,
          cron: cronFields(doc.cronLine),
          expectedCron: typeof doc.expectedCron === "string" ? doc.expectedCron : null,
          latest:
            latest === null
              ? null
              : {
                  name: typeof latest.name === "string" ? latest.name : null,
                  at: mtimeMs === null ? null : new Date(mtimeMs).toISOString(),
                  ageHours: mtimeMs === null ? null : Math.max(0, Math.round((now() - mtimeMs) / 360_000) / 10),
                  // Every file of that backup together (a dump and the archive written beside it), and how many.
                  bytes: typeof latest.bytes === "number" ? latest.bytes : null,
                  files: typeof latest.files === "number" ? latest.files : 1,
                },
          encrypted: typeof doc.passphraseFile === "string" && doc.passphraseFile !== "",
          // A destination is set. Whether the newest backup is in it is `copied`.
          offsite: configured,
          // True only when the backup script recorded that the newest backup reached the destination; false when a
          // destination is set and it did not (no copy made yet, or the copy failed); null with no destination.
          copied: !configured ? null : latest !== null && ofLatest && copy!.ok === true,
          copyError: configured && ofLatest && copy!.ok === false ? `The copy failed: ${typeof copy!.reason === "string" ? copy!.reason : "the storage did not accept the copy"}.` : null,
          destination: destinationOf(offsite, p.manifest.id),
        };
      }),
    },
    };
  };
}

function firstLine(text: unknown): string {
  return typeof text === "string" ? (text.split("\n")[0] ?? "") : "the command refused";
}

function updatesFold(products: readonly Installed[]) {
  return (answers: readonly StepAnswer[]): Outcome => ({
    ok: true,
    result: {
      ok: true,
      products: products.map((p) => {
        const base = { product: p.manifest.id, name: p.manifest.name };
        if (p.manifest.updater === undefined) return { ...base, updater: false, running: null, latest: null, newer: false, auto: null, last: null };
        const build = answers.find((a) => a.label === `build:${p.manifest.id}`);
        const auto = answers.find((a) => a.label === `auto:${p.manifest.id}`);
        const buildDoc = build?.doc && build.doc.ok !== false ? build.doc : null;
        const autoDoc = auto?.doc && auto.doc.ok !== false ? auto.doc : null;
        const running = typeof buildDoc?.current === "string" ? buildDoc.current : null;
        const latest = typeof buildDoc?.target === "string" ? buildDoc.target : null;
        const problem = buildDoc === null ? (build?.doc ? firstLine(build.doc.error) : (build?.error ?? "not read")) : null;
        return {
          ...base,
          updater: true,
          running,
          latest,
          newer: running !== null && latest !== null && running !== latest,
          auto: autoDoc === null ? null : autoDoc.setting === "on",
          // Arctic's switch is its admins' in Settings; the box only holds where it starts from.
          ...(autoDoc?.seedOnly === true ? { autoSetInApp: true } : {}),
          last: autoDoc?.last ?? null,
          ...(problem !== null ? { error: problem } : {}),
        };
      }),
    },
  });
}

const ADMIN_EMAIL_SHAPE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** The two answers `init` asks every time and this box already holds: its domain and its administrator's address.
 * They are the box's own, read from its files, and go to `init` on stdin as an env file, never in argv. */
function boxAnswers(box: Box): { stdin: string } | { error: string } {
  if (!box.installed.some((p) => p.manifest.id === ADMIN_ID)) {
    return { error: "this server has no Admin, and a product added from the console is connected to it" };
  }
  const bases = [...new Set(box.installed.map(currentBase).filter((b): b is string => b !== null))];
  if (bases.length !== 1 || !DOMAIN_SHAPE.test(bases[0]!)) {
    return { error: bases.length === 0 ? "the products on this server name no domain to put it on" : `the products on this server are on more than one domain (${bases.slice(0, 4).join(", ")}), so there is no one address to put it on` };
  }
  const email = (box.adminEmail ?? "").trim();
  if (!ADMIN_EMAIL_SHAPE.test(email)) {
    return { error: "this server no longer holds the email address it was set up with, which a new product starts from" };
  }
  const envVar = (id: string): string => STEPS.find((s) => s.id === id)!.envVar;
  return { stdin: `${envVar("domain")}=${bases[0]}\n${envVar("adminEmail")}=${email}\n` };
}

/** The products `init` installs that are not on this box. Admin is not one: a box with no Admin is set up with the CLI. */
function addable(box: Box): string[] {
  const here = new Set(installedIds(box));
  return INSTALLABLE_IDS.filter((id) => id !== ADMIN_ID && !here.has(id));
}

/** `init`'s selection for adding one product: it and Admin, because `init` pairs the products of one run. */
const withAdmin = (id: string): string => `${id},${ADMIN_ID}`;

/** What a shared fact is, in the words a person knows it by: what a product that lacks one is said to need. */
const FACT_WORDS: Readonly<Record<string, string>> = {
  GOOGLE_CLIENT_ID: "the Google client",
  GOOGLE_CLIENT_SECRET: "the Google client",
  ENTRA_CLIENT_ID: "the Microsoft client",
  ENTRA_CLIENT_SECRET: "the Microsoft client",
  ENTRA_ALLOWED_TENANTS: "the Microsoft client",
  RESEND_API_KEY: "the email sender",
  EMAIL_FROM: "the email sender",
  ANTHROPIC_API_KEY: "an AI key",
  ORG_NAME: "the company's name",
};

const listed = (words: readonly string[]): string => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** What `init` said when it refused, as running text: no hint line, no command name, not the line that only says
 * nothing was written. */
function initSaid(doc: Record<string, unknown>): string {
  const said = typeof doc.error === "string" ? doc.error : "the installer refused";
  return plainError(said.split("\n").filter((l) => !/^\s*Nothing has been written\.?\s*$/.test(l)).join("\n"));
}

/**
 * Why `init` would not install `name` here, as one sentence about that product and a word for the kind of reason.
 * The answers it lacks are named by id in `missing`, and the shared facts that would answer them in `facts`
 * (`suite-set`), so the console can ask for exactly those; the sentence itself carries no id. `init`'s own words
 * for a server that is too small name whichever product it judged last, an installed one as often as not, so that
 * sentence is written here, about the product being added.
 */
function initRefusal(answer: StepAnswer | undefined, name: string): { why: string; reason: string; missing?: string[]; facts?: string[] } {
  const doc = answer?.doc ?? null;
  if (doc === null) return { why: `Whether ${name} can be added here could not be checked.`, reason: "unknown" };
  const missing = Array.isArray(doc.missing) ? (doc.missing as Array<Record<string, unknown>>).map((m) => String(m.id)) : [];
  if (missing.length > 0) {
    const facts = missing.flatMap((id) => (STEP_SUITE_FACT[id] === undefined ? [] : [STEP_SUITE_FACT[id] as string]));
    const why =
      facts.length === missing.length
        ? `${name} needs ${listed([...new Set(facts.map((f) => FACT_WORDS[f] ?? "a shared setting"))])} set up on this server first.`
        : `${name} cannot be added from here yet: installing it asks a question that is answered on the server itself.`;
    return { why, reason: "answers", missing, ...(facts.length > 0 ? { facts } : {}) };
  }
  const said = typeof doc.error === "string" ? doc.error : "";
  if (doc.phase === "sizing" && said.includes("too small")) {
    // The two numbers `init` compared, where it gave them: what the server has, and what everything on it would need.
    const sizes = /this box: (.+?)\. (?:It needs|All \d+ need) at least (.+?)\.(?:\n|$)/.exec(said);
    const plainSizes = (text: string): string => text.split(" · ").join(", ");
    const numbers = sizes === null ? "" : `: it has ${plainSizes(sizes[1]!)}, and with ${name} it would need at least ${plainSizes(sizes[2]!)}`;
    return { why: `This server is too small to run ${name} beside what is already on it${numbers}.`, reason: "sizing" };
  }
  return { why: `${name} cannot be added right now: ${initSaid(doc)}`, reason: typeof doc.phase === "string" ? doc.phase : "refused" };
}

/** Each product that could be added, and whether `init` would install it here: the same checks the install makes
 * (room on the box, the answers it needs, the name resolving), run as a dry run that writes nothing. */
function planInstallable(box: Box): Planned {
  const candidates = addable(box);
  const answers = boxAnswers(box);
  const name = (id: string): string => loadManifest(id).name;
  if ("error" in answers) {
    return {
      ok: true,
      plan: {
        steps: [],
        stopOnFailure: false,
        fold: () => ({ ok: true, result: { ok: true, products: candidates.map((id) => ({ product: id, name: name(id), fits: false, why: `${name(id)} cannot be added: ${answers.error}.`, reason: "box" })) } }),
        logged: {},
        secrets: [],
      },
    };
  }
  return {
    ok: true,
    plan: {
      // Offline and with no public-IP lookup: a page that only asks "could I" must not reach the registry for each.
      steps: candidates.map((id) => ({
        label: id,
        argv: ["init", "--products", withAdmin(id), "--dry-run", "--offline", "--no-ip-lookup", "--env-file", "-"],
        stdin: answers.stdin,
        timeoutMs: READ_TIMEOUT_MS,
      })),
      stopOnFailure: false,
      fold: (got) => ({
        ok: true,
        result: {
          ok: true,
          products: candidates.map((id) => {
            const answer = got.find((a) => a.label === id);
            const fits = answer?.code === 0 && answer.doc !== null && answer.doc.ok !== false;
            return { product: id, name: name(id), fits, ...(fits ? {} : initRefusal(answer, name(id))) };
          }),
        },
      }),
      logged: {},
      secrets: [],
    },
  };
}

/** The redirect addresses to register at Google and Microsoft, per installed product, as `foxden settings domain` lists them. */
function redirectsShape(only: Installed | null) {
  return (doc: Record<string, unknown>): Record<string, unknown> => {
    const rows = Array.isArray(doc.products) ? (doc.products as Array<Record<string, unknown>>) : [];
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((u): u is string => typeof u === "string") : []);
    return {
      v: doc.v,
      ok: true,
      products: rows
        .filter((r) => only === null || r.id === only.manifest.id)
        .map((r) => {
          const redirects = r.redirects && typeof r.redirects === "object" ? (r.redirects as Record<string, unknown>) : {};
          return { product: r.id, name: r.name, google: list(redirects.google), microsoft: list(redirects.microsoft) };
        }),
    };
  };
}

/** The plan for `GET /v1/read/<name>`. `product` is the query's, absent for the whole box. */
export function planRead(name: string, product: string | undefined, box: Box, now: () => number = Date.now): Planned | null {
  if (!(READS as readonly string[]).includes(name)) return null;
  const read = name as ReadName;
  // The one read about products that are NOT installed: it takes none.
  if (read === "installable") return product === undefined ? planInstallable(box) : refuse("installable: it lists every product that could be added; it takes no product.");
  let one: Installed | null = null;
  if (product !== undefined) {
    const found = installedProduct(box, product, read);
    if (isPlanned(found)) return found;
    one = found;
  }
  const scoped = one === null ? [] : ["--product", one.manifest.id];
  const plain = (argv: string[], timeoutMs = READ_TIMEOUT_MS, shape?: (doc: Record<string, unknown>) => Record<string, unknown>): Planned => ({
    ok: true,
    plan: { steps: [{ label: read, argv, timeoutMs }], stopOnFailure: true, fold: single("read", shape), logged: one ? { product: one.manifest.id } : {}, secrets: [] },
  });
  const each = one === null ? box.installed : [one];
  switch (read) {
    case "status":
      return plain(["status", ...scoped], READ_TIMEOUT_MS, one === null ? statusShape(box) : undefined);
    case "doctor":
      return plain(["doctor", ...scoped], DOCTOR_TIMEOUT_MS);
    case "suite":
      return product === undefined ? plain(["suite"]) : refuse("suite: the shared facts are the box's; it takes no product.");
    case "links":
      return product === undefined ? plain(["link"]) : refuse("links: the links are the box's; it takes no product.");
    case "services":
      return plain(["services", ...scoped]);
    case "config":
      if (one === null) return refuse(`config: a product is required.\n  → one of: ${installedIds(box).join(", ") || "(none installed)"}`);
      return plain(["config", "list", ...scoped], READ_TIMEOUT_MS, configShape(one));
    case "redirects":
      return plain(["domain"], READ_TIMEOUT_MS, redirectsShape(one));
    case "backups":
      return {
        ok: true,
        plan: {
          // The products first, in order (the fold reads them by position), then the box's off-site destination.
          steps: [
            ...each.map((p) => ({ label: `backups:${p.manifest.id}`, argv: ["backup", "--schedule", "--product", p.manifest.id], timeoutMs: READ_TIMEOUT_MS })),
            { label: "offsite", argv: ["backup", "offsite"], timeoutMs: READ_TIMEOUT_MS },
          ],
          stopOnFailure: false,
          fold: backupsFold(each, now),
          logged: one ? { product: one.manifest.id } : {},
          secrets: [],
        },
      };
    case "updates":
      return {
        ok: true,
        plan: {
          steps: each
            .filter((p) => p.manifest.updater !== undefined)
            .flatMap((p) => [
              { label: `build:${p.manifest.id}`, argv: ["update", "--dry-run", "--product", p.manifest.id], timeoutMs: READ_TIMEOUT_MS },
              { label: `auto:${p.manifest.id}`, argv: ["update", "--auto", "status", "--product", p.manifest.id], timeoutMs: READ_TIMEOUT_MS },
            ]),
          stopOnFailure: false,
          fold: updatesFold(each),
          logged: one ? { product: one.manifest.id } : {},
          secrets: [],
        },
      };
  }
}

function one(label: string, argv: string[], timeoutMs: number, logged: Record<string, unknown>, stdin?: string, secrets: string[] = []): Planned {
  return {
    ok: true,
    plan: { steps: [{ label, argv, timeoutMs, ...(stdin !== undefined ? { stdin } : {}) }], stopOnFailure: true, fold: single("op"), logged, secrets },
  };
}

/** Every step's own document, in order, and whether all of them worked. */
function stepsFold(answers: readonly StepAnswer[]): Outcome {
  const steps = answers.map((a) => ({ step: a.label, ok: a.code === 0 && a.doc?.ok !== false, result: a.doc ?? { ok: false, error: a.error ?? "the command printed no document" } }));
  const ok = steps.length > 0 && steps.every((s) => s.ok);
  const stopped = steps.find((s) => !s.ok);
  const why = stopped && typeof stopped.result.error === "string" ? stopped.result.error : null;
  return { ok, result: { ok, steps, ...(why !== null ? { error: why } : {}) } };
}

function suiteSet(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["values", "force"], "suite-set");
  if (extra) return extra;
  const values = params.values;
  if (values === null || typeof values !== "object" || Array.isArray(values) || Object.keys(values).length === 0) {
    return refuse(`suite-set: \`values\` is an object of shared fact to value, with at least one.\n  → ${SUITE_PROJECTED_KEYS.join(", ")}`);
  }
  if (params.force !== undefined && typeof params.force !== "boolean") return refuse("suite-set: `force` is true or false.");
  const entries = Object.entries(values as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (!(SUITE_PROJECTED_KEYS as readonly string[]).includes(key)) {
      return refuse(`suite-set: ${JSON.stringify(key.slice(0, 60))} is not a shared fact.\n  → ${SUITE_PROJECTED_KEYS.join(", ")}`);
    }
    const no = webRefusal(null, key, `foxden settings set ${key}`);
    if (no !== null) return refuse(`suite-set: ${no}`);
    const problem = valueProblem(value);
    if (problem !== null) return refuse(`suite-set: ${key}: ${problem}.`);
    const runs = webValueRefusal(key, value as string, `foxden settings set ${key}`);
    if (runs !== null) return refuse(`suite-set: ${runs}`);
    // The judgement `foxden settings set` makes, for every product that would be handed it.
    for (const p of box.installed) {
      const own = suiteFactKeyFor(p.manifest.id as AppId, key as SuiteFactKey);
      const why = contractKeys(p.manifest).has(own) ? valueRefusal(p.manifest, own, value as string) : null;
      if (why !== null) return refuse(`suite-set: ${p.manifest.name}: ${why}`);
    }
  }
  const force = params.force === true;
  return one(
    "suite-set",
    ["suite", "set", "--values-stdin", ...(force ? ["--force"] : [])],
    CHANGE_TIMEOUT_MS,
    { keys: entries.map(([k]) => k), ...(force ? { force: true } : {}) },
    JSON.stringify(Object.fromEntries(entries)),
    entries.map(([, v]) => v as string),
  );
}

function emailSet(params: Record<string, unknown>): Planned {
  const extra = unknownField(params, ["apiKey", "from"], "email-set");
  if (extra) return extra;
  const { apiKey, from } = params;
  if (apiKey === undefined && from === undefined) return refuse("email-set: give the Resend key (`apiKey`), the address to send from (`from`), or both.");
  if (from !== undefined && (typeof from !== "string" || sendingDomain(from) === null || !argvSafe(from.trim()))) {
    return refuse("email-set: `from` is an email address, e.g. hello@example.com or Acme <hello@example.com>.");
  }
  if (apiKey !== undefined && (typeof apiKey !== "string" || !RESEND_KEY.test(apiKey.trim()))) {
    return refuse("email-set: `apiKey` does not look like a Resend API key (it starts with re_).");
  }
  const sender = typeof from === "string" ? from.trim() : undefined;
  const key = typeof apiKey === "string" ? apiKey.trim() : undefined;
  return one(
    "email-set",
    ["email", "set", ...(sender !== undefined ? ["--from", sender] : []), ...(key !== undefined ? ["--resend-key-stdin"] : [])],
    CHANGE_TIMEOUT_MS,
    { ...(sender !== undefined ? { from: sender } : {}), ...(key !== undefined ? { apiKey: "(given)" } : {}) },
    key,
    key !== undefined ? [key] : [],
  );
}

function domainSet(params: Record<string, unknown>): Planned {
  const extra = unknownField(params, ["domain"], "domain-set");
  if (extra) return extra;
  const domain = typeof params.domain === "string" ? params.domain.trim().toLowerCase() : "";
  const problem = validateDomain(domain) ?? (DOMAIN_SHAPE.test(domain) ? null : "a domain is letters, digits, hyphens and dots (e.g. example.com)");
  if (problem !== null) return refuse(`domain-set: ${problem}.`);
  return one("domain-set", ["domain", "set", domain], CHANGE_TIMEOUT_MS, { domain });
}

function linkSet(params: Record<string, unknown>): Planned {
  const extra = unknownField(params, ["only", "force"], "link-set");
  if (extra) return extra;
  if (params.force !== undefined && typeof params.force !== "boolean") return refuse("link-set: `force` is true or false.");
  const only = params.only;
  const known = LINKS.map((l) => l.id);
  if (only !== undefined && (!Array.isArray(only) || only.length === 0 || only.some((id) => typeof id !== "string" || !known.includes(id)))) {
    return refuse(`link-set: \`only\` is a list of links.\n  → ${known.join(", ")}`);
  }
  const force = params.force === true;
  const names = only as string[] | undefined;
  return one(
    "link-set",
    ["link", "set", ...(force ? ["--force"] : []), ...(names ? ["--only", names.join(",")] : [])],
    CHANGE_TIMEOUT_MS,
    { ...(names ? { only: names } : {}), ...(force ? { force: true } : {}) },
  );
}

function configKey(params: Record<string, unknown>, box: Box, op: "config-set" | "config-unset"): { product: Installed; key: string } | Planned {
  const product = installedProduct(box, params.product, op);
  if (isPlanned(product)) return product;
  const key = params.key;
  if (typeof key !== "string" || !KEY_SHAPE.test(key)) return refuse(`${op}: \`key\` is a SCREAMING_SNAKE_CASE name.`);
  const verb = op === "config-set" ? "set" : "unset";
  const no = webRefusal(product.manifest, key, `foxden settings ${verb} ${key} --product ${product.manifest.id}`);
  if (no !== null) return refuse(`${op}: ${no}`);
  return { product, key };
}

function configSet(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product", "key", "value"], "config-set");
  if (extra) return extra;
  const target = configKey(params, box, "config-set");
  if ("ok" in target) return target;
  const { product, key } = target;
  // The CLI's own judgement of the key, said before anything runs: a generated secret, a pinned value, a key the
  // product does not read.
  const why = setRefusal(product.manifest, key, undefined, product.env.has(key));
  if (why !== null) return refuse(`config-set: ${why}`);
  const problem = valueProblem(params.value);
  if (problem !== null) return refuse(`config-set: ${key}: ${problem}.`);
  const value = params.value as string;
  const runs = webValueRefusal(key, value, `foxden settings set ${key} --product ${product.manifest.id}`);
  if (runs !== null) return refuse(`config-set: ${runs}`);
  const shape = valueRefusal(product.manifest, key, value);
  if (shape !== null) return refuse(`config-set: ${shape}`);
  // Always on stdin, secret or not: one path, and no value in a process list.
  return one(
    "config-set",
    ["config", "set", key, "--stdin", "--product", product.manifest.id],
    CHANGE_TIMEOUT_MS,
    { product: product.manifest.id, key, secret: classify(product.manifest, key).secret },
    value,
    [value],
  );
}

function configUnset(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product", "key"], "config-unset");
  if (extra) return extra;
  const target = configKey(params, box, "config-unset");
  if ("ok" in target) return target;
  const { product, key } = target;
  const why = unsetRefusal(product.manifest, key);
  if (why !== null) return refuse(`config-unset: ${why}`);
  return one("config-unset", ["config", "unset", key, "--product", product.manifest.id], CHANGE_TIMEOUT_MS, { product: product.manifest.id, key });
}

function restart(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product"], "restart");
  if (extra) return extra;
  const product = installedProduct(box, params.product, "restart");
  if (isPlanned(product)) return product;
  return one("restart", ["restart", "--product", product.manifest.id], CHANGE_TIMEOUT_MS, { product: product.manifest.id });
}

/** `product` as one installed product, or the word `all`. */
function productOrAll(params: Record<string, unknown>, box: Box, op: string): Installed | "all" | Planned {
  if (params.product === "all") {
    return box.installed.length > 0 ? "all" : refuse(`${op}: nothing is installed on this box.`);
  }
  return installedProduct(box, params.product, op);
}

function noUpdater(op: string, product: Installed): Planned {
  return refuse(`${op}: ${product.manifest.name} ships no updater on this box, so foxden cannot update it; it is updated by its own deploy.`);
}

function update(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product"], "update");
  if (extra) return extra;
  const product = productOrAll(params, box, "update");
  if (product === "all") {
    // `--no-self`: the binary is not replaced from the web, so the products are updated from this one, as
    // `foxden update <id>` always does.
    return one("update", ["update", "--all", "--no-self"], UPDATE_TIMEOUT_MS * Math.max(1, box.installed.length), { product: "all" });
  }
  if (isPlanned(product)) return product;
  if (product.manifest.updater === undefined) return noUpdater("update", product);
  return one("update", ["update", "--product", product.manifest.id], UPDATE_TIMEOUT_MS, { product: product.manifest.id });
}

function updateAuto(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product", "on"], "update-auto");
  if (extra) return extra;
  if (typeof params.on !== "boolean") return refuse("update-auto: `on` is true or false.");
  const word = params.on ? "on" : "off";
  const product = productOrAll(params, box, "update-auto");
  if (product === "all") return one("update-auto", ["update", "--all", "--auto", word], CHANGE_TIMEOUT_MS, { product: "all", on: params.on });
  if (isPlanned(product)) return product;
  if (product.manifest.updater === undefined) return noUpdater("update-auto", product);
  return one("update-auto", ["update", "--auto", word, "--product", product.manifest.id], CHANGE_TIMEOUT_MS, { product: product.manifest.id, on: params.on });
}

function backupRun(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product"], "backup-run");
  if (extra) return extra;
  const product = productOrAll(params, box, "backup-run");
  if (product !== "all") {
    if (isPlanned(product)) return product;
    return one("backup-run", ["backup", "--now", "--product", product.manifest.id], BACKUP_TIMEOUT_MS, { product: product.manifest.id });
  }
  const products = box.installed;
  return {
    ok: true,
    plan: {
      // One after another: two backups at once fight for the same disk, and one failing must not stop the rest.
      steps: products.map((p) => ({ label: p.manifest.id, argv: ["backup", "--now", "--product", p.manifest.id], timeoutMs: BACKUP_TIMEOUT_MS })),
      stopOnFailure: false,
      fold: (answers) => {
        const rows: Array<Record<string, unknown>> = answers.map((a) => ({ product: a.label, ...(a.doc ?? { ok: false, error: a.error ?? "the command printed no document" }), ok: a.code === 0 && a.doc?.ok !== false }));
        const ok = rows.length > 0 && rows.every((r) => r.ok);
        // Each product that failed, by name and in its own words: the job's one `error`.
        const failed = rows.filter((r) => !r.ok).map((r) => `${products.find((p) => p.manifest.id === r.product)?.manifest.name ?? r.product}: ${typeof r.error === "string" ? plainError(r.error) : "the backup did not finish"}`);
        return { ok, result: { ok, products: rows, ...(failed.length > 0 ? { error: failed.join(" ") } : {}) } };
      },
      logged: { product: "all" },
      secrets: [],
    },
  };
}

/** Hand a product's people to Admin: the two keys the Setup page's fix names, then the restart that reads them. */
function peopleToAdmin(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product"], "people-to-admin");
  if (extra) return extra;
  const product = installedProduct(box, params.product, "people-to-admin");
  if (isPlanned(product)) return product;
  const { manifest, env } = product;
  const id = manifest.id;
  if (id === ADMIN_ID) return refuse("people-to-admin: Admin is where people are managed; there is nothing to hand over.");
  const key = peopleKeyOf(manifest);
  if (key === null) return refuse(`people-to-admin: ${manifest.name} has no setting for who manages its people.`);
  const held = Object.fromEntries([...env].map(([k, v]) => [k, effectiveValue(v)]));
  // The product refuses to start in this mode without Admin connected, so that is said before it is set.
  const gaps = adminConnectionGaps(held, ["CODEFOX_AUTH_ISSUER", "CODEFOX_AUTH_FEED_SECRET"]);
  if (gaps.length > 0) {
    return refuse(`people-to-admin: ${manifest.name} is not connected to Admin yet (${gaps.join(", ")} not set), and it refuses to start with its people in Admin until it is.\n  → connect the products on this server to each other first`);
  }
  // As `peopleFor` at install: enforce wherever the product reads it, or Admin's switch ends nothing there.
  const enforce = declaresKey(manifest, "ACCESS_ENFORCEMENT");
  if (held[key] === "admin" && (!enforce || held.ACCESS_ENFORCEMENT === "enforce")) {
    return refuse(`people-to-admin: ${manifest.name}'s people are already managed in Admin.`);
  }
  const set = (name: string, value: string): Step => ({ label: `set ${name}`, argv: ["config", "set", name, "--stdin", "--product", id], stdin: value, timeoutMs: CHANGE_TIMEOUT_MS });
  return {
    ok: true,
    plan: {
      steps: [set(key, "admin"), ...(enforce ? [set("ACCESS_ENFORCEMENT", "enforce")] : []), { label: "restart", argv: ["restart", "--product", id], timeoutMs: CHANGE_TIMEOUT_MS }],
      stopOnFailure: true,
      fold: stepsFold,
      logged: { product: id, keys: [key, ...(enforce ? ["ACCESS_ENFORCEMENT"] : [])] },
      secrets: [],
    },
  };
}

/** The three keys a product's captcha reads: all set or all empty, which its env schema enforces at boot. */
const CAPTCHA_KEYS = ["CAPTCHA_PROVIDER", "CAPTCHA_SITE_KEY", "CAPTCHA_SECRET"] as const;
const CAPTCHA_KEY_SHAPE = /^[A-Za-z0-9_.-]{1,200}$/;

/** A product whose contract carries the captcha keys, or a refusal. */
function captchaProduct(params: Record<string, unknown>, box: Box, op: "captcha-set" | "captcha-clear"): Installed | Planned {
  const product = installedProduct(box, params.product, op);
  if (isPlanned(product)) return product;
  if (!CAPTCHA_KEYS.every((key) => declaresKey(product.manifest, key))) return refuse(`${op}: ${product.manifest.name} has no captcha settings.`);
  return product;
}

/** `config import -`, then a restart: the three keys are judged together and written together, so the product never
 * restarts holding some of them (it refuses to start that way). The values go on stdin; the secret never in argv. */
function captchaPlan(op: "captcha-set" | "captcha-clear", product: Installed, lines: string, secrets: string[], logged: Record<string, unknown>): Planned {
  const id = product.manifest.id;
  return {
    ok: true,
    plan: {
      steps: [
        { label: "save the keys", argv: ["config", "import", "-", "--product", id], stdin: lines, timeoutMs: CHANGE_TIMEOUT_MS },
        { label: "restart", argv: ["restart", "--product", id], timeoutMs: CHANGE_TIMEOUT_MS },
      ],
      stopOnFailure: true,
      fold: stepsFold,
      logged: { product: id, ...logged },
      secrets,
    },
  };
}

/** A product's captcha provider and keys, from typed fields, then a restart to use them. */
function captchaSet(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product", "provider", "siteKey", "secret"], "captcha-set");
  if (extra) return extra;
  const product = captchaProduct(params, box, "captcha-set");
  if (isPlanned(product)) return product;
  const { provider, siteKey, secret } = params;
  if (provider !== "turnstile" && provider !== "hcaptcha") return refuse("captcha-set: `provider` is turnstile or hcaptcha.");
  if (typeof siteKey !== "string" || !CAPTCHA_KEY_SHAPE.test(siteKey)) return refuse("captcha-set: `siteKey` is one line of letters, digits, dots, dashes and underscores.");
  if (typeof secret !== "string" || !CAPTCHA_KEY_SHAPE.test(secret)) return refuse("captcha-set: `secret` is one line of letters, digits, dots, dashes and underscores.");
  const lines = `CAPTCHA_PROVIDER=${provider}\nCAPTCHA_SITE_KEY=${siteKey}\nCAPTCHA_SECRET=${secret}\n`;
  return captchaPlan("captcha-set", product, lines, [secret], { provider, keys: [...CAPTCHA_KEYS] });
}

/** Takes a product's captcha keys away (all three blank), then restarts it without them. */
function captchaClear(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product"], "captcha-clear");
  if (extra) return extra;
  const product = captchaProduct(params, box, "captcha-clear");
  if (isPlanned(product)) return product;
  return captchaPlan("captcha-clear", product, CAPTCHA_KEYS.map((key) => `${key}=`).join("\n") + "\n", [], { keys: [...CAPTCHA_KEYS] });
}

/** Where a copy of every backup goes, from typed fields: the one door to `BACKUP_RCLONE_REMOTE` from the web. The
 * destination's shape is judged here and again by the command; the key pair goes to it on stdin. */
function backupOffsiteSet(params: Record<string, unknown>): Planned {
  const extra = unknownField(params, ["provider", "bucket", "prefix", "endpoint", "region", "accessKeyId", "secretAccessKey", "force", "dryRun"], "backup-offsite-set");
  if (extra) return extra;
  for (const flag of ["force", "dryRun"]) {
    if (params[flag] !== undefined && typeof params[flag] !== "boolean") return refuse(`backup-offsite-set: \`${flag}\` is true or false.`);
  }
  const judged = offsiteTarget(params);
  if ("error" in judged) return refuse(`backup-offsite-set: ${judged.error}.`);
  const pair = offsiteKeys(params);
  if ("error" in pair) return refuse(`backup-offsite-set: ${pair.error}.`);
  const { target } = judged;
  const { keys } = pair;
  return one(
    "backup-offsite-set",
    [
      "backup",
      "offsite",
      "set",
      "--provider",
      target.provider,
      "--bucket",
      target.bucket,
      ...(target.prefix !== null ? ["--prefix", target.prefix] : []),
      ...(target.endpoint !== null ? ["--endpoint", target.endpoint] : []),
      ...(target.region !== null ? ["--region", target.region] : []),
      "--keys-stdin",
      ...(params.force === true ? ["--force"] : []),
      ...(params.dryRun === true ? ["--dry-run"] : []),
    ],
    CHANGE_TIMEOUT_MS,
    {
      provider: target.provider,
      bucket: target.bucket,
      prefix: target.prefix,
      endpoint: target.endpoint,
      region: target.region,
      keys: "(given)",
      ...(params.force === true ? { force: true } : {}),
      ...(params.dryRun === true ? { dryRun: true } : {}),
    },
    JSON.stringify(keys),
    [keys.secretAccessKey, keys.accessKeyId],
  );
}

function backupOffsiteClear(params: Record<string, unknown>): Planned {
  const extra = unknownField(params, [], "backup-offsite-clear");
  if (extra) return extra;
  return one("backup-offsite-clear", ["backup", "offsite", "clear"], CHANGE_TIMEOUT_MS, {});
}

/** What `init` says of a finished install, as far as it may leave the box: where each product is and whether it
 * answers. A password `init` made and a first-owner link both hold a secret; they are shown by the CLI on the box
 * and only said to exist here. */
function installResult(doc: Record<string, unknown>): Record<string, unknown> {
  const products = Array.isArray(doc.products) ? (doc.products as Array<Record<string, unknown>>) : [];
  const applied = Array.isArray(doc.applied) ? (doc.applied as Array<Record<string, unknown>>) : [];
  return {
    products: products.map((p) => {
      const signIn = p.signIn && typeof p.signIn === "object" ? (p.signIn as Record<string, unknown>) : {};
      return {
        id: p.id,
        name: p.name,
        url: p.url,
        healthy: p.healthy ?? null,
        tls: p.tls ?? null,
        ...(p.mailOff === true ? { mailOff: true } : {}),
        ...(p.botIdentityPending === true ? { botIdentityPending: true } : {}),
        signIn: {
          adminEmail: signIn.adminEmail ?? null,
          sso: signIn.sso ?? null,
          ...(signIn.emailLink === true ? { emailLink: true } : {}),
          ...(signIn.madePassword !== undefined || signIn.setupUrl !== undefined ? { shownOnTheBoxOnly: true } : {}),
        },
      };
    }),
    applied: applied.map((s) => ({ id: s.id, changed: s.changed === true })),
  };
}

/** Add one product to a box that already has Admin: `init` for it and Admin (which pairs them), then the links to
 * the other products, then what the box already has that a new product starts without: the mail key and sender the
 * others send with, and the off-site destination. */
function productAdd(params: Record<string, unknown>, box: Box): Planned {
  const extra = unknownField(params, ["product"], "product-add");
  if (extra) return extra;
  const word = params.product;
  const can = addable(box);
  const names = can.join(", ") || "(none)";
  if (typeof word !== "string" || word.trim() === "") return refuse(`product-add: a product is required.\n  → one of: ${names}`);
  const id = operableProductId(word.trim());
  if (id === null) return refuse(`product-add: ${JSON.stringify(word.slice(0, 60))} is not a product of the suite.\n  → one of: ${names}`);
  const name = loadManifest(id).name;
  if (installedIds(box).includes(id)) return refuse(`product-add: ${name} is already installed on this box.`);
  if (NOT_INSTALLABLE.includes(id)) return refuse(`product-add: foxden does not install ${name}; it only operates one that is already there.`);
  const answers = boxAnswers(box);
  if ("error" in answers) return refuse(`product-add: ${answers.error}.\n  → on the box: foxden install ${id},admin   asks for what is missing`);
  const steps: Step[] = [
    { label: "install", argv: ["init", "--products", withAdmin(id), "--env-file", "-"], stdin: answers.stdin, timeoutMs: INSTALL_TIMEOUT_MS },
    { label: "links", argv: ["link", "set"], timeoutMs: CHANGE_TIMEOUT_MS },
    // Only where there is something to hand over: a box that sends no mail yet has nothing for the new product.
    ...(heldMail(box.installed).key !== undefined ? [{ label: "email", argv: ["email", "sync"], timeoutMs: CHANGE_TIMEOUT_MS }] : []),
    ...(box.offsite === true ? [{ label: "offsite", argv: ["backup", "offsite", "sync"], timeoutMs: CHANGE_TIMEOUT_MS }] : []),
  ];
  return {
    ok: true,
    plan: {
      steps,
      // A failed install is not followed by wiring links to a product that is not there.
      stopOnFailure: true,
      fold: (got) => {
        const install = got.find((a) => a.label === "install");
        if (!install || install.doc === null || install.code !== 0 || install.doc.ok === false) {
          const refusal = initRefusal(install, name);
          const hints = Array.isArray(install?.doc?.hints) ? install.doc.hints : [];
          // A refusal before anything ran is the sentence the `installable` read gives; a failed install says what
          // the installer said.
          const before = refusal.reason === "answers" || refusal.reason === "sizing";
          const error = before ? refusal.why : `${name} was not installed: ${install?.doc ? initSaid(install.doc) : plainError(install?.error ?? "the installer gave no answer")}`;
          return { ok: false, result: { ok: false, error, hints, reason: refusal.reason, ...(refusal.missing ? { missing: refusal.missing } : {}), ...(refusal.facts ? { facts: refusal.facts } : {}) } };
        }
        const after = (label: string): Record<string, unknown> | null => {
          const a = got.find((x) => x.label === label);
          if (!a) return null;
          const ok = a.code === 0 && a.doc?.ok !== false;
          return { ok, ...(a.doc?.changed !== undefined ? { changed: a.doc.changed === true } : {}), ...(ok ? {} : { error: typeof a.doc?.error === "string" ? a.doc.error.split("\n")[0] : (a.error ?? "it did not run") }) };
        };
        const links = after("links");
        const email = after("email");
        const offsite = after("offsite");
        const ok = [links, email, offsite].every((step) => step === null || step.ok === true);
        return { ok, result: { ok, ...installResult(install.doc), links, email, offsite } };
      },
      logged: { product: id },
      secrets: [],
    },
  };
}

/** The plan for `POST /v1/ops/<op>`, or null for a name that is not an operation. */
export function planOp(name: string, params: unknown, box: Box): Planned | null {
  if (!(OPS as readonly string[]).includes(name)) return null;
  if (params === null || typeof params !== "object" || Array.isArray(params)) return refuse(`${name}: \`params\` is an object.`);
  const fields = params as Record<string, unknown>;
  switch (name as OpName) {
    case "suite-set":
      return suiteSet(fields, box);
    case "email-set":
      return emailSet(fields);
    case "domain-set":
      return domainSet(fields);
    case "link-set":
      return linkSet(fields);
    case "config-set":
      return configSet(fields, box);
    case "config-unset":
      return configUnset(fields, box);
    case "restart":
      return restart(fields, box);
    case "update":
      return update(fields, box);
    case "update-auto":
      return updateAuto(fields, box);
    case "backup-run":
      return backupRun(fields, box);
    case "people-to-admin":
      return peopleToAdmin(fields, box);
    case "backup-offsite-set":
      return backupOffsiteSet(fields);
    case "backup-offsite-clear":
      return backupOffsiteClear(fields);
    case "product-add":
      return productAdd(fields, box);
    case "captcha-set":
      return captchaSet(fields, box);
    case "captcha-clear":
      return captchaClear(fields, box);
  }
}
