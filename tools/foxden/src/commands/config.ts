/**
 * `foxden settings`: typed access to the `.env` contract (PRD §6.1).
 * On a terminal every missing piece is asked for (the value masked for a secret:
 * the one way to set one without a pipe); in a pipe or CI each is a flag or a
 * usage error, and a secret still demands --stdin.
 * The manifest is the type system: a key's kind decides what `set` may do:
 *   prompted / optional / unmanaged   → yours to set
 *   generated                         → init made it; it is not a value you type
 *   derived                           → computed from the domain / admin email: re-run init
 *   fixed                             → pinned by the manifest, the same on every box
 *   immutable                         → STACK_NAME; changing it orphans the data volume
 *   (not in the contract)             → refused: the product would ignore it (a suite origin: set CODEFOX_APEX,
 *                                       unless pairing already wrote the origin's own line, which is then yours)
 *   retired (shared env ledger)       → refused whatever the manifest says, naming the fate or new name;
 *                                       `unset` (or blanking it in `edit`) is still allowed: that is the fix
 *                                       (as it is for any key outside the contract: removing it breaks nothing)
 * `import` is `set` for a whole file, and `edit` is `import` with the file
 * opened in $EDITOR first: both judge EVERY key before a byte is written (§4.4,
 * preflight before mutate), and an already-matching value is "unchanged"
 * whatever its kind, so a round trip is a no-op (§4.3).
 * Three rules the four verbs share, each one a bug that happened:
 *   - `list` describes the CONTRACT, not the file. A key the product accepts
 *     and this box has never carried is a row, in state `absent`: otherwise
 *     the only answer to "what else could I set here?" is a `.env.example` in
 *     a repo the operator does not have.
 *   - blank is not a value. `KEY=` is a set-but-empty variable to Compose,
 *     which is what took Caddy's ACME URL to "" and stopped the container;
 *     blanking an optional key UNSETS it (`# KEY=`), and `unset` is the verb
 *     that says so out loud. A required key refuses to go blank at all.
 *   - a shape is checked at the WRITE. `TAG=not a sha` used to be accepted
 *     here and discovered at the next `restart`; `env/shape.ts` is the rule
 *     the box updater has always applied, moved to where the value lands.
 * Secrets never cross stdout unless `--reveal`, and never enter argv: `set` on a
 * secret demands `--stdin`, `import` prints key names only. Writes go through
 * `seedEnv`/`writeEnv`: the order-preserving, 0600, atomic path `init` uses.
 */
import { parseEnvDump, type DumpVar } from "../env/dump.ts";
import { looksSecretName } from "../secret-names.ts";
import { commentedKeyOf, seedEnv, writeEnv } from "../env/seed.ts";
import { shapeRefusal, SHAPE_HINT, type ValueShape } from "../env/shape.ts";
import { effectiveValue, isBlankValue, parseEnv, serializeEnv, type EnvLine, type KvLine } from "../env/parse.ts";
import { composeDollarEscape, composeDollarEscapeOnce, composeDollarUnescape } from "../env/escape.ts";
import { editorWords, LocalEditor, type EditorPort } from "../adapters/editor.ts";
import { requireConfigHome } from "../auth/credentials.ts";
import { aboutKeys } from "../env/about.ts";
import { keySource, type ValueSource } from "../env/sources.ts";
import { optionalEnvKeys, retiredJson, retiredKeysOf, retiredWords } from "../manifest/keys.ts";
import { displayWord, plainName } from "../catalog.ts";
import { renamedTargets, type RetiredKey } from "@codefox/shared/env/retired.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { EnvRow, Manifest } from "../manifest/schema.ts";
import { LINKS } from "../links.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { productOrRefuse } from "../product.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { askIf, notInstalledRefusal, resolveProduct, rootedAt } from "./resolve-product.ts";
import { withRunnerGuard } from "./runner-failure.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { motion } from "../term/motion.ts";
import { settleRows, type SettleKind, type SettleRowsDeps } from "../term/settle.ts";
import { readAllStdin } from "../term/stdin.ts";
import { contractKeys, readSuiteRecord, suiteMarks } from "../suite-record.ts";
import { defaultStreams } from "../term/streams.ts";
import { flagFailure, GLOBAL_FLAGS } from "../term/usage.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { columns, dot, paint, symbol, wrap } from "../term/render.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import { plural } from "../term/format.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";

const KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
/** Secrets by convention where the manifest is silent (unmanaged rows carry no
 * `secret` flag). The list is `src/secret-names.ts`, shared with the support
 * bundle: a local regexp disagreed and leaked three keys (audit 05 §6).
 * Substring match, so it over-masks; that costs one `--reveal`. */
const MASK = "••••••••";

