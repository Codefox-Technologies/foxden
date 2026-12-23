import { randomBytes } from "node:crypto";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import type { AdAccountPlatform } from "@/lib/db/schema";
import { CONVERSIONS, LIMITS } from "./limits";
import { AdPlatformError, type Account, type AccountCheck, type AdErrorKind, type AdPlatform, type BatchAnswer, type Conn, type EventAnswer, type HashedRow, type RemoteAccount, type RemoteTarget, type SpendRow } from "./types";

/**
 * The practice platform works only where `PAID_FAKE_DIR` is set (never a deploy key), so a database restored from the
 * preview onto a real box reaches nothing: there a practice account refuses. Files under that folder hold hashes, and
 * a company's name and domain, never an address. What an account does is its `config.practice` script, the last
 * answer repeated.
 */

export interface PracticeScript {
  terms?: "accepted" | "needed";
  eligibility?: "ok" | "exclusions_only" | "not_eligible";
  check?: "ok" | AdErrorKind;
  changes?: Array<"ok" | "partial" | AdErrorKind>;
  /** The list was deleted at the platform: the next ensure makes it anew. */
  listGone?: boolean;
  /** People per call, smaller than the platform's (a test's). */
  batch?: number;
  sends?: Array<"ok" | AdErrorKind>;
  /** Spend: a history still importing beyond this many days back (answered pending). */
  spendPendingDays?: number;
  spendCutShort?: boolean;
}

/** An event as the practice platform keeps it: never an address. */
interface PracticeEvent {
  target: string;
  name: string;
  value: number | null;
  currency: string | null;
  hashed: string | null;
  clicks: string[];
  at: string;
  sentAt: string;
  retracted?: boolean;
}

const PRACTICE_TARGETS: Readonly<Record<AdAccountPlatform, RemoteTarget[]>> = {
  google: [
    { id: "practice-action-customer", name: "Customer (import from clicks)", type: "PURCHASE", active: true },
    { id: "practice-action-signup", name: "Sign-up (import from clicks)", type: "SIGNUP", active: true },
  ],
  meta: [{ id: "practice-pixel-web", name: "Website dataset", type: null, active: true }],
  linkedin: [{ id: "practice-rule-lead", name: "Lead (Conversions API)", type: "LEAD", active: true }],
  microsoft: [{ id: "practice-goal-offline", name: "Offline sale", type: null, active: true }],
};
const rulesFile = (dir: string, accountId: string) => path.join(dir, "targets", `${safe(accountId)}.json`);

export const PRACTICE_CALLS: Array<{ op: string; accountId?: string; listId?: string; rows?: number; at: Date }> = [];

export const PRACTICE_OFF = "This is a practice account, and this server has no practice platform: nothing was sent.";
export const practiceDir = (): string | null => env().PAID_FAKE_DIR ?? null;
export const practiceOn = (): boolean => practiceDir() !== null;

function dirOrRefuse(): string {
  const dir = practiceDir();
  if (!dir) throw new AdPlatformError("forbidden", PRACTICE_OFF);
  return dir;
}

function logCall(op: string, data: Record<string, unknown>, now: Date): void {
  PRACTICE_CALLS.push({ op, ...(data as { accountId?: string; listId?: string; rows?: number }), at: now });
  const dir = practiceDir();
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, "calls.jsonl"), `${JSON.stringify({ op, ...data, at: now.toISOString() })}\n`);
}

export const identityOf = (sent: Record<string, string>): string => sent.em ?? sent.companyEmailDomain ?? JSON.stringify(sent);
const scriptOf = (a: Account): PracticeScript => ((a.config as { practice?: PracticeScript }).practice ?? {});
const safe = (s: string) => s.replace(/[^\w.-]/g, "_");
const listFile = (dir: string, id: string) => path.join(dir, "lists", `${safe(id)}.json`);

interface ListFile {
  id: string;
  account: string;
  platform: AdAccountPlatform;
  name: string;
  kind: "people" | "companies";
  made_at: string;
  members: Record<string, Record<string, string>>;
}
const readList = (dir: string, id: string): ListFile | null => (existsSync(listFile(dir, id)) ? (JSON.parse(readFileSync(listFile(dir, id), "utf8")) as ListFile) : null);
/**
 * The bytes go to a file of their own, then are renamed over the name, so a worker killed mid-write never leaves a
 * torn file a later read fails to parse.
 */
export function writeWhole(file: string, body: string): void {
  const tmp = `${file}.${process.pid}.${randomUUID()}.part`;
  writeFileSync(tmp, body);
  renameSync(tmp, file);
}
const writeList = (dir: string, l: ListFile) => {
  mkdirSync(path.join(dir, "lists"), { recursive: true });
  writeWhole(listFile(dir, l.id), JSON.stringify(l));
};

