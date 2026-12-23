/**
 * The suite record: the facts more than one product on a box needs, typed once in `/etc/foxden/suite.env`
 * and written into each product's `.env` by `foxden settings sync`.
 *
 * Why a projection and not a compose `env_file`: the compose files are per product and shaped three ways (a whole
 * `env_file: .env`, an allowlist of value-less keys, a hand-assembled `environment:`), the CLI enforces no Compose
 * version (the object form of `env_file: required: false` needs 2.24), a missing file stops a bare short-form
 * `env_file` from starting, and a few products spell a fact differently (Arctic's `AUTH_GOOGLE_ID`, Admin's
 * `SIGNIN_ALLOWED_DOMAINS`), which a compose file cannot rename. A projection works under every one of them, leaves
 * every compose file and every deploy workflow as it is, and keeps the box key out of every product ("no root key
 * is loaded into products"; `SUITE_PROJECTED_KEYS` omits it).
 *
 * The rule that keeps existing boxes booting unchanged: **a value already in a product's `.env` is never replaced**,
 * whatever suite.env says. A blank or missing key is filled; a different value is a conflict, reported in plain
 * words and left alone until the operator chooses (`foxden settings sync --force`, or deleting the product's line).
 *
 * Pure. Never returns a value in a message: every sentence names keys and products, never what they hold.
 */
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { SUITE_PROJECTED_KEYS, suiteFactKeyFor, type SuiteFactKey } from "@codefox/shared/env/suite.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { effectiveValue, readEnvValues } from "./env/parse.ts";
import type { FsPort } from "./ports/fs.ts";
import type { SeedOp } from "./env/seed.ts";
import type { Manifest } from "./manifest/schema.ts";
import { capabilitiesOf, summariseCapabilities, type SettingsSummary } from "./capability-view.ts";

/** Where the box's suite facts live. 0600, foxden-owned, the operator's to read. */
export const SUITE_ENV_PATH = "/etc/foxden/suite.env";

/** A fact whose value is a list: compared as a set, so `a.com,b.com` and `B.com, a.com` agree. */
const LIST_FACTS: ReadonlySet<string> = new Set(["ALLOWED_EMAIL_DOMAINS", "ENTRA_ALLOWED_TENANTS"]);

/** The value as a comparison reads it. */
export function canonicalFact(fact: string, raw: string): string {
  const v = effectiveValue(raw).trim();
  if (!LIST_FACTS.has(fact)) return v;
  return [...new Set(v.split(/[,\s]+/).filter(Boolean).map((s) => s.toLowerCase()))].sort().join(",");
}

/** The keys a product's `.env` contract names: the only keys foxden may write there. */
export function contractKeys(manifest: Manifest): Set<string> {
  return new Set([...manifest.env.map((r) => r.key), ...manifest.unmanaged]);
}

/** One installed product as the projection reads it. */
export interface SuiteProduct {
  id: string;
  name: string;
  /** The keys its manifest names. */
  contract: ReadonlySet<string>;
  /** Its `.env`, raw values by key. */
  env: Readonly<Record<string, string>>;
  /** Its manifest's `email.paired`: the Resend key and the sender reach it together or not at all. */
  mailPaired?: boolean;
}

export type FactState =
  /** The product's `.env` already holds the suite's value. */
  | "agrees"
  /** The product's key is blank or absent: sync fills it. */
  | "fills"
  /** The product holds a different value: left alone. */
  | "conflict"
  /** The product's `.env` contract does not name this fact, so it is not written there. */
  | "not-used"
  /** Half of a pair that is of no use alone (the Resend key and the sender): written once the record holds both. */
  | "waits";

interface FactRow {
  fact: SuiteFactKey;
  product: string;
  /** The key the product reads this fact under. */
  key: string;
  state: FactState;
}

export interface SuiteConflict {
  fact: SuiteFactKey;
  product: string;
  productName: string;
  key: string;
}

export interface SuitePlan {
  ops: Map<string, SeedOp[]>;
  rows: FactRow[];
  conflicts: SuiteConflict[];
}

/** Only the facts the suite record actually holds a value for, in the order `SUITE_PROJECTED_KEYS` lists them. */
export function heldFacts(suite: Readonly<Record<string, string>>): SuiteFactKey[] {
  return SUITE_PROJECTED_KEYS.filter((k) => effectiveValue(suite[k] ?? "").trim() !== "");
}

/**
 * What `sync` writes. `force` also replaces a value the product holds that differs (the operator chose the suite's
 * over the product's); without it a difference is only reported.
 */