export interface ConfigDeps {
  fs?: FsPort;
  /** Where `import <file>` is read: the operator's machine, never the box. */
  localFs?: FsPort;
  /** Test seam for `--stdin` and `import -`. */
  readStdin?: () => Promise<string>;
  /** Test seam: the prompts. */
  ask?: Ask;
  /** Test seam: `edit`'s $EDITOR, so the verb is driven with no editor and no
   * process at all. */
  editor?: EditorPort;
  /** Forces the interactive path on or off (defaults to the terminal). */
  interactive?: boolean;
  /** Pre-`caps` platform spelling, still honoured over `caps.platform`. */
  platform?: string;
  /** The run's environment, threaded from `main` (plan §10b). */
  env?: Env;
  /** Terminal override for tests needing a live tier, plus the settle's writer/clock. */
  caps?: Capabilities;
  write?: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** How a settling row reaches the screen (plan §4, M5): writer + clock. */
type RowSettle = Required<SettleRowsDeps>;

export type Kind = EnvRow["kind"] | "unmanaged" | "unknown";

/**
 * What the manifest says about one key.
 *
 * A manifest may RAISE secrecy and never lower it below `looksSecretName`. The
 * flag is opt-in and `derived` rows have no place to carry it at all, so
 * `DATABASE_URL`: `postgres://crm:${POSTGRES_PASSWORD}@db:5432/…`, a template
 * that interpolates a generated secret: read as public on three products and
 * `config list` printed the box's Postgres password with no `--reveal`,
 * verified on production 2026-09-10. The shared name list already matched it:
 * its own header names `DATABASE_URL` as one of the keys audit 05 §6 added,
 * but `classify` consulted the list only for keys the manifest does not
 * mention. Those three rows are the whole difference the floor makes today,
 * measured across all five manifests: this over-masks nothing.
 */
export function classify(manifest: Manifest, key: string): { kind: Kind; secret: boolean; row?: EnvRow } {
  const row = manifest.env.find((r) => r.key === key);
  if (row) {
    const secret = ("secret" in row && row.secret === true) || row.kind === "generated" || looksSecretName(key);
    return { kind: row.kind, secret, row };
  }
  if (manifest.unmanaged.includes(key)) return { kind: "unmanaged", secret: looksSecretName(key) };
  // The registry override has no row, yet every compose `image:` and `update`
  // read it: a mirror is the operator's to name, and unsetting it is the default.
  if (key === manifest.images.registryEnv) return { kind: "optional", secret: false };
  return { kind: "unknown", secret: looksSecretName(key) };
}

/**
 * The four states a contract key can be in. `blank` and `commented` and
 * `absent` all mean the container sees nothing, and they are kept apart anyway
 * because the FIX differs: `blank` is the one that is a bug (Compose reads
 * `KEY=` as a set empty string), `commented` is this writer's spelling of
 * "off", and `absent` is a key nobody has ever touched here.
 */
export type KeyState = "set" | "blank" | "commented" | "absent";

export interface ContractRow {
  key: string;
  kind: Kind;
  secret: boolean;
  state: KeyState;
  /** Only for a `KEY=` line; there is no value to show for the other three.
   * The file's bytes: `shownValue` is what the container reads. */
  value?: string;
  /** The key has more than one `KEY=` line; `value` is the last, which is
   * the one Compose uses. */
  duplicate?: true;
}

/** What the container reads from a raw line (`effectiveValue`, then Compose's
 * `$$` → `$`), or the raw bytes when asked for them. */
export function shownValue(raw: string, bytes = false): string {
  return bytes ? raw : composeDollarUnescape(effectiveValue(raw));
}

/** The last `KEY=` line per key: Compose's reading of a duplicated key. */
export function lastKvByKey(lines: readonly EnvLine[]): Map<string, KvLine> {
  const out = new Map<string, KvLine>();
  for (const line of lines) if (line.kind === "kv") out.set(line.key, line);
  return out;
}

/**
 * Every key this install could carry: the file's own keys in the file's own
 * order: which is what `cat .env` shows and therefore what an operator is
 * holding in their head: then the rest of the contract, in manifest order.
 * `list` used to map over the `kv` lines alone, so a contract key the box had
 * never carried was not a row: on the production Fennec box, 18 of 55 keys:
 * `CODEFOX_APEX`, all four `BACKUP_*`, the three `ENTRA_*`: could not be
 * named by the command whose job is naming them.
 */
export function contractRows(manifest: Manifest, lines: readonly EnvLine[]): ContractRow[] {
  const rows: ContractRow[] = [];
  const seen = new Set<string>();
  const last = lastKvByKey(lines);
  const count = new Map<string, number>();
  for (const l of lines) if (l.kind === "kv") count.set(l.key, (count.get(l.key) ?? 0) + 1);
  const row = (key: string, state: KeyState, value?: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    const { kind, secret } = classify(manifest, key);
    const r: ContractRow = value === undefined ? { key, kind, secret, state } : { key, kind, secret, state, value };
    if ((count.get(key) ?? 0) > 1) r.duplicate = true;
    rows.push(r);
  };
  for (const line of lines) {
    if (line.kind === "kv") {
      // In file order, but the LAST line's value: that is the one Compose
      // hands the container. The example writes an unset key as spaces plus a
      // trailer (`BACKUP_RCLONE_REMOTE=   # e.g. s3recall:…`); calling that
      // `set` would be a lie in the very column this adds.
      const value = last.get(line.key)!.value;
      row(line.key, isBlankValue(value) ? "blank" : "set", value);
      continue;
    }
    // A `# KEY=` line whose key also has a real line is not a row of its own:
    // the kv line is what the container reads.
    const key = commentedKeyOf(line.raw);
    if (key !== null && !last.has(key)) row(key, "commented");
  }
  for (const key of [...manifest.env.map((r) => r.key), ...manifest.unmanaged]) row(key, "absent");
  return rows;
}

/** Every suite product's origin variable (`CODEFOX_AUTH_ORIGIN` is Admin's),
 * plus Fennec's two local aliases for Admin and Pulse, which it fills from
 * `CODEFOX_APEX` the same way (`products/crm/src/config/env.ts`). */
export const SUITE_ORIGIN_KEYS: ReadonlySet<string> = new Set([
  ...SUITE_APPS.map((app) => app.originEnvVar),
  "ADMIN_ORIGIN",
  "PULSE_HANDOFF_URL",
]);

/** Why a retired key (`@codefox/shared/env/retired.ts`) is not written, or null.
 * Checked before the manifest: a row the contract PRs have not yet removed is
 * still a line the product stopped reading. */
export function retiredRefusal(manifest: Manifest, key: string, ledger?: readonly RetiredKey[]): string | null {
  const row = retiredKeysOf(manifest, ledger).get(key);
  if (row === undefined) return null;
  if (typeof row.fate === "object") {
    const next = renamedTargets(row.fate).join(" and ");
    return `${key} was renamed to ${next} in ${manifest.title}; set ${next} instead, then \`foxden settings unset ${key}\`.`;
  }
  return `${key} is retired in ${manifest.title} (${row.fate}: ${retiredWords(row.fate)}). It is not a value to set; \`foxden settings unset ${key}\` removes the line.`;
}

/** Why `set` refuses a key, or null when the key is the operator's to set.
 * `onBox`: the `.env` already carries a `KEY=` line for it. */
export function refusal(manifest: Manifest, key: string, ledger?: readonly RetiredKey[], onBox = false): string | null {
  const retired = retiredRefusal(manifest, key, ledger);
  if (retired !== null) return retired;
  const { kind, row } = classify(manifest, key);
  switch (kind) {
    case "prompted":
    case "optional":
    case "unmanaged":
      return null;
    case "generated":
      return `${key} is generated by foxden install, not typed; it is not a value to set by hand.`;
    case "derived":
      if (row?.kind === "derived" && row.initialOnly) return null;
      // An allow-list is only seeded from the admin email; `init` keeps what
      // the operator widens it to, so widening it is theirs to do here.
      if (row && "shape" in row && (row.shape === "email-domain" || row.shape === "csv-emails")) return null;
      // HOME_ORG_ID is the other row a re-run does NOT move: existing rows
      // belong to it, so re-running init is not the fix and saying so was
      // an instruction that does nothing.
      if (row && "shape" in row && row.shape === "org-id") {
        return `${key} names the organisation ${manifest.title}'s existing rows belong to; foxden install seeds it once and changing it orphans them.`;
      }
      // The sender address has its own command, which init respects after it; the domain moves with `domain set`.
      if (key === manifest.email?.fromEnv) return `${key} is the address ${manifest.title} sends from; \`foxden settings email --from <address>\` sets it for every app at once.`;
      if (row && "from" in row && row.from === "domain") return `${key} is derived from the domain; \`foxden settings domain <domain>\` moves it, with every app's.`;
      return `${key} is derived from the ${row && "from" in row ? row.from : "wizard"} answer; change that by re-running foxden install.`;
    case "fixed":
      return `${key} is pinned to "${row && "value" in row ? row.value : ""}" by the ${manifest.title} manifest; it is the same on every install.`;
    case "immutable":
      return `${key} is immutable: changing it points the stack at a different data volume and orphans this one.`;
    case "unknown":
      // A suite origin is read by every product and restated by none: the
      // example leaves it to CODEFOX_APEX, and `init` writes it by name only
      // when it pairs Admin. "The product would ignore it" was false for these.
      // A line pairing wrote beats the apex (`originFor`), so on a box that
      // carries one the apex advice changes nothing: that line is the one to set.
      if (SUITE_ORIGIN_KEYS.has(key) && onBox) return null;
      if (SUITE_ORIGIN_KEYS.has(key) && classify(manifest, "CODEFOX_APEX").kind !== "unknown") {
        return `${key} resolves from CODEFOX_APEX in ${manifest.title}; \`foxden settings set CODEFOX_APEX <domain>\` sets every suite origin at once.`;
      }
      return `${key} is not in ${manifest.title}'s .env contract (${manifest.env.length + manifest.unmanaged.length} keys); the app would ignore it.`;
  }
}

/** What foxden writes to run an app and to connect it to the others. Some of it can be set by hand; none of it is a
 * choice anybody has to make. */
export function foxdensOwn(manifest: Manifest, key: string): boolean {
  const wiring = LINKS.flatMap((l) => [l.keys[manifest.id], l.from === manifest.id ? l.url?.key : undefined]);
  return (
    refusal(manifest, key, undefined, true) !== null || wiring.includes(key) || SUITE_ORIGIN_KEYS.has(key) ||
    /^(CODEFOX_|VAPID_)/.test(key) || ["TAG", "COMPOSE_FILE", "BOX_POSTGRES"].includes(key)
  );
}

/**
 * What a BLANK value means for this key. `init` has always answered this
 * (`optionalEnvKeys` + `commentOutBlankOptional`); `config` wrote `KEY=`
 * instead, so the two writers of one file disagreed about the one thing
 * `seed.ts` says in capitals: that an empty string is not unset.
 *   unset  : an optional/unmanaged key: the line becomes `# KEY=`
 *   refuse : a required prompted row: blank is a box that will not start
 *   (a generated/derived/fixed/immutable key never gets here; `refusal` has
 *   already turned it away, blank or not.)
 */
export function blankVerdict(manifest: Manifest, key: string): "unset" | "refuse" {
  return optionalEnvKeys(manifest).has(key) || key === manifest.images.registryEnv ? "unset" : "refuse";
}

/** Why `unset` refuses a key, or null. Everything `set` refuses, plus the
 * required rows: a key the product cannot start without is not one to turn
 * off, and the honest answer names what would break. */
export function unsetRefusal(manifest: Manifest, key: string): string | null {
  // Removing a retired line is exactly what doctor asks for: and removing a line the product ignores (a key that
  // left the contract, a typo from years ago) can break nothing, so it is never refused either.
  if (retiredKeysOf(manifest).has(key) || classify(manifest, key).kind === "unknown") return null;
  const why = refusal(manifest, key);
  if (why !== null) return why;
  if (blankVerdict(manifest, key) === "refuse") {
    const { row } = classify(manifest, key);
    const what = row && "prompt" in row ? row.prompt : "the install";
    return `${key} is required: ${manifest.title} does not start without it (${what}). Set it to something else instead.`;
  }
  return null;
}

/** The shape refusal for a value about to be written, or null. A key with no
 * declared shape is unshaped and takes anything; a blank value is `unset`'s
 * business, not a shape failure. */
export function valueRefusal(manifest: Manifest, key: string, value: string): string | null {
  const { row } = classify(manifest, key);
  if (row?.kind === "derived" && row.initialOnly) return shapeRefusal(key, "email", value);
  // Only the two kinds an operator types into. A `derived` row's `shape` names
  // a shape `init` knows how to BUILD, a different vocabulary (schema.ts).
  if (!row || (row.kind !== "prompted" && row.kind !== "optional")) return null;
  return row.shape === undefined ? null : shapeRefusal(key, row.shape, value);
}

/**
 * Everything about one key that is a FACT rather than a state: what it is for,
 * whether it is yours to set, and what a valid value looks like.
 *
 * This exists for `--json`, which is to say for an agent. A caller that can see
 * only `key`/`kind`/`state` has to discover the rules by attempting a write and
 * reading the refusal: it learns `APP_SECRET` is off limits by being told no,
 * and it learns `TAG` wants 40 hex characters by overwriting a working pin with
 * a short ref. Both are avoidable: every one of these answers is already
 * computed for the prose path, and the machine path was simply not being given
 * them. Read once, plan every write, attempt nothing that will be refused.
 */
export interface KeyFacts {
  /** Is this key the operator's to write? `refusal` says why not. */
  settable: boolean;
  refusal: string | null;
  /** Must it carry a value: i.e. would blanking it be refused? */
  required: boolean;
  /** What a valid value looks like, where the contract says (`env/shape.ts`). */
  shape?: ValueShape;
  shapeHint?: string;
  /** What the key is FOR, where the contract has words for it: a `prompted`
   * row's question, or an `optional` row's own `about` (a kill switch the
   * console draws as a switch needs its one sentence beside it). For every
   * other kind `refusal` is the explanation, and repeating it here would be
   * two sentences to keep in step. */
  about?: string;
  /** Only for a key the suite's ledger retired for this product: its fate, and
   * for a rename the name that replaced it. Such a key reads `kind: unknown`
   * once its manifest row is gone, which on its own says nothing useful. */
  retired?: { fate: string; renamedTo?: string; alsoTo?: string[] };
  /** Where the value comes from (`env/sources.json`): foxden makes it, an agent can decide it alone, or only the
   * person can make it at a provider, with the page, the steps, where to look first and what blank does. So an agent
   * never asks the person for a value foxden made or one it could find itself. */
  source?: ValueSource;
}

export function keyFacts(manifest: Manifest, key: string, onBox = false): KeyFacts {
  const { kind, row } = classify(manifest, key);
  const why = refusal(manifest, key, undefined, onBox);
  const retired = retiredKeysOf(manifest).get(key);
  const facts: KeyFacts = {
    settable: why === null,
    refusal: why,
    // Nothing requires a key the product does not read; `unset` removes one freely.
    required: retired === undefined && kind !== "unknown" && blankVerdict(manifest, key) === "refuse",
  };
  if (retired !== undefined) facts.retired = retiredJson(retired.fate);
  if (row && (row.kind === "prompted" || row.kind === "optional") && row.shape !== undefined) {
    facts.shape = row.shape;
    facts.shapeHint = SHAPE_HINT[row.shape];
  }
  if (row?.kind === "derived" && row.initialOnly) {
    facts.shape = "email";
    facts.shapeHint = SHAPE_HINT.email;
    facts.about = "Initial Owner address. Remove after verifying named-owner sign-in, then recreate the service with foxden restart.";
  }
  if (row && row.kind === "prompted") facts.about = row.prompt;
  else if (row?.kind === "optional" && row.about !== undefined) facts.about = row.about;
  const source = retired === undefined ? keySource(manifest, key) : null;
  if (source !== null) facts.source = source;
  return facts;
}

/** A flag-shaped key's position (`flag01`/`presence`), or undefined for a key
 * that is not a flag. This is a switch's position, never its value, so it
 * leaves the document for every other shape: and `blank`, `commented` and
 * `absent` all read off, because that is what the container hands the product.
 * `flag01` is on for the literal `1` (the updater's own reading); `presence`
 * is on for any value at all (a kill switch fails safe). */
export function flagPosition(manifest: Manifest, key: string, rawValue: string | undefined): boolean | undefined {
  const { row } = classify(manifest, key);
  const shape = row && (row.kind === "prompted" || row.kind === "optional") ? row.shape : undefined;
  if (shape !== "flag01" && shape !== "presence") return undefined;
  const value = rawValue === undefined ? "" : shownValue(rawValue);
  return shape === "presence" ? value !== "" : value === "1";
}

/**
 * What a written key needs before the box runs on it. Derived by rule, so no
 * manifest row has to say it:
 *   updater: `UPDATER_*`: only the box updater reads them, and `foxden restart`
 *             recreates the whole stack for a value no product container wants;
 *   update : `TAG`: a restart moves the stack to another build with no
 *             snapshot and no rollback, which is what `update` exists for;
 *   none   : a retired key or one the product does not read;
 *   restart: everything else.
 */
export type ApplyHow = "restart" | "updater" | "update" | "none";

/** Only the updater reads it, whatever the manifest spells it. `UPDATER_` is
 * the suite's prefix, but the pull pair wears the registry override's name
 * (`RECALL_REGISTRY_USERNAME` on Arctic): and telling an operator rotating a
 * pull token to `foxden restart` drops a notetaker bot mid-call for a value no
 * product container reads.
 * The updater SECRET is deliberately not here: a product with an in-app
 * Updates page (`updater.urlEnv`) reads it out of its own process env. */
function updaterOnlyKey(manifest: Manifest, key: string): boolean {
  if (key.startsWith("UPDATER_")) return true;
  // The bare registry key is not one of them: it is the host in every
  // service's `image:`, so changing it moves the whole stack.
  return key.startsWith(`${manifest.images.registryEnv}_`);
}

export function applyOf(manifest: Manifest, key: string): ApplyHow {
  if (retiredKeysOf(manifest).has(key)) return "none";
  if (key === "TAG") return "update";
  if (updaterOnlyKey(manifest, key)) return "updater";
  if (classify(manifest, key).kind === "unknown" && !SUITE_ORIGIN_KEYS.has(key)) return "none";
  return "restart";
}

/** The one line that says how to apply a change of class `how`. `value` is
 * the key's new value, unset being "". */
export function applyAdvice(manifest: Manifest, how: ApplyHow, key: string, value: string): string {
  switch (how) {
    case "restart":
      return "Running containers still hold the old value. Apply it: foxden restart";
    case "update":
      return value === ""
        ? "Move to it through the updater, with its snapshot and rollback: foxden update"
        : `Move to it through the updater, with its snapshot and rollback: foxden update --tag ${value}`;
    case "updater":
      return key === "UPDATER_AUTO_UPDATE"
        ? `Only the updater reads it. Apply it: foxden update --auto ${value === "1" ? "on" : "off"}`
        : "Only the updater reads it, from .env, each time it acts. Nothing to restart.";
    case "none":
      return `nothing in ${manifest.title} reads it; no restart needed`;
  }
}

export type ImportAction = "add" | "replace" | "unchanged" | "unset" | "refused";

export interface ImportRow {
  key: string;
  kind: Kind;
  secret: boolean;
  action: ImportAction;
  /** `refused` only. */
  reason?: string;
}

/** Why the stored bytes would not read back as they were given, or null.
 * Values are written bare, so `#` after a space, a quote or padding at either
 * end is .env syntax rather than part of the value: `set`, `import` and
 * `edit` all refuse it rather than writing something else. */
export function readsBackRefusal(key: string, stored: string): string | null {
  if (effectiveValue(stored) === stored) return null;
  return `${key}'s value would not read back as typed: a \`#\` after a space, or a quote or space at either end, is .env syntax.`;
}

/**
 * One verdict per key, in file order. A matching value is `unchanged` whatever
 * the kind (the file may be this box's own `.env`); everything else goes
 * through `refusal`, then the blank rule, then the shape.
 * The blank rule is why importing a shipped `.env.example` is safe now: the
 * example blanks every key it does not know, and `GOOGLE_CLIENT_ID=` used to
 * be a plain `replace`: a sign-in that stopped working, from a file the
 * operator thought was a no-op.
 */
export function planImport(
  manifest: Manifest,
  current: readonly KvLine[],
  vars: readonly DumpVar[],
  /** The values are the file's (`import`), so they are stored `$`-escaped:
   * once, since the file may be a copy of this box's own `.env`, where a `$$`
   * is already one escaped `$`. `edit`'s are the file's own bytes and are
   * compared as they stand. */
  literal = false,
): ImportRow[] {
  // Last line wins, as it does for Compose.
  const byKey = new Map(current.map((l) => [l.key, l]));
  return vars.map(({ key, value }) => {
    const { kind, secret } = classify(manifest, key);
    const existing = byKey.get(key);
    // Effective on both sides: a no-op `edit` of `KEY=   # note`, `KEY="q"` or
    // `KEY= 2` came back from the dump as `# note`, `q` and `2`, and was
    // written as a change (or refused) although nothing had been touched.
    const bytes = literal ? composeDollarEscapeOnce(value) : value;
    if (existing !== undefined && effectiveValue(existing.value) === effectiveValue(bytes)) {
      return { key, kind, secret, action: "unchanged" };
    }
    const blank = isBlankValue(value);
    // Blanking a retired key, or one the product does not read, is removing
    // it: which `unset` and a deleted line allow too.
    if (blank && (retiredKeysOf(manifest).has(key) || kind === "unknown")) {
      return { key, kind, secret, action: existing === undefined ? "unchanged" : "unset" };
    }
    const why = refusal(manifest, key, undefined, existing !== undefined);
    if (why !== null) return { key, kind, secret, action: "refused", reason: why };
    if (blank) {
      if (blankVerdict(manifest, key) === "refuse") {
        return { key, kind, secret, action: "refused", reason: unsetRefusal(manifest, key) ?? `${key} cannot be blank.` };
      }
      // Already unset (absent, or `# KEY=`): asking again changes nothing.
      return { key, kind, secret, action: existing === undefined ? "unchanged" : "unset" };
    }
    const badShape = valueRefusal(manifest, key, effectiveValue(value));
    if (badShape !== null) return { key, kind, secret, action: "refused", reason: badShape };
    // The same guard `set` applies: `import` and `edit` write the bytes bare,
    // so a value Compose would read back as something else is refused rather
    // than written as that something else.
    const unreadable = readsBackRefusal(key, bytes);
    if (unreadable !== null) return { key, kind, secret, action: "refused", reason: unreadable };
    return { key, kind, secret, action: existing === undefined ? "add" : "replace" };
  });
}

function tally(rows: readonly ImportRow[]): Record<ImportAction, number> {
  const counts: Record<ImportAction, number> = { add: 0, replace: 0, unchanged: 0, unset: 0, refused: 0 };
  for (const row of rows) counts[row.action] += 1;
  return counts;
}

interface ParsedArgs {
  verb?: string;
  key?: string;
  value?: string;
  stdin: boolean;
  reveal: boolean;
  /** `get`/`list`: the file's bytes rather than the value the container reads. */
  raw: boolean;
  json: boolean;
  dryRun: boolean;
  /** `list` only: just the contract keys this box does not carry. */
  absent: boolean;
  installDir?: string;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { stdin: false, reveal: false, raw: false, json: false, dryRun: false, absent: false };
  const positional: string[] = [];
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    // After `--` every word is a word: the one way to give a value that starts with a dash.
    if (rest) positional.push(arg);
    else if (arg === "--stdin") parsed.stdin = true;
    else if (arg === "--reveal") parsed.reveal = true;
    else if (arg === "--raw") parsed.raw = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--dry-run") parsed.dryRun = true;
    else if (arg === "--absent") parsed.absent = true;
    else if (arg === "--install-dir") parsed.installDir = args[++i];
    else if (arg === "--") rest = true;
    // A switch every command takes (`--quiet`, `--yes`, what `--agent` appends) is never the value, wherever it
    // sits: `set KEY --stdin --non-interactive` used to read `--non-interactive` as the value and refuse.
    else if (GLOBAL_FLAGS.boolean.includes(arg)) continue;
    else if (GLOBAL_FLAGS.valued.includes(arg)) i++;
    else if (!arg.startsWith("-") || arg === "-" || positional.length >= 2) positional.push(arg);
  }
  [parsed.verb, parsed.key, parsed.value] = positional;
  return parsed;
}