export const PRACTICE_CODE = "practice-ok";

export function exchange(code: string | null, now: Date): { creds: Record<string, unknown>; label: string } {
  dirOrRefuse();
  if (code !== PRACTICE_CODE) throw new AdPlatformError("invalid", "The practice sign-in did not finish.");
  logCall("sign_in", {}, now);
  return { creds: { token: `practice-${randomBytes(12).toString("hex")}` }, label: "Practice sign-in" };
}

export function practiceAccounts(company: string): RemoteAccount[] {
  const dir = dirOrRefuse();
  const own = path.join(dir, "accounts.json");
  if (existsSync(own)) return JSON.parse(readFileSync(own, "utf8")) as RemoteAccount[];
  const at = { currency: "GBP", timeZone: "Europe/London", loginId: null };
  return [
    { platform: "google", remoteId: "practice-123-456-7890", name: company, ...at },
    { platform: "meta", remoteId: "practice-act_1001", name: `${company} ads`, ...at },
    { platform: "linkedin", remoteId: "practice-508877321", name: company, ...at },
    { platform: "microsoft", remoteId: "practice-ms-9001", name: company, ...at },
  ];
}

export const practicePlatform: AdPlatform = {
  id: "practice",

  async listAccounts(c: Conn): Promise<RemoteAccount[]> {
    logCall("list_accounts", { connection: c.id }, new Date());
    return practiceAccounts(await companyName(getDb()));
  },

  async checkAccount(_c: Conn, a: Account, now: Date): Promise<AccountCheck> {
    logCall("check", { accountId: a.id }, now);
    dirOrRefuse();
    const s = scriptOf(a);
    if (s.check && s.check !== "ok") throw new AdPlatformError(s.check, `The practice platform refused the check (${s.check}).`);
    const at = { currency: (a.config as { currency?: string }).currency ?? "GBP", timeZone: (a.config as { timeZone?: string }).timeZone ?? "Europe/London" };
    const limits = LIMITS[a.platform];
    if (limits.termsTick ? !a.termsTicked : s.terms === "needed") return { ...at, state: "needs_terms", detail: null };
    if (s.eligibility === "not_eligible") return { ...at, state: "not_eligible", detail: "The account is too new to use customer lists." };
    if (s.eligibility === "exclusions_only") return { ...at, state: "exclusions_only", detail: null };
    return { ...at, state: "ready", detail: null };
  },

  async ensureList(_c, a, l, now) {
    if (!practiceDir()) logCall("make_list", { accountId: a.id }, now);
    const dir = dirOrRefuse();
    const have = l.remoteId ? readList(dir, l.remoteId) : null;
    if (have && !scriptOf(a).listGone) return { remoteId: have.id, made: false };
    const id = `practice-list-${randomBytes(6).toString("hex")}`;
    writeList(dir, { id, account: a.id, platform: a.platform, name: l.name, kind: l.kind, made_at: now.toISOString(), members: {} });
    logCall("make_list", { accountId: a.id, listId: id }, now);
    return { remoteId: id, made: true };
  },

  async changePeople(_c, a, listId, op, rows: readonly HashedRow[], now, opts): Promise<BatchAnswer> {
    if (!practiceDir()) logCall(op === "add" ? "add_people" : "remove_people", { accountId: a.id, listId, rows: rows.length }, now);
    const dir = dirOrRefuse();
    const limit = LIMITS[a.platform].audienceBatch;
    if (rows.length > limit) throw new AdPlatformError("invalid", `A batch holds at most ${limit} people.`);
    const script = scriptOf(a);
    const counter = path.join(dir, "lists", `${safe(listId)}.calls`);
    const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
    mkdirSync(path.join(dir, "lists"), { recursive: true });
    writeWhole(counter, String(n + 1));
    const answers = script.changes?.length ? script.changes : ["ok" as const];
    const answer = answers[Math.min(n, answers.length - 1)]!;
    logCall(op === "add" ? "add_people" : "remove_people", { accountId: a.id, listId, rows: rows.length, answer, ...(opts?.limitedDataUse ? { limitedDataUse: true } : {}) }, now);
    if (answer !== "ok" && answer !== "partial") throw new AdPlatformError(answer, `The practice platform refused the batch (${answer}).`);
    const list = readList(dir, listId);
    if (!list) throw new AdPlatformError("gone", "This list was deleted at the practice platform.");
    const refused = answer === "partial" && op === "add" && rows.length ? [{ key: rows[0]!.key, why: "The practice platform could not use this address." }] : [];
    const accepted = rows.filter((r) => !refused.some((x) => x.key === r.key));
    // Like a real platform, it knows people by what was sent (a hash, or a company's name and domain), never by our key.
    for (const r of accepted) {
      if (op === "add") list.members[identityOf(r.sent)] = r.sent;
      else delete list.members[identityOf(r.sent)];
    }
    writeList(dir, list);
    return { accepted: accepted.map((r) => r.key), refused };
  },

  async emptyOrDeleteList(_c, a, listId, now) {
    logCall("delete_list", { accountId: a.id, listId }, now);
    const dir = dirOrRefuse();
    // Google's lists are emptied (its removeAll); the others deleted.
    const list = readList(dir, listId);
    if (!list) return;
    if (a.platform === "google") writeList(dir, { ...list, members: {} });
    else rmSync(listFile(dir, listId), { force: true });
  },

  /** Empty is refused, as the real one refuses a list with no company. */
  async replaceCompanies(_c, a, l, rows, now) {
    if (!practiceDir()) logCall("replace_companies", { accountId: a.id, listId: l.remoteId ?? undefined, rows: rows.length }, now);
    const dir = dirOrRefuse();
    if (a.platform !== "linkedin") throw new AdPlatformError("invalid", "Only LinkedIn takes a company list.");
    if (!rows.length) throw new AdPlatformError("invalid", "A company list needs at least one company.");
    const script = scriptOf(a);
    const have = l.remoteId && !script.listGone ? readList(dir, l.remoteId) : null;
    const id = have?.id ?? `practice-list-${randomBytes(6).toString("hex")}`;
    const counter = path.join(dir, "lists", `${safe(id)}.calls`);
    const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
    mkdirSync(path.join(dir, "lists"), { recursive: true });
    writeWhole(counter, String(n + 1));
    const answers = script.changes?.length ? script.changes : ["ok" as const];
    const answer = answers[Math.min(n, answers.length - 1)]!;
    logCall("replace_companies", { accountId: a.id, listId: id, rows: rows.length, answer }, now);
    if (answer !== "ok" && answer !== "partial") throw new AdPlatformError(answer, `The practice platform refused the list (${answer}).`);
    writeList(dir, { id, account: a.id, platform: a.platform, name: l.name, kind: "companies", made_at: have?.made_at ?? now.toISOString(), members: Object.fromEntries(rows.map((r) => [identityOf(r.sent), r.sent])) });
    return { remoteId: id, made: !have };
  },

  async listTargets(_c, a, now) {
    logCall("list_targets", { accountId: a.id }, now);
    const dir = dirOrRefuse();
    const made = existsSync(rulesFile(dir, a.id)) ? (JSON.parse(readFileSync(rulesFile(dir, a.id), "utf8")) as RemoteTarget[]) : [];
    return [...PRACTICE_TARGETS[a.platform], ...made];
  },

  async makeRule(_c, a, r, now) {
    logCall("make_rule", { accountId: a.id }, now);
    const dir = dirOrRefuse();
    if (a.platform !== "linkedin") throw new AdPlatformError("invalid", "Only LinkedIn's rules are made here.");
    const rule: RemoteTarget = { id: `practice-rule-${randomBytes(4).toString("hex")}`, name: r.name, type: r.type, active: true };
    const have = existsSync(rulesFile(dir, a.id)) ? (JSON.parse(readFileSync(rulesFile(dir, a.id), "utf8")) as RemoteTarget[]) : [];
    mkdirSync(path.join(dir, "targets"), { recursive: true });
    writeWhole(rulesFile(dir, a.id), JSON.stringify([...have, rule]));
    return rule;
  },

  /**
   * Each event is kept once by its id (a repeat answers "sent" and is not counted again), never older than the
   * platform's window, Google's never without its click id nor sooner than six hours after it.
   */
  async sendEvents(_c, a, target, events, now) {
    if (!practiceDir()) logCall("send_events", { accountId: a.id, rows: events.length }, now);
    const dir = dirOrRefuse();
    const script = scriptOf(a);
    const counter = path.join(dir, "events", `${safe(a.id)}.calls`);
    mkdirSync(path.join(dir, "events"), { recursive: true });
    const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
    writeWhole(counter, String(n + 1));
    const answers = script.sends?.length ? script.sends : ["ok" as const];
    const answer = answers[Math.min(n, answers.length - 1)]!;
    logCall("send_events", { accountId: a.id, target: target.id, rows: events.length, answer }, now);
    if (answer !== "ok") throw new AdPlatformError(answer, `The practice platform refused the events (${answer}).`);
    const file = path.join(dir, "events", `${safe(a.id)}.json`);
    const kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, PracticeEvent>) : {};
    const limits = CONVERSIONS[a.platform];
    const out = events.map((e): EventAnswer => {
      if (now.getTime() - e.time.getTime() > limits.maxEventAgeDays * 86_400_000) return { id: e.id, state: "refused", detail: `${LIMITS[a.platform].company} takes events up to ${limits.maxEventAgeDays} days old.` };
      if (!limits.byAddress && !limits.clicks.some((k) => e.clickIds[k])) return { id: e.id, state: "refused", detail: `${LIMITS[a.platform].company} takes an event only with its own click id.` };
      kept[e.id] ??= { target: target.id, name: e.name, value: e.value, currency: e.currency, hashed: e.emailSha256, clicks: Object.keys(e.clickIds), at: e.time.toISOString(), sentAt: now.toISOString() };
      return { id: e.id, state: "sent", detail: null };
    });
    writeWhole(file, JSON.stringify(kept));
    return out;
  },

  async correctEvent(_c, a, eventId, change, now) {
    logCall("correct_event", { accountId: a.id }, now);
    const dir = dirOrRefuse();
    if (!CONVERSIONS[a.platform].corrections) return "not_supported";
    const file = path.join(dir, "events", `${safe(a.id)}.json`);
    const kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, PracticeEvent>) : {};
    const e = kept[eventId];
    if (!e) throw new AdPlatformError("gone", "The practice platform has no such event.");
    if (change === "retract") e.retracted = true;
    else Object.assign(e, { value: change.value, currency: change.currency });
    writeWhole(file, JSON.stringify(kept));
    return "done";
  },

  /**
   * Each day's figures are worked out from the day and the campaign, the same every read, so a re-read changes nothing.
   * `spendPendingDays` answers like a history still importing.
   */
  async readSpend(_c, a, from, to, now, opts) {
    logCall("read_spend", { accountId: a.id }, now);
    const dir = dirOrRefuse();
    const own = path.join(dir, "spend", `${safe(a.id)}.json`);
    const currency = (a.config as { currency?: string }).currency ?? "GBP";
    const days: string[] = [];
    for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d = new Date(d.getTime() + 86_400_000)) days.push(d.toISOString().slice(0, 10));
    const pendingDays = scriptOf(a).spendPendingDays;
    const cutoff = pendingDays ? new Date(now.getTime() - pendingDays * 86_400_000).toISOString().slice(0, 10) : null;
    const inRange = (day: string) => day >= from && day <= to && (!cutoff || day >= cutoff);
    if (existsSync(own)) {
      const rows = (JSON.parse(readFileSync(own, "utf8")) as Array<Omit<SpendRow, "costMicros"> & { costMicros: string }>).map((r) => ({ ...r, costMicros: BigInt(r.costMicros) }));
      // `spendCutShort`: a run reads one campaign at a time (in id order after `after`), as a sliced read does.
      if (scriptOf(a).spendCutShort) {
        const ids = [...new Set(rows.map((r) => r.campaignRemoteId))].sort().filter((id) => !opts?.after || id > opts.after);
        const one = ids[0] ?? null;
        return { rows: rows.filter((r) => inRange(r.day) && r.campaignRemoteId === one), pendingFrom: null, ...(ids.length > 1 ? { incomplete: true, next: one } : {}) };
      }
      return { rows: rows.filter((r) => inRange(r.day)), pendingFrom: cutoff && from < cutoff ? from : null };
    }
    const label = LIMITS[a.platform].label;
    const campaigns = [
      { id: `${a.remoteId}-c1`, name: `${label} practice: brand search`, status: "Active" },
      { id: `${a.remoteId}-c2`, name: `${label} practice: open day`, status: "Active" },
    ];
    const rows: SpendRow[] = [];
    for (const day of days.filter(inRange)) {
      const n = Math.floor(new Date(`${day}T00:00:00Z`).getTime() / 86_400_000);
      campaigns.forEach((c, i) => {
        const units = ((n * 7 + i * 13 + a.remoteId.length) % 37) + 8;
        rows.push({ campaignRemoteId: c.id, campaignName: c.name, status: c.status, day, currency, costMicros: BigInt(units) * 1_250_000n, impressions: units * 120, clicks: units * 3 });
      });
    }
    return { rows, pendingFrom: cutoff && from < cutoff ? from : null };
  },

  async listSize(_c, a, listId, now) {
    logCall("read_size", { accountId: a.id, listId }, now);
    const dir = dirOrRefuse();
    const list = readList(dir, listId);
    if (!list) return null;
    const limits = LIMITS[a.platform];
    if (now.getTime() - new Date(list.made_at).getTime() < 24 * 3_600_000) return { words: `Building: ${limits.label} takes ${limits.matchWait} to match`, value: null, building: true };
    const matched = Math.floor((Object.keys(list.members).length * 0.6) / 10) * 10;
    return { words: `${matched} matched`, value: matched, building: false };
  },
};