export function planSuite(
  suite: Readonly<Record<string, string>>,
  products: readonly SuiteProduct[],
  opts: { force?: boolean } = {},
): SuitePlan {
  const ops = new Map<string, SeedOp[]>();
  const rows: FactRow[] = [];
  const conflicts: SuiteConflict[] = [];
  for (const fact of heldFacts(suite)) {
    const want = effectiveValue(suite[fact]!).trim();
    for (const p of products) {
      const key = suiteFactKeyFor(p.id as AppId, fact);
      if (!p.contract.has(key)) {
        rows.push({ fact, product: p.id, key, state: "not-used" });
        continue;
      }
      const have = effectiveValue(p.env[key] ?? "").trim();
      if (have === "") {
        rows.push({ fact, product: p.id, key, state: "fills" });
        ops.set(p.id, [...(ops.get(p.id) ?? []), { key, value: want }]);
      } else if (canonicalFact(fact, have) === canonicalFact(fact, want)) {
        rows.push({ fact, product: p.id, key, state: "agrees" });
      } else {
        rows.push({ fact, product: p.id, key, state: "conflict" });
        conflicts.push({ fact, product: p.id, productName: p.name, key });
        if (opts.force === true) ops.set(p.id, [...(ops.get(p.id) ?? []), { key, value: want }]);
      }
    }
  }
  for (const p of products) {
    if (p.mailPaired === true) holdHalfMail(p, ops, rows);
    holdLoneSender(p, ops, rows);
  }
  return { ops, rows, conflicts };
}

/**
 * A sender with no Resend key sends nothing, whatever the product: it waits for the key. An install records a sender
 * (Corsac is given the Owner's address as one) long before anybody sets mail up, and every other product then read as
 * lacking a setting it has no use for.
 */
function holdLoneSender(p: SuiteProduct, ops: Map<string, SeedOp[]>, rows: FactRow[]): void {
  const [resend, sender] = MAIL_PAIR.map((f) => suiteFactKeyFor(p.id as AppId, f)) as [string, string];
  const mine = ops.get(p.id) ?? [];
  if (!mine.some((o) => o.key === sender) || mine.some((o) => o.key === resend) || effectiveValue(p.env[resend] ?? "").trim() !== "") return;
  const rest = mine.filter((o) => o.key !== sender);
  if (rest.length > 0) ops.set(p.id, rest);
  else ops.delete(p.id);
  for (const r of rows) if (r.product === p.id && r.key === sender && r.state === "fills") r.state = "waits";
}

/**
 * Library refuses to boot holding a Resend key with no sender, or a sender with no key, so a sync that would leave it
 * holding one of the two writes neither and marks it `waits`. A product already holding one alone is the operator's,
 * and is left to them.
 */
function holdHalfMail(p: SuiteProduct, ops: Map<string, SeedOp[]>, rows: FactRow[]): void {
  const keys = MAIL_PAIR.map((f) => suiteFactKeyFor(p.id as AppId, f));
  const mine = ops.get(p.id) ?? [];
  if (!mine.some((o) => keys.includes(o.key))) return;
  const before = (k: string) => effectiveValue(p.env[k] ?? "").trim() !== "";
  const after = (k: string) => mine.some((o) => o.key === k) || before(k);
  if (before(keys[0]!) !== before(keys[1]!) || after(keys[0]!) === after(keys[1]!)) return;
  const rest = mine.filter((o) => !keys.includes(o.key));
  if (rest.length > 0) ops.set(p.id, rest);
  else ops.delete(p.id);
  for (const r of rows) if (r.product === p.id && keys.includes(r.key) && r.state === "fills") r.state = "waits";
}

const MAIL_PAIR: readonly SuiteFactKey[] = ["RESEND_API_KEY", "EMAIL_FROM"];

export interface DuplicateFact {
  fact: SuiteFactKey;
  /** Product ids that hold a value, grouped: each inner list agrees with itself and differs from the others. */
  groups: string[][];
}

/**
 * The same fact typed into several products. Returns only those that disagree: the silent conflicts the suite record
 * exists to end. A fact with one holder, or whose holders agree, is not a finding (agreement is `adopt`'s to fold).
 */
export function disagreeingFacts(products: readonly SuiteProduct[]): DuplicateFact[] {
  const out: DuplicateFact[] = [];
  for (const fact of SUITE_PROJECTED_KEYS) {
    const byValue = new Map<string, string[]>();
    for (const p of products) {
      const key = suiteFactKeyFor(p.id as AppId, fact);
      if (!p.contract.has(key)) continue;
      const v = canonicalFact(fact, p.env[key] ?? "");
      if (v === "") continue;
      byValue.set(v, [...(byValue.get(v) ?? []), p.id]);
    }
    if (byValue.size > 1) out.push({ fact, groups: [...byValue.values()] });
  }
  return out;
}

/** A fact's plain-words conflict: who holds a different value, which wins, how to settle it. No values. */
export function conflictSentence(c: SuiteConflict): string {
  return (
    `${c.productName} has its own ${c.key}, different from ${c.fact} in ${SUITE_ENV_PATH}. ` +
    `${c.productName} keeps its own: a value in an app's .env wins. ` +
    `To use the suite's, run \`foxden settings sync --force\`; to keep yours, change ${SUITE_ENV_PATH} to match.`
  );
}

/** Two products disagreeing with no suite record to say which is right. */
export function disagreementSentence(d: DuplicateFact, nameOf: (id: string) => string): string {
  const groups = d.groups.map((g) => g.map(nameOf).join(" and "));
  return (
    `${d.fact} is set differently in ${groups.join(" and in ")}. ` +
    `Each app uses its own. If they should match, put the right one in ${SUITE_ENV_PATH} and run \`foxden settings sync --force\`.`
  );
}