function display(caps: Capabilities, value: string, secret: boolean, reveal: boolean): string {
  if (value.trim() === "") return paint(caps, "(blank)", "dim");
  if (secret && !reveal) return paint(caps, MASK, "dim");
  // .env values are the box's bytes: a planted one is where an OSC 52 sits
  // (term/untrusted.ts). `--json` keeps the raw bytes.
  return stripEscapes(value);
}

/** The value column for one contract row: the value where there is one, else
 * the state in the words that say what to do about it. `blank` is called out
 * rather than dimmed away: it is the one of the three that is a bug. */
function stateDisplay(caps: Capabilities, row: ContractRow, reveal: boolean, raw = false): string {
  switch (row.state) {
    case "set":
      return display(caps, shownValue(row.value ?? "", raw), row.secret, reveal) + (row.duplicate ? paint(caps, " (duplicated; the last line wins)", "warn") : "");
    case "blank":
      return paint(caps, "(blank, set but empty)", "warn");
    case "commented":
      return paint(caps, "(unset)", "dim");
    case "absent":
      return paint(caps, "(never set here)", "dim");
  }
}

export async function run(args: string[], deps: ConfigDeps = {}): Promise<number> {
  return withRunnerGuard("foxden settings", args, deps.caps ?? processCapabilities(args), () => runConfig(args, deps));
}