/** The display name for a product id, from the registry, falling back to the id. */
export function appName(id: string): string {
  return SUITE_APPS.find((a) => a.id === id)?.name ?? id;
}

/** Shared facts that are secrets: never on argv, never printed, asked masked. */
export const SUITE_SECRET_KEYS: ReadonlySet<string> = new Set([
  "GOOGLE_CLIENT_SECRET",
  "ENTRA_CLIENT_SECRET",
  "RESEND_API_KEY",
  "ANTHROPIC_API_KEY",
  "UPDATER_REGISTRY_TOKEN",
  // No longer a suite fact (AI keys are Admin's alone), but a record written before then may still
  // hold one, and it must never be printed.
  "AI_API_KEY",
]);

/** The shared fact an `init` question answers, so a question the record already answers is not asked again. */
export const STEP_SUITE_FACT: Readonly<Record<string, SuiteFactKey>> = {
  resendApiKey: "RESEND_API_KEY",
  resendFromEmail: "EMAIL_FROM",
  googleClientId: "GOOGLE_CLIENT_ID",
  googleClientSecret: "GOOGLE_CLIENT_SECRET",
  entraClientId: "ENTRA_CLIENT_ID",
  entraClientSecret: "ENTRA_CLIENT_SECRET",
  entraTenantId: "ENTRA_ALLOWED_TENANTS",
  aiApiKey: "ANTHROPIC_API_KEY",
  orgName: "ORG_NAME",
};

export interface AdoptPlan {
  /** Facts the record lacks that every holder agrees on: what `adopt` writes. */
  take: Array<{ key: SuiteFactKey; value: string; holders: string[] }>;
  /** Facts the products hold differently: left for the operator, never guessed. */
  apart: DuplicateFact[];
}

/**
 * What `adopt` records. Only facts the record does not already hold (a record entry is the operator's, adopt never
 * overrides it) and that every product holding them agrees on, even when only one product holds it: the value is then
 * typed once from here on. The products' own `.env` files are not touched; they keep the value they have.
 */
export function planAdopt(record: Readonly<Record<string, string>>, products: readonly SuiteProduct[]): AdoptPlan {
  const apart = disagreeingFacts(products);
  const take: AdoptPlan["take"] = [];
  const holdsKey = (p: SuiteProduct): boolean => effectiveValue(p.env[suiteFactKeyFor(p.id as AppId, "RESEND_API_KEY")] ?? "").trim() !== "";
  const mailSetUp = effectiveValue(record.RESEND_API_KEY ?? "").trim() !== "" || products.some(holdsKey);
  for (const fact of SUITE_PROJECTED_KEYS) {
    // A sender nobody can send from yet is a product's starting value, not a fact the company chose.
    if (fact === "EMAIL_FROM" && !mailSetUp) continue;
    if (effectiveValue(record[fact] ?? "").trim() !== "" || apart.some((d) => d.fact === fact)) continue;
    const holders = products.flatMap((p) => {
      const key = suiteFactKeyFor(p.id as AppId, fact);
      const v = p.contract.has(key) ? effectiveValue(p.env[key] ?? "").trim() : "";
      return v === "" ? [] : [{ id: p.id, v }];
    });
    if (holders.length > 0) take.push({ key: fact, value: holders[0]!.v, holders: holders.map((h) => h.id) });
  }
  return { take, apart };
}

export type { SettingsSummary } from "./capability-view.ts";

/** What is on and what is optional and off: the suite's capability model (`capability-view.ts`) over each product's `.env`, the answer `foxden settings` gives. */
export function settingsSummary(products: readonly SuiteProduct[]): SettingsSummary {
  const views = products.flatMap((p) => capabilitiesOf(p, Object.fromEntries(Object.entries(p.env).map(([k, v]) => [k, effectiveValue(v).trim()]))) ?? []);
  return summariseCapabilities(views);
}

/** The header of a suite record this tool creates. */
export const SUITE_ENV_HEADER =
  "# Shared by every app on this server. `foxden settings sync` writes these into each app's .env.\n" +
  "# A value already in an app's .env wins. Edit with `foxden settings set KEY`.\n";

/** For `config list`: which of this product's keys the suite record also holds, and whether the product agrees. */
export function suiteMarks(record: Readonly<Record<string, string>>, product: SuiteProduct): Map<string, "suite" | "differs"> {
  const marks = new Map<string, "suite" | "differs">();
  for (const r of planSuite(record, [product]).rows) {
    if (r.state === "agrees") marks.set(r.key, "suite");
    else if (r.state === "conflict") marks.set(r.key, "differs");
  }
  return marks;
}

/** The record as the box holds it; empty when there is no file. */
export async function readSuiteRecord(fs: FsPort): Promise<Record<string, string>> {
  if (!(await fs.exists(SUITE_ENV_PATH))) return {};
  return Object.fromEntries([...readEnvValues(await fs.readFile(SUITE_ENV_PATH))].map(([k, v]) => [k, effectiveValue(v)]));
}