async function runConfig(args: string[], deps: ConfigDeps): Promise<number> {
  const readStdin = deps.readStdin ?? readAllStdin;
  const env = deps.env ?? {};
  const resolvedCaps = deps.caps ?? processCapabilities(args);
  const caps = deps.platform === undefined ? resolvedCaps : { ...resolvedCaps, platform: deps.platform };

  const product = productOrRefuse(args, caps, env);
  if (!product) return 2;
  const fs = deps.fs ?? product.target.fs;
  const localFs = deps.localFs ?? deps.fs ?? new RealFs();
  const parsed = parseArgs(product.rest);
  // One predicate (term/motion.ts); settle frames share stdout with the grid.
  const settle: RowSettle | null = motion(caps, args, env)
    ? {
        write: deps.write ?? defaultStreams().out,
        sleep: deps.sleep ?? defaultSleep,
      }
    : null;
  const interactive = deps.interactive ?? caps.interactive;
  const ask = deps.ask ?? clackAsk;
  const badFlag = flagFailure("foxden settings", args, resolvedCaps, {
    boolean: ["--reveal", "--raw", "--stdin", "--dry-run", "--absent"],
    valued: ["--install-dir"],
  });
  if (badFlag !== null) return badFlag;
  // Key judged before the box: a missing key once reported "this machine is a Mac"
  // (audit 03 §13).
  if (parsed.verb === "get" || parsed.verb === "set" || parsed.verb === "unset") {
    if (parsed.key === undefined && !interactive) {
      return failJson(parsed.json, `foxden settings ${parsed.verb}: which setting? Name it, e.g. foxden settings ${parsed.verb} EMAIL_FROM\n  → foxden settings --help`, { caps: resolvedCaps });
    }
    if (parsed.key !== undefined && !KEY_PATTERN.test(parsed.key)) {
      return failJson(parsed.json, `foxden settings ${parsed.verb}: "${parsed.key}" is not the name of a setting (capitals and underscores, e.g. EMAIL_FROM).\n  → foxden settings --help`, { caps: resolvedCaps });
    }
  }

  const refused = refuseOnLaptop({
    command: "foxden settings",
    target: product.target,
    injectedRunner: deps.fs !== undefined,
    json: parsed.json,
    caps,
    env,
  });
  if (refused !== null) return refused;

  // Flag, else the one installed, else ask: a compiled-in default typed Arctic's
  // contract on a Fennec box.
  const resolved = await resolveProduct(args, fs, env, askIf(interactive, deps.ask), product.target.host === null ? undefined : product.target.runner);
  if (!resolved.ok) {
    if (resolved.cancelled) return 130;
    return failJson(parsed.json, resolved.error, { caps: resolvedCaps });
  }
  const manifest = rootedAt(resolved.manifest, parsed.installDir);

  if (parsed.verb === undefined && interactive && !parsed.json) {
    const verb = await ask.select({
      message: `${manifest.title} config: what would you like to do?`,
      options: [
        { value: "list", label: "list", hint: "every key, its kind, whether it is set", recommended: true },
        { value: "get", label: "get", hint: "one value" },
        { value: "set", label: "set", hint: "one value; a secret is asked for masked" },
        { value: "unset", label: "unset", hint: "one key back to unset; the app's own default applies" },
        { value: "edit", label: "edit", hint: "the whole .env in $EDITOR, judged on save" },
        { value: "import", label: "import", hint: "many values from a .env-style file, judged before written" },
      ],
    });
    if (cancelled(verb)) return 130;
    parsed.verb = verb;
  }
  const VERBS = ["list", "get", "set", "unset", "import", "edit"] as const;
  if (!(VERBS as readonly string[]).includes(parsed.verb ?? "")) {
    return failJson(parsed.json, "foxden settings: what should it do? list, get, set, unset, import or edit.\n  → foxden settings --help", { caps: resolvedCaps });
  }
  let importSource = parsed.verb === "import" ? parsed.key : undefined;
  if (parsed.verb === "import" || parsed.verb === "edit") parsed.key = undefined;

  // An editor owns the terminal: with stdin piped there is nothing to hand it,
  // and under `--json` the whole point (a human reading the file) is absent.
  // The same change, scripted, is `import`: which is what this says.
  if (parsed.verb === "edit" && (!interactive || parsed.json)) {
    return failJson(
      parsed.json,
      "foxden settings edit: opens $EDITOR, which needs a terminal.\n" +
        "  → foxden settings import <file>   the same judgement, from a file\n" +
        "  → foxden settings set KEY value   one key",
      { caps: resolvedCaps },
    );
  }

  if (parsed.verb === "import" && importSource === undefined) {
    if (!interactive || parsed.json) {
      return failJson(parsed.json, `foxden settings import: which file? (or - for stdin)\n  → foxden settings --help`, { caps: resolvedCaps });
    }
    const answer = await ask.text({
      message: "Which file? (KEY=value lines; - reads stdin)",
      placeholder: "prod.env",
      validate: (v) => (v.trim() === "" ? "a path is required" : undefined),
    });
    if (cancelled(answer)) return 130;
    importSource = answer.trim();
  }

  const installDir = parsed.installDir ?? manifest.installDir;
  const envPath = `${installDir}/.env`;
  if (!(await fs.exists(envPath))) {
    return failJson(parsed.json, notInstalledRefusal("config", manifest, installDir, resolved.defaulted && parsed.installDir === undefined), {
      extra: { installed: false },
      code: 3,
      caps: resolvedCaps,
    });
  }
  const lines = parseEnv(await fs.readFile(envPath));
  const kv = lines.filter((l): l is Extract<typeof l, { kind: "kv" }> => l.kind === "kv");
  const rows = contractRows(manifest, lines);

  if (parsed.verb === "import" || parsed.verb === "edit") {
    return runImport({
      caps,
      manifest,
      envPath,
      lines,
      kv,
      fs,
      localFs,
      editor: deps.editor ?? new LocalEditor(env),
      readStdin,
      ask,
      env,
      source: parsed.verb === "edit" ? { kind: "editor" } : { kind: "file", path: importSource! },
      dryRun: parsed.dryRun,
      json: parsed.json,
      interactive,
      settle,
    });
  }

  // `get` reads what is there; `set` offers the whole settable contract: the
  // point of the absent rows is that you can pick one: and `unset` only the
  // keys that have something to turn off.
  if ((parsed.verb === "get" || parsed.verb === "set" || parsed.verb === "unset") && parsed.key === undefined) {
    const candidates = rows.filter((r) => {
      if (parsed.verb === "get") return r.state !== "absent";
      if (parsed.verb === "unset") return r.state === "set" && unsetRefusal(manifest, r.key) === null;
      return refusal(manifest, r.key, undefined, r.value !== undefined) === null;
    });
    const picked = await ask.autocomplete({
      message:
        parsed.verb === "get"
          ? "Which key?"
          : parsed.verb === "unset"
            ? "Which key? (only the ones that are set and yours to turn off)"
            : "Which key? (only the ones that are yours to set)",
      placeholder: "type to filter",
      options: candidates.map((r) => ({
        value: r.key,
        label: r.key,
        hint: `${r.kind} ${dot(caps)} ${stateDisplay(caps, r, false)}`,
      })),
    });
    if (cancelled(picked)) return 130;
    parsed.key = picked;
  }

  if (parsed.verb === "list") {
    // Codefox's own internal tool is never a customer's: its keys are listed for that product itself, and elsewhere
    // only where a value is set (Codefox's own boxes). `get` and `set` still take them by name.
    const listed = rows.filter((r) => manifest.id === "pulse" || !r.key.startsWith("PULSE_") || r.state === "set");
    const shown = parsed.absent ? listed.filter((r) => r.state === "absent") : listed;
    // Where a shared fact comes from: the suite record (/etc/foxden/suite.env) when this product agrees with it.
    const record = await readSuiteRecord(fs).catch(() => ({}));
    const marks = suiteMarks(record, {
      id: manifest.id,
      name: manifest.name,
      contract: contractKeys(manifest),
      env: Object.fromEntries(kv.map((l) => [l.key, l.value])),
    });
    if (parsed.json) {
      emitJson({
        ok: true,
        product: manifest.id,
        path: envPath,
        // The whole contract, as facts a caller can plan against: what each key
        // is for, whether it is theirs to set, and what a valid value looks
        // like. See `keyFacts`: this document is the reason it exists.
        keys: shown.map((r) => {
          // A flag-shaped key's position, so the console can draw a switch
          // without ever seeing a value. Absent for every other shape.
          const on = flagPosition(manifest, r.key, r.value);
          return {
            key: r.key,
            kind: r.kind,
            secret: r.secret,
            state: r.state,
            // `set` predates `state` and keeps its meaning exactly: a non-blank
            // value: so a reader written against the old shape still works.
            set: r.state === "set",
            ...(on !== undefined ? { on } : {}),
            ...(r.duplicate ? { duplicate: true } : {}),
            ...(marks.has(r.key) ? { suite: marks.get(r.key) === "suite" ? "agrees" : "differs" } : {}),
            ...keyFacts(manifest, r.key, r.value !== undefined),
            ...(r.value === undefined || (r.secret && !parsed.reveal) ? {} : { value: shownValue(r.value, parsed.raw) }),
          };
        }),
      });
      return 0;
    }
    const title = plainName(manifest.id);
    const what = aboutKeys(manifest);
    const unset = listed.filter((r) => r.state === "absent" || r.state === "commented");
    if (parsed.absent) {
      console.log(`\n  ${paint(caps, `${unset.length} more settings ${title} can have`, "heading")}${paint(caps, ". Until one is set, the app's own default holds.", "dim")}`);
      for (const r of unset) {
        console.log(`\n  ${r.key}`);
        for (const line of wrap(what.get(r.key) ?? "", Math.max(40, caps.columns - 6))) if (line !== "") console.log(paint(caps, `    ${line}`, "dim"));
      }
      console.log("");
      return 0;
    }
    const there = listed.filter((r) => !unset.includes(r));
    const unread = there.filter((r) => r.kind === "unknown" && !SUITE_ORIGIN_KEYS.has(r.key));
    const foxdens = there.filter((r) => !unread.includes(r) && foxdensOwn(manifest, r.key));
    const table = (rows: readonly ContractRow[]): void => {
      const own = (r: ContractRow): string[] => (marks.get(r.key) === "differs" ? [paint(caps, "not what the other apps have", "warn")] : []);
      for (const line of columns(rows.map((r) => [`  ${r.key}`, stateDisplay(caps, r, parsed.reveal, parsed.raw), ...own(r)]))) console.log(line);
    };
    console.log(`\n  ${paint(caps, `The settings of ${title}`, "heading")}${paint(caps, `, in ${envPath}`, "dim")}\n`);
    table(there.filter((r) => !unread.includes(r) && !foxdens.includes(r)));
    if (foxdens.length > 0) {
      console.log(paint(caps, "\n  Made or worked out by foxden; leave these as they are:", "dim"));
      table(foxdens);
    }
    if (unread.length > 0) {
      console.log(paint(caps, `\n  Not read by ${title}; harmless, and foxden settings unset KEY takes one out:`, "dim"));
      table(unread);
    }
    const word = displayWord(manifest.id);
    const next = [
      ["change one", `foxden settings set KEY value ${word}`],
      ["what one is for", "foxden settings about KEY"],
      ...(unset.length > 0 ? [[`the ${unset.length} others it can have`, `foxden settings ${word} --absent`]] : []),
      ...(!parsed.reveal && there.some((r) => r.secret) ? [["show the hidden ones", `foxden settings ${word} --reveal`]] : []),
    ];
    console.log("");
    for (const line of columns(next.map(([say, how]) => [paint(caps, `  ${say}`, "dim"), how!]))) console.log(line);
    console.log("");
    return 0;
  }

  const key = parsed.key!;
  const { kind, secret } = classify(manifest, key);
  const lastKv = lastKvByKey(lines);
  const existing = lastKv.get(key);
  const state = rows.find((r) => r.key === key)?.state ?? "absent";
  // Every write's document says where it landed, as `import`'s always has.
  const where = { product: manifest.id, installDir };
  /** Every result document of a write verb shares this head. */
  const doc = (rest: Record<string, unknown>): Record<string, unknown> => ({ ok: true, ...where, key, kind, secret, ...rest });
  /** The "nothing to do" exit both verbs have: a state, not an event
   * (PRD §4.3), so a 0 with no write and no apply step. */
  const unchanged = (was: string, prose: string): number => {
    if (parsed.json) emitJson(doc({ changed: false, was, apply: "none", restartRequired: false, ...(parsed.dryRun ? { dryRun: true } : {}) }));
    else console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${key} ${paint(caps, `(${kind}, ${prose})`, "dim")}`);
    return 0;
  };
  /** `--dry-run`: the same `would` shape for both verbs, their own sentence. */
  const dryRun = (was: string, how: ApplyHow, sentence: string, warning: string | null = null): number => {
    if (parsed.json) emitJson(doc({ dryRun: true, would: { key, was, changed: true }, apply: how, ...(warning ? { warning } : {}) }));
    else {
      note(sentence, undefined, caps);
      if (warning) note(`foxden settings set: ${warning}`, "warn", caps);
    }
    return 0;
  };

  if (parsed.verb === "get") {
    if (!existing) {
      // The state, not only the sentence: a caller branching on "absent" vs
      // "commented" should not have to read English to tell them apart.
      return failJson(
        parsed.json,
        `foxden settings get: ${key} is not set in ${envPath} (${kind === "unknown" ? "and not in the contract" : kind})`,
        { code: 1, caps: resolvedCaps, extra: { key, kind, state, ...keyFacts(manifest, key) } },
      );
    }
    if (secret && !parsed.reveal) {
      return failJson(parsed.json, `foxden settings get: ${key} is a secret; pass --reveal to print it.`, { caps: resolvedCaps });
    }
    // What the container reads, which is what `$(…)` wants: the file's
    // `APP_URL=https://x   # your domain` used to come back with its comment.
    const value = shownValue(existing.value, parsed.raw);
    if (parsed.json) emitJson({ ok: true, key, kind, secret, value, ...(rows.find((r) => r.key === key)?.duplicate ? { duplicate: true } : {}) });
    else defaultStreams().out(`${value}\n`);
    return 0;
  }

  if (parsed.verb === "unset") {
    const no = unsetRefusal(manifest, key);
    if (no) return failJson(parsed.json, `foxden settings unset: ${no}`, { code: 1, caps: resolvedCaps });
    if (state !== "set" && state !== "blank") return unchanged(state, "already unset");
    // A renamed key is still the product's only copy of the value until its new name is set: dropping the old line
    // first loses it at the next restart (Admin's Google sign-in, had AUTH_GOOGLE_CLIENT_ID gone before GOOGLE_CLIENT_ID).
    const retired = retiredKeysOf(manifest).get(key);
    const renamedTo = retired === undefined ? undefined : renamedTargets(retired.fate).find((next) => rows.find((r) => r.key === next)?.state !== "set");
    if (renamedTo !== undefined) {
      return failJson(
        parsed.json,
        `foxden settings unset: ${key} was renamed to ${renamedTo}, which this .env does not set; ${manifest.title} still runs on the old line, and unsetting it would drop the value at the next restart.\n` +
          `  → move it first: foxden settings get ${key} --reveal | foxden settings set ${renamedTo} --stdin`,
        { code: 1, caps: resolvedCaps },
      );
    }
    // Nothing reads a retired or out-of-contract line (a rename's value already lives under its new name).
    const how = applyOf(manifest, key);
    if (parsed.dryRun) {
      return dryRun(state, how, `foxden settings unset: --dry-run; nothing was written (${key} would go from ${state} to \`# ${key}=\`).`);
    }
    await writeEnv(fs, envPath, [], [key]);
    if (parsed.json) {
      emitJson(doc({ changed: true, was: state, apply: how, restartRequired: how === "restart" }));
      return 0;
    }
    console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${key} ${paint(caps, `(${kind}, unset; the line is now \`# ${key}=\`)`, "dim")}`);
    console.log(
      paint(
        caps,
        how === "restart"
          ? `  ${manifest.title}'s own default applies once the containers restart: foxden restart`
          : `  ${applyAdvice(manifest, how, key, "")}`,
        "dim",
      ),
    );
    return 0;
  }

  // set
  const why = refusal(manifest, key, undefined, existing !== undefined);
  if (why) return failJson(parsed.json, `foxden settings set: ${why}`, { code: 1, caps: resolvedCaps });
  // Both was one silently dropped: stdin won and the typed value vanished.
  if (parsed.stdin && parsed.value !== undefined) {
    return failJson(parsed.json, `foxden settings set: a value and --stdin; give one or the other.`, { caps: resolvedCaps });
  }
  const secretInArgv = (): number =>
    failJson(parsed.json, `foxden settings set: ${key} is a secret and must not appear in argv; pipe it: foxden settings set ${key} --stdin`, { caps: resolvedCaps });
  if (secret && parsed.value !== undefined) return secretInArgv();
  let value: string;
  if (parsed.stdin) {
    value = (await readStdin()).replace(/\r?\n$/, "");
  } else if (parsed.value !== undefined) {
    value = parsed.value;
  } else if (interactive && !parsed.json) {
    // A secret is typed masked (never echoed, never in argv); anything else edited in place.
    const answer = secret
      ? await ask.password({ message: `${key} (a secret, not echoed)` })
      : await ask.text({ message: key, initialValue: existing === undefined ? "" : shownValue(existing.value) });
    if (cancelled(answer)) return 130;
    value = answer;
  } else if (secret) {
    return secretInArgv();
  } else {
    return failJson(parsed.json, `foxden settings set: a value is required (or --stdin).`, { caps: resolvedCaps });
  }
  if (/[\r\n]/.test(value)) {
    return failJson(parsed.json, "foxden settings set: a value cannot contain a newline; .env is one KEY=value per line.", { caps: resolvedCaps });
  }
  // A blank value is not a value. `KEY=` is a SET empty string to Compose:
  // the shape that took Caddy's ACME directory URL to "" and stopped the
  // container from starting: so an optional key is unset instead, out loud,
  // and a required one is refused rather than written into a box that will
  // not come back up. The typed value is literal, so only padding is blank.
  const blank = value.trim() === "";
  if (blank && blankVerdict(manifest, key) === "refuse") {
    return failJson(parsed.json, `foxden settings set: ${unsetRefusal(manifest, key)}`, { code: 1, caps: resolvedCaps });
  }
  // `$` doubled, as Compose collapses it: `pa$word` was written bare and the
  // container read `pa`.
  const stored = composeDollarEscape(value);
  if (!blank) {
    const badShape = valueRefusal(manifest, key, value);
    if (badShape !== null) {
      return failJson(parsed.json, `foxden settings set: ${badShape}`, { code: 1, caps: resolvedCaps });
    }
    const unreadable = readsBackRefusal(key, stored);
    if (unreadable !== null) {
      return failJson(parsed.json, `foxden settings set: ${unreadable}`, { code: 1, caps: resolvedCaps });
    }
  }

  const changed = blank ? state === "set" || state === "blank" : existing === undefined || effectiveValue(existing.value) !== stored;
  const was = blank
    ? changed
      ? "unset"
      : "already unset"
    : !changed
      ? "unchanged"
      : existing === undefined
        ? "added"
        : isBlankValue(existing.value)
          ? "was blank"
          : "replaced";
  if (!changed) return unchanged(was, `${was}, nothing written`);
  const how = applyOf(manifest, key);
  // A pin and the hourly auto-update contradict each other: the loop moves
  // the box to `:latest` whatever `.env` says.
  const autoOn = effectiveValue(lastKv.get("UPDATER_AUTO_UPDATE")?.value ?? "") === "1";
  const warning =
    key === "TAG" && !blank && autoOn
      ? `automatic updates are on, and the next check moves the server past a pin written here.\n  → foxden update --tag ${value}   holds it until a newer build is published`
      : null;
  if (parsed.dryRun) return dryRun(was, how, `foxden settings set: --dry-run; nothing was written (${key} would be ${was}).`, warning);
  if (blank) await writeEnv(fs, envPath, [], [key]);
  else await seedEnv(fs, envPath, [{ key, value: stored }]);
  if (parsed.json) {
    // `restartRequired` is the prose hint below, as a field: a caller that
    // writes a key and stops has left the box running the old value. `apply`
    // says which step does it, since for TAG and UPDATER_* it is not a restart.
    emitJson(doc({ changed: true, was, apply: how, restartRequired: how === "restart", ...(warning ? { warning } : {}) }));
    return 0;
  }
  console.log(`${paint(caps, symbol(caps, "ok"), "ok")} ${key} ${paint(caps, `(${kind}, ${was})`, "dim")}`);
  if (blank) {
    console.log(paint(caps, `  A blank value is not the same as unset, so the line is now \`# ${key}=\`; foxden settings unset says this out loud.`, "dim"));
  }
  console.log(paint(caps, `  ${applyAdvice(manifest, how, key, blank ? "" : value)}`, "dim"));
  if (warning) note(`foxden settings set: ${warning}`, "warn", caps);
  return 0;
}

/** Where the KEY=value text comes from: a file the operator named (or stdin),
 * or the box's own `.env` after they have edited a local copy of it. */
export type ImportSource = { kind: "file"; path: string } | { kind: "editor" };

interface ImportInput {
  caps: Capabilities;
  manifest: Manifest;
  envPath: string;
  /** The box's `.env` as lines: what `edit` hands the editor, byte for byte. */
  lines: readonly EnvLine[];
  kv: readonly KvLine[];
  fs: FsPort;
  localFs: FsPort;
  editor: EditorPort;
  readStdin: () => Promise<string>;
  ask: Ask;
  env: Env;
  source: ImportSource;
  dryRun: boolean;
  json: boolean;
  interactive: boolean;
  /** Set when the verdict rows may settle (M5). */
  settle: RowSettle | null;
}

/**
 * `edit` only: a key whose line the operator DELETED. `import` never removes:
 * a file naming three keys says nothing about the other fifty-two: but an
 * editor is the whole file, so a deleted line has to mean something, and the
 * only honest meaning is unset. Judged by `unsetRefusal`, so deleting the line
 * of a key the product cannot start without refuses the save rather than
 * quietly breaking the box.
 */
export function planRemovals(manifest: Manifest, current: readonly KvLine[], vars: readonly DumpVar[]): ImportRow[] {
  const present = new Set(vars.map((v) => v.key));
  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  for (const line of current) {
    if (present.has(line.key) || seen.has(line.key)) continue;
    seen.add(line.key);
    const { kind, secret } = classify(manifest, line.key);
    const why = unsetRefusal(manifest, line.key);
    rows.push(
      why !== null
        ? { key: line.key, kind, secret, action: "refused", reason: `${why} (its line was deleted)` }
        : { key: line.key, kind, secret, action: "unset" },
    );
  }
  return rows;
}

/** The local scratch copy `edit` opens. Under foxden's own config home rather
 * than a temp dir: it holds the box's secrets for the length of one edit, so it
 * wants a directory this CLI already creates 0700 and can name in an error. */
function scratchPath(env: Env, manifest: Manifest): string {
  return `${requireConfigHome(env)}/foxden/edit/${manifest.id}.env`;
}

/** Fetch → edit → read back. The scratch file is written 0600 and removed on
 * every path out, including a refusal the operator declines to fix. */
async function readEdited(input: ImportInput, seed: string): Promise<{ text: string } | { error: string }> {
  const { localFs, editor, env, manifest, caps } = input;
  let path: string;
  try {
    path = scratchPath(env, manifest);
  } catch (error) {
    return { error: `foxden settings edit: ${(error as Error).message}` };
  }
  await localFs.mkdir(path.slice(0, path.lastIndexOf("/")), 0o700);
  // `finally`, not an unlink per exit: an editor that failed to spawn threw
  // past both, and left a copy of every box secret on the operator's disk.
  try {
    await localFs.writeFile(path, seed, 0o600);
    const { fromEnv } = editorWords(env);
    const argv = editor.argvFor(path);
    console.log(
      paint(
        caps,
        fromEnv
          ? `  opening ${argv[0]} on a local copy of ${input.envPath}; save and quit to apply`
          : `  neither $VISUAL nor $EDITOR is set, so this opens vi on a local copy of ${input.envPath} (\`:wq\` saves, \`:q!\` cancels)`,
        "dim",
      ),
    );
    const code = await editor.edit(path);
    if (code !== 0) return { error: `foxden settings edit: ${argv[0]} exited ${code}; nothing was written.` };
    return { text: await localFs.readFile(path) };
  } finally {
    if (await localFs.exists(path)) await localFs.unlink(path);
  }
}

async function runImport(input: ImportInput): Promise<number> {
  const { caps, manifest, envPath, kv, fs, source, dryRun, json } = input;
  const verb = source.kind === "editor" ? "edit" : "import";
  const label = source.kind === "editor" ? "your edits" : source.path === "-" ? "stdin" : source.path;

  let text: string;
  if (source.kind === "editor") {
    const edited = await readEdited(input, serializeEnv(input.lines));
    if ("error" in edited) return failJson(json, edited.error, { caps });
    text = edited.text;
  } else if (source.path === "-") {
    text = await input.readStdin();
  } else {
    if (!(await input.localFs.exists(source.path))) return failJson(json, `foxden settings import: ${source.path}: no such file`, { caps });
    text = await input.localFs.readFile(source.path);
  }
  const dump = parseEnvDump(text);
  if (dump.problems.length > 0) {
    return failJson(json, `foxden settings ${verb}: ${label} is not KEY=value text:\n` + dump.problems.map((p) => `  ${p}`).join("\n"), { caps });
  }
  if (dump.vars.length === 0) return failJson(json, `foxden settings ${verb}: ${label} has no KEY=value lines.`, { caps });

  // An imported file holds values (dump.ts: "what is written is the value"),
  // so they are `$`-escaped on the way in; `edit` hands back the file's own
  // bytes, already escaped.
  const literal = source.kind === "file";
  const rows = [...planImport(manifest, kv, dump.vars, literal), ...(source.kind === "editor" ? planRemovals(manifest, kv, dump.vars) : [])];
  const counts = tally(rows);
  const refused = rows.filter((r) => r.action === "refused");
  const writes = rows.filter((r) => r.action === "add" || r.action === "replace");
  const unsets = rows.filter((r) => r.action === "unset");
  const written = refused.length === 0 && !dryRun && writes.length + unsets.length > 0;
  const values = new Map(dump.vars.map((v) => [v.key, literal ? composeDollarEscape(v.value) : v.value]));
  if (written) {
    // One read, one atomic write: a mixed change cannot half-apply.
    await writeEnv(
      fs,
      envPath,
      writes.map((r) => ({ key: r.key, value: values.get(r.key)! })),
      unsets.map((r) => r.key),
    );
  }
  const changing = new Set([...writes, ...unsets].map((r) => r.key));
  // Each changed key's own way onto the running box, said once per distinct step.
  const advice = new Set<string>();
  for (const key of changing) {
    const how = applyOf(manifest, key);
    if (how === "restart") advice.add("Running containers still hold the old values. Apply them: foxden restart");
    else if (how !== "none") advice.add(applyAdvice(manifest, how, key, unsets.some((r) => r.key === key) ? "" : shownValue(values.get(key)!)));
  }
  if (advice.size === 0) advice.add(applyAdvice(manifest, "none", "", ""));

  if (json) {
    emitJson({
      ok: refused.length === 0,
      product: manifest.id,
      installDir: manifest.installDir,
      path: envPath,
      source: label,
      dryRun,
      written: written ? writes.length + unsets.length : 0,
      restartRequired: written && [...changing].some((k) => applyOf(manifest, k) === "restart"),
      counts,
      keys: rows.map((r) => ({
        key: r.key,
        kind: r.kind,
        secret: r.secret,
        action: r.action,
        ...(changing.has(r.key) ? { apply: applyOf(manifest, r.key) } : {}),
        ...(r.reason !== undefined ? { reason: r.reason } : {}),
      })),
    });
    return refused.length > 0 ? 1 : 0;
  }

  const summary = (["add", "replace", "unset", "unchanged", "refused"] as const)
    .filter((a) => counts[a] > 0)
    .map((a) => `${counts[a]} ${a === "add" ? "to add" : a === "replace" ? "to replace" : a === "unset" ? "to unset" : a}`)
    .join(", ");
  console.log("");
  console.log(
    `  ${paint(caps, `${manifest.title} config`, "heading")} ${paint(caps, `← ${label} ${dot(caps)} ${plural(rows.length, "key")} ${dot(caps)} ${summary}`, "dim")}`,
  );
  console.log("");
  // Verdict glyph flashed bold by `settleRows`; an unchanged row has none.
  const kindOf = (r: ImportRow): SettleKind | undefined =>
    r.action === "refused" ? "fail" : r.action === "unchanged" ? undefined : "ok";
  const mark = (r: ImportRow): string => {
    const kind = kindOf(r);
    if (kind === undefined) return paint(caps, "·", "dim");
    return paint(caps, symbol(caps, kind), kind === "fail" ? "error" : "ok");
  };
  const lines = columns(
    rows.map((r) => [
      `  ${mark(r)} ${r.key}`,
      paint(caps, r.kind, r.kind === "unknown" ? "warn" : "dim"),
      r.action === "refused"
        ? paint(caps, `refused: ${r.reason}`, "warn")
        : `${r.action}${r.secret ? paint(caps, " (secret)", "dim") : ""}`,
    ]),
  );
  if (input.settle !== null) {
    await settleRows(
      caps,
      lines.map((line, i) => ({ kind: kindOf(rows[i]!), line })),
      input.settle,
    );
  } else {
    for (const line of lines) console.log(line);
  }
  console.log("");
  if (refused.length > 0) {
    note(
      `foxden settings ${verb}: ${refused.length} key${refused.length === 1 ? " is" : "s are"} not yours to set; nothing was written.\n` +
        (source.kind === "editor"
          ? "  → reopen the editor and fix the rows above; `foxden settings list` shows every key's kind"
          : "  → drop them from the file and re-run; `foxden settings list` shows every key's kind"), undefined, caps,
    );
    // Nothing was written, so the operator's edits are gone unless they go
    // back in. Offering the editor again is cheaper than making them retype,
    // and cheaper than leaving a file of production secrets on their disk.
    if (source.kind === "editor" && input.interactive) {
      const again = await input.ask.confirm({ message: "Reopen the editor with your changes?" });
      if (cancelled(again)) return 130;
      if (again) return runImport({ ...input, lines: parseEnv(text) });
    }
    return 1;
  }
  if (dryRun) {
    const would = writes.length + unsets.length;
    note(`foxden settings ${verb}: --dry-run; nothing was written (${would} key${would === 1 ? "" : "s"} would change).`, undefined, caps);
    return 0;
  }
  if (!written) {
    console.log(paint(caps, `  ${envPath} already matches ${label}; nothing rewritten.`, "dim"));
    return 0;
  }
  const changed = writes.length + unsets.length;
  console.log(
    `${paint(caps, symbol(caps, "ok"), "ok")} ${changed} key${changed === 1 ? "" : "s"} written to ${envPath} ${paint(caps, "(0600, atomic)", "dim")}`,
  );
  for (const line of advice) console.log(paint(caps, `  ${line}`, "dim"));
  return 0;
}
