import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { revenueSettings, trackedSites, users } from "@/lib/db/schema";
import type { AskRule, UnknownRule } from "@/lib/db/schema/revenue";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { scoringPrivacyParagraph } from "@/lib/scoring/privacy";
import { collectPrivacyWords, countryPrivacyWords, estimatePrivacyWords } from "@/lib/analytics/words";
import { REGION_NAMES } from "./regions";
import { forgetSites } from "./sites";
import { CARD_WORD_LABELS, CARD_WORD_LIMITS, cookieMonths, DEFAULT_CARD_WORDS, DEFAULT_KNOWN_LINE, DEFAULT_WORDS_VERSION, KNOWN_LINE_LABEL, KNOWN_LINE_MAX, KNOWN_NEEDS_YES_LABEL, RULE_WORDS, RULES_REFUSE, UNKNOWN_RULE_WORDS, type CardWords } from "./words";

/**
 * While the hold is on a tool's raise waits for a person (a region to tell, any word or the notice's address changed,
 * joining from emails on, click ids on, a longer keeping period); a lowering, and the tagging of email links, apply
 * at once. A null word is Growth's default.
 */

export type RevenueSettingsRow = typeof revenueSettings.$inferSelect;

/** A rule set as a tool and a form give it: each key optional, `words` each a string or null for the default. */
export interface RulesInput {
  rule_eu?: unknown;
  rule_uk?: unknown;
  rule_elsewhere?: unknown;
  rule_unknown?: unknown;
  words?: Partial<Record<keyof CardWords, unknown>>;
  privacy_url?: unknown;
  visits_keep_months?: unknown;
  join_from_email?: unknown;
  tag_email_links?: unknown;
  keep_click_ids?: unknown;
  honour_gpc?: unknown;
  known_needs_yes?: unknown;
  known_line?: unknown;
  note?: unknown;
}

/** The columns a rule set touches, by the key a tool names (the words' keys are the card's, camel case). */
const RULE_COLUMNS = { rule_eu: "ruleEu", rule_uk: "ruleUk", rule_elsewhere: "ruleElsewhere" } as const;
const WORD_KEYS = Object.keys(DEFAULT_CARD_WORDS) as Array<keyof CardWords>;
/** One key given: its value, whether it raises, and `same` when the row already holds it (it then only settles an ask). */
type Change = { key: string; column: keyof RevenueSettingsRow; value: unknown; raise: boolean; same?: boolean };

/** A database emptied by hand gets the row back with every default, so no reader ever finds none. */
export async function getRevenueSettings(dbx: DbOrTx): Promise<RevenueSettingsRow> {
  const [row] = await dbx.select().from(revenueSettings).where(eq(revenueSettings.id, "default")).limit(1);
  if (row) return row;
  await dbx.insert(revenueSettings).values({ id: "default" }).onConflictDoNothing();
  const [made] = await dbx.select().from(revenueSettings).where(eq(revenueSettings.id, "default")).limit(1);
  return made!;
}

async function lockedSettings(tx: DbOrTx): Promise<RevenueSettingsRow> {
  await getRevenueSettings(tx);
  const [row] = await tx.select().from(revenueSettings).where(eq(revenueSettings.id, "default")).for("update").limit(1);
  return row!;
}

export function cardWords(row: Pick<RevenueSettingsRow, keyof CardWords>): CardWords {
  return Object.fromEntries(WORD_KEYS.map((k) => [k, row[k] ?? DEFAULT_CARD_WORDS[k]])) as unknown as CardWords;
}

/**
 * While forms and surveys know a visitor only after a yes that says so (`known_needs_yes`), the sentence that says so
 * follows the remember question's line and the notice's.
 */
export function shownCardWords(row: Pick<RevenueSettingsRow, keyof CardWords | "knownNeedsYes" | "knownLine">): CardWords {
  const words = cardWords(row);
  if (!row.knownNeedsYes) return words;
  const line = row.knownLine ?? DEFAULT_KNOWN_LINE;
  return { ...words, rememberBody: `${words.rememberBody} ${line}`, noticeBody: `${words.noticeBody} ${line}` };
}

/**
 * What visitors were shown, as a version a remembered browser's yes keeps: Growth's defaults are
 * `DEFAULT_WORDS_VERSION`. The forms sentence is in it only while it is shown, so turning it on is new words and
 * turning it off is the old.
 */
export function wordsVersionOf(row: Pick<RevenueSettingsRow, keyof CardWords | "privacyUrl" | "knownNeedsYes" | "knownLine">): string {
  if (WORD_KEYS.every((k) => row[k] === null) && !row.privacyUrl && !row.knownNeedsYes) return DEFAULT_WORDS_VERSION;
  return `w${createHash("sha256").update(stable({ words: shownCardWords(row), privacy: row.privacyUrl })).digest("hex").slice(0, 12)}`;
}

const flag = (raw: unknown): boolean | null => (typeof raw === "boolean" ? raw : raw === "true" || raw === "on" ? true : raw === "false" || raw === "off" ? false : null);

function readChanges(row: RevenueSettingsRow, input: RulesInput): Change[] | Refused {
  const out: Change[] = [];
  for (const [key, column] of Object.entries(RULE_COLUMNS) as Array<[keyof typeof RULE_COLUMNS, "ruleEu" | "ruleUk" | "ruleElsewhere"]>) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (raw !== "ask" && raw !== "tell") return { error: RULES_REFUSE.rule(REGION_NAMES[key.slice(5) as "eu"]) };
    out.push({ key, column, value: raw, raise: raw === "tell", same: raw === row[column] });
  }
  if (input.rule_unknown !== undefined) {
    const raw = input.rule_unknown;
    if (raw !== "ask" && raw !== "elsewhere") return { error: RULES_REFUSE.unknownRule };
    out.push({ key: "rule_unknown", column: "ruleUnknown", value: raw, raise: raw === "elsewhere", same: raw === row.ruleUnknown });
  }
  for (const key of WORD_KEYS) {
    if (!input.words || !(key in input.words)) continue;
    const raw = input.words[key];
    const value = raw === null || (typeof raw === "string" && !raw.trim()) ? null : typeof raw === "string" ? raw.trim() : undefined;
    if (value === undefined || (value !== null && value.length > CARD_WORD_LIMITS[key])) return { error: RULES_REFUSE.word(CARD_WORD_LABELS[key], CARD_WORD_LIMITS[key]) };
    // The default said again is the default.
    const stored = value === DEFAULT_CARD_WORDS[key] ? null : value;
    out.push({ key: `words.${key}`, column: key, value: stored, raise: true, same: stored === row[key] });
  }
  if (input.privacy_url !== undefined) {
    const raw = typeof input.privacy_url === "string" ? input.privacy_url.trim() : input.privacy_url === null ? "" : null;
    if (raw === null || (raw && (!/^https:\/\/[^\s]+$/.test(raw) || raw.length > 2000))) return { error: RULES_REFUSE.privacy };
    const value = raw || null;
    out.push({ key: "privacy_url", column: "privacyUrl", value, raise: value !== null, same: value === row.privacyUrl });
  }
  if (input.visits_keep_months !== undefined) {
    // Null (or "until_deleted", or empty) keeps visits until someone deletes them.
    const raw = input.visits_keep_months;
    const n = raw === null || raw === "" || raw === "until_deleted" ? null : Number(raw);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 25)) return { error: RULES_REFUSE.keep };
    const was = row.visitsKeepMonths;
    out.push({ key: "visits_keep_months", column: "visitsKeepMonths", value: n, raise: was !== null && (n === null || n > was), same: n === was });
  }
  for (const [key, column, what, raises] of [
    ["join_from_email", "joinFromEmail", "joining visitors from your emails", true],
    ["tag_email_links", "tagEmailLinks", "adding campaign tags to links to your sites", false],
    ["keep_click_ids", "keepClickIds", "keeping ad click ids", true],
    // Off collects more (a browser's no is no longer read as one): the raise is turning it off.
    ["honour_gpc", "honourGpc", "treating Global Privacy Control as a no", false],
    // Off knows more people (every remembered, joined browser): the raise is turning it off.
    ["known_needs_yes", "knownNeedsYes", "asking a yes that names forms and surveys", false],
  ] as const) {
    if (input[key] === undefined) continue;
    const value = flag(input[key]);
    if (value === null) return { error: RULES_REFUSE.flag(what) };
    out.push({ key, column, value, raise: key === "honour_gpc" || key === "known_needs_yes" ? !value : raises && value, same: value === row[column] });
  }
  if (input.known_line !== undefined) {
    const raw = input.known_line;
    const value = raw === null || (typeof raw === "string" && !raw.trim()) ? null : typeof raw === "string" ? raw.trim() : undefined;
    if (value === undefined || (value !== null && value.length > KNOWN_LINE_MAX)) return { error: RULES_REFUSE.word(KNOWN_LINE_LABEL, KNOWN_LINE_MAX) };
    const stored = value === DEFAULT_KNOWN_LINE ? null : value;
    out.push({ key: "known_line", column: "knownLine", value: stored, raise: true, same: stored === row.knownLine });
  }
  return out;
}

async function aSiteRemembers(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(trackedSites)
    .where(and(isNull(trackedSites.archivedAt), sql`${trackedSites.needsPrivacyNotice}`, sql`(${trackedSites.mode} = 'remember' OR ${trackedSites.askedMode} = 'remember')`));
  return (row?.n ?? 0) > 0;
}

type Asked = Record<string, unknown>;
const columnOf = (key: string): keyof RevenueSettingsRow =>
  key.startsWith("words.")
    ? (key.slice(6) as keyof CardWords)
    : ((RULE_COLUMNS as Record<string, keyof RevenueSettingsRow>)[key] ??
      ({ rule_unknown: "ruleUnknown", privacy_url: "privacyUrl", visits_keep_months: "visitsKeepMonths", join_from_email: "joinFromEmail", tag_email_links: "tagEmailLinks", keep_click_ids: "keepClickIds", honour_gpc: "honourGpc", known_needs_yes: "knownNeedsYes", known_line: "knownLine" } as Record<string, keyof RevenueSettingsRow>)[key]!);

/** What a person's Release of the rules carries: the asked changes exactly as read. */
export function rulesAskFingerprint(row: Pick<RevenueSettingsRow, "askedRules" | "askedAt">): string {
  return createHash("sha256")
    .update(stable({ rules: row.askedRules, at: row.askedAt?.toISOString() ?? null }))
    .digest("hex")
    .slice(0, 16);
}

export function ruleChangeWords(row: RevenueSettingsRow, key: string, value: unknown): string {
  if (key in RULE_COLUMNS) {
    const was = row[RULE_COLUMNS[key as keyof typeof RULE_COLUMNS]] as AskRule;
    return `${REGION_NAMES[key.slice(5) as "eu"]}: ${RULE_WORDS[was].label}, then ${RULE_WORDS[value as AskRule].label}`;
  }
  if (key === "rule_unknown") return `${REGION_NAMES.unknown}: ${UNKNOWN_RULE_WORDS[row.ruleUnknown].label}, then ${UNKNOWN_RULE_WORDS[value as UnknownRule].label}`;
  if (key.startsWith("words.")) {
    const k = key.slice(6) as keyof CardWords;
    return `${CARD_WORD_LABELS[k]}: "${(value as string | null) ?? DEFAULT_CARD_WORDS[k]}"`;
  }
  if (key === "privacy_url") return value ? `Privacy notice: ${value}` : "No privacy notice";
  if (key === "visits_keep_months") return `Visits kept: ${keptWords(row.visitsKeepMonths)}, then ${keptWords(value as number | null)}`;
  if (key === "join_from_email") return value ? "Join visitors from your emails: on" : "Join visitors from your emails: off";
  if (key === "keep_click_ids") return value ? "Keep ad click ids for 90 days: on" : "Keep ad click ids: off";
  if (key === "honour_gpc") return value ? "Treat Global Privacy Control as a no: on" : "Treat Global Privacy Control as a no: off";
  if (key === "tag_email_links") return value ? "Add campaign tags to links to your sites: on" : "Add campaign tags to links to your sites: off";
  if (key === "known_needs_yes") return `${KNOWN_NEEDS_YES_LABEL}: ${value ? "on" : "off"}`;
  if (key === "known_line") return `${KNOWN_LINE_LABEL}: "${(value as string | null) ?? DEFAULT_KNOWN_LINE}"`;
  return key;
}

/** A keeping period in words: "13 months", "until deleted". */
export const keptWords = (months: number | null): string => (months === null ? "until deleted" : months === 1 ? "1 month" : `${months} months`);

export type RulesAnswer = { rules: RevenueSettingsRow; applied: string[]; asked: string[] };

/** Who asked: their name, and whether they are an agent; null for nobody known. */
export async function askerOf(dbx: DbOrTx, id: string | null): Promise<{ name: string; agent: boolean } | null> {
  if (!id) return null;
  const [row] = await dbx.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, id)).limit(1);
  return row ? { name: row.name, agent: row.kind === "agent" } : null;
}

const nameOf = async (dbx: DbOrTx, id: string) => (await dbx.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1))[0]?.name ?? "Someone";

/**
 * What lowers applies at once; what raises, through a tool while the hold is on, waits for a person in `asked_rules`.
 * A change a person makes to a key that waits settles that key's ask.
 */
export async function setTrackingRules(db: Db, by: User, input: RulesInput, via: Via): Promise<Refused | RulesAnswer> {
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const done = await db.transaction((tx) => setTrackingRulesIn(tx, by, input, via));
  if (!("error" in done)) forgetSites();
  return done;
}

/** In the caller's transaction; the caller forgets the sites' cache once it committed (`forgetSites`). */
export async function setTrackingRulesIn(tx: Tx, by: User, input: RulesInput, via: Via): Promise<Refused | RulesAnswer> {
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const row = await lockedSettings(tx);
  const changes = readChanges(row, input);
  if ("error" in changes) return changes;
  // Global Privacy Control off widens who is remembered, joined and sent to ads: always a person's, on the screen.
  if (via === "tool" && changes.some((c) => c.key === "honour_gpc" && c.value === false && !c.same)) return { error: RULES_REFUSE.gpcByTool };
  if (changes.some((c) => c.key === "privacy_url" && c.value === null && !c.same) && (await aSiteRemembers(tx))) return { error: RULES_REFUSE.privacyInUse };
  const ask = await mustAsk(tx, by, via);
  const asked: Asked = { ...(row!.askedRules ?? {}) };
  const set: Record<string, unknown> = {};
  const applied: string[] = [];
  const nowAsked: string[] = [];
  for (const c of changes) {
    // The latest word on a key wins: saying what the row already holds withdraws an ask for anything else.
    if (c.same) {
      delete asked[c.key];
      continue;
    }
    if (c.raise && ask) {
      asked[c.key] = c.value;
      nowAsked.push(c.key);
    } else {
      set[c.column] = c.value;
      applied.push(c.key);
      delete asked[c.key];
    }
  }
  // A key asked for that the row now holds anyway is settled.
  for (const key of Object.keys(asked)) if (row![columnOf(key)] === asked[key]) delete asked[key];
  const next = { ...row!, ...set } as RevenueSettingsRow;
  const wordsMoved = applied.some((k) => k.startsWith("words.") || k === "privacy_url" || k === "known_needs_yes" || k === "known_line");
  const keys = Object.keys(asked);
  const now = new Date();
  const askUpdate = keys.length
    ? nowAsked.length
      ? { askedRules: asked, askedAt: now, askedBy: by.id, askNote: typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 500) : null, sentBackNote: null }
      : { askedRules: asked }
    : { askedRules: null, askedAt: null, askedBy: null, askNote: null };
  const [saved] = await tx
    .update(revenueSettings)
    .set({ ...(set as Partial<RevenueSettingsRow>), ...(wordsMoved ? { wordsVersion: wordsVersionOf(next) } : {}), ...askUpdate, updatedBy: by.id, updatedAt: now })
    .where(eq(revenueSettings.id, "default"))
    .returning();
  if (applied.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracking.rules_changed", targetType: "settings", meta: { fields: applied.join(",") } });
  if (nowAsked.length) {
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracking.rules_asked", targetType: "settings", meta: { fields: nowAsked.join(",") } });
    await tellManagers(tx, {
      topic: "asks",
      tone: "warning",
      title: `${await nameOf(tx, by.id)} asks to change the rules for asking`,
      body: `${nowAsked.map((k) => ruleChangeWords(row!, k, asked[k])).join(". ")}. It waits for you: release it, or send it back with a reason.`,
      href: "/settings/tracking",
      groupKey: "tracking_rules",
    });
  }
  return { rules: saved!, applied, asked: nowAsked };
}

/** The longest send back reason the rules' ask keeps (the review drawer refuses a longer one before its Undo window). */
export const RULES_SEND_BACK_MAX = 300;

/** A person's answer to the rules a tool asked for (a manager, never an agent): Release applies them, Send back closes the ask. */
export async function answerRulesAsk(db: Db, by: User, answer: { release: true; fingerprint?: unknown } | { sendBack: unknown }): Promise<Refused | RevenueSettingsRow> {
  if (by.kind === "agent") return { error: RULES_REFUSE.personOnly };
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const reason = "sendBack" in answer ? (typeof answer.sendBack === "string" ? answer.sendBack.trim() : "") : null;
  if (reason !== null && !reason) return { error: RULES_REFUSE.sayWhy };
  const done = await db.transaction(async (tx): Promise<Refused | RevenueSettingsRow> => {
    const row = await lockedSettings(tx);
    if (!row.askedRules || !row.askedAt) return { error: RULES_REFUSE.noLongerWaiting };
    const now = new Date();
    const closed = { askedRules: null, askedAt: null, askedBy: null, askNote: null };
    if (reason === null) {
      if (!("release" in answer) || answer.fingerprint !== rulesAskFingerprint(row)) return { error: RULES_REFUSE.changed };
      const set = Object.fromEntries(Object.entries(row.askedRules).map(([k, v]) => [columnOf(k), v]));
      const next = { ...row, ...set } as RevenueSettingsRow;
      const [saved] = await tx
        .update(revenueSettings)
        .set({ ...(set as Partial<RevenueSettingsRow>), wordsVersion: wordsVersionOf(next), ...closed, sentBackNote: null, updatedBy: by.id, updatedAt: now })
        .where(eq(revenueSettings.id, "default"))
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracking.rules_released", targetType: "settings", meta: { fields: Object.keys(row.askedRules).join(","), asked_by: row.askedBy } });
      await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} released your change to the rules for asking`, href: "/settings/tracking", groupKey: "tracking_rules" }, by.id);
      return saved!;
    }
    const [saved] = await tx.update(revenueSettings).set({ ...closed, sentBackNote: reason.slice(0, RULES_SEND_BACK_MAX), updatedAt: now }).where(eq(revenueSettings.id, "default")).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracking.rules_sent_back", targetType: "settings" });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your change to the rules for asking`, body: reason.slice(0, RULES_SEND_BACK_MAX), href: "/settings/tracking", groupKey: "tracking_rules" }, by.id);
    return saved!;
  });
  if (!("error" in done)) forgetSites();
  return done;
}

const list = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Each setting's effect is named, so the words change when a setting does. */
export async function privacyWords(dbx: DbOrTx): Promise<{ paragraphs: string[]; text: string }> {
  const [row, company, sites] = await Promise.all([
    getRevenueSettings(dbx),
    companyName(dbx),
    dbx
      .select({
        hosts: trackedSites.hosts,
        mode: trackedSites.mode,
        clicksAfterYes: trackedSites.clicksAfterYes,
        rememberAfterYes: trackedSites.rememberAfterYes,
        viewsOnly: trackedSites.viewsOnly,
        noCountries: trackedSites.noCountries,
        regions: trackedSites.regions,
        collectEvents: trackedSites.collectEvents,
        collectAuto: trackedSites.collectAuto,
        collectEngagement: trackedSites.collectEngagement,
      })
      .from(trackedSites)
      .where(isNull(trackedSites.archivedAt)),
  ]);
  const live = sites.filter((s) => s.mode !== "off");
  const where = list((live.length ? live : sites).flatMap((s) => s.hosts)) || "our website";
  const remembers = live.some((s) => s.mode === "remember");
  const estimating = live.filter((s) => !s.viewsOnly);
  const growth = new URL(env().BASE_URL).host;
  const asked = (["eu", "uk", "elsewhere"] as const).filter((r) => row[RULE_COLUMNS[`rule_${r}`]] === "ask").map((r) => (r === "elsewhere" ? "everywhere else" : REGION_NAMES[r].replace(/^The /, "the ")));
  const told = (["eu", "uk", "elsewhere"] as const).filter((r) => row[RULE_COLUMNS[`rule_${r}`]] === "tell").map((r) => (r === "elsewhere" ? "everywhere else" : REGION_NAMES[r].replace(/^The /, "the ")));
  const p: string[] = [];
  p.push(
    `On ${where}, ${company} counts which pages are opened and how visitors found us (the site a visit came from, the campaign tags in a link, and whether it came from an ad), with a script served from ${growth}, run by ${company} itself. Counting stores nothing on your device and keeps nothing that says who you are: your address and your browser's details are read only to stop automated traffic${
      [estimating.length ? "to tell one day's visits of one visitor apart" : "", live.some((s) => !s.noCountries) ? "to look up your country" : ""]
        .filter(Boolean)
        .map((w) => `, ${w}`)
        .join("")
        .replace(/, ([^,]*)$/, " and $1")
    }, and are not kept.`,
  );
  if (estimating.length) p.push(estimatePrivacyWords(estimating.length === live.length ? null : list(estimating.flatMap((s) => s.hosts))));
  const placing = live.filter((s) => !s.noCountries);
  if (placing.length) p.push(countryPrivacyWords(placing.length === live.length ? null : list(placing.flatMap((s) => s.hosts)), placing.some((s) => s.regions)));
  const collecting = collectPrivacyWords({
    events: live.some((s) => s.collectEvents),
    outbound: live.some((s) => s.collectAuto.includes("outbound")),
    download: live.some((s) => s.collectAuto.includes("download")),
    form: live.some((s) => s.collectAuto.includes("form")),
    notFound: live.some((s) => s.collectAuto.includes("not_found")),
    engagement: live.some((s) => s.collectEngagement),
  });
  if (collecting.length) p.push(collecting.join(" "));
  p.push(
    [
      asked.length ? `Visitors in ${list(asked)} are asked before anything is counted, and nothing is sent until they say yes.` : "",
      told.length ? `Visitors in ${list(told)} are counted at once, with nothing stored on their device, and may say no at any time, free, through Privacy choices on our site.` : "",
      `Where you are is read from your browser's time zone, never from your address; a time zone we cannot place is ${
        row.ruleUnknown === "ask" ? "asked first" : row.ruleElsewhere === "ask" ? "asked first, as everywhere else is" : "counted as everywhere else is"
      }.`,
    ]
      .filter(Boolean)
      .join(" "),
  );
  if (remembers) {
    // Told visitors on a site that does not wait for a yes are remembered from the first page.
    const remembering = live.filter((s) => s.mode === "remember");
    const noticeSites = told.length ? remembering.filter((s) => !s.rememberAfterYes) : [];
    const lead = noticeSites.length
      ? `On ${list(noticeSites.flatMap((s) => s.hosts))}, visitors in ${list(told)} are remembered from their first page, and a notice tells them so, with a No that stops it. ${
          asked.length || noticeSites.length < remembering.length ? "Anyone else is remembered only if they say yes. " : ""
        }A remembered browser keeps`
      : "If you say yes to being remembered, your browser keeps";
    p.push(
      `${lead} a random number in a cookie named _gv on our site's domain for up to ${cookieMonths(row.visitsKeepMonths)} months, so we can see your visits together. ${
        row.joinFromEmail ? "If you sign up on one of our forms, or open a link in one of our emails, we connect those visits to you." : "If you sign up on one of our forms, we connect those visits to you."
      } ${
        row.joinFromEmail
          ? "If someone else opens a link in an email we sent you, within a week of our sending it, before you do, on a browser our site remembers, that browser's visits are connected to you. "
          : ""
      }The browser you sign up on is connected to you at once when the sign-up adds you; if we knew your address already, only once you press the link in the email that names that sign-up. ${row.visitsKeepMonths === null ? "We keep remembered visits until we delete them." : `We keep remembered visits for ${keptWords(row.visitsKeepMonths)} after the visit.`}${
        remembering.some((s) => s.collectEvents || s.collectAuto.length)
          ? row.visitsKeepMonths === null
            ? " The actions you take in a remembered visit are kept with it, and so is anything worked out from them."
            : ` The actions you take in a remembered visit are kept for ${keptWords(row.visitsKeepMonths)}, with the visit, and so is anything worked out from them.`
          : ""
      } Saying no to being remembered does not stop the counting of pages, with nothing stored on your device; saying no through Privacy choices stops it.`,
    );
    p.push(
      `${row.knownNeedsYes ? "If your yes to being remembered said so, a" : "A"} browser connected to you lets our forms skip what you have already told us, and keeps your answer to a survey on our site with your details, unless you tick "Leave my name off this answer". A link in one of our emails does the same for a day.`,
    );
  }
  const clicksAfterYes = live.filter((s) => s.clicksAfterYes);
  p.push(
    [
      clicksAfterYes.length === live.length && live.length
        ? "Which of our ads a visit came from is read only if you said yes."
        : clicksAfterYes.length
          ? `On ${list(clicksAfterYes.flatMap((s) => s.hosts))}, which of our ads a visit came from is read only if you said yes.`
          : "",
      row.keepClickIds && remembers ? "If you arrive from one of our ads on a browser we remember, we keep the ad's click id for 90 days while we have an ad account connected, to measure our ads once we connect them to the ad platform. Only we hold it, and never once you said no to our ads." : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
  p.push(
    `Your answer is kept in a cookie named _gc for ${cookieMonths(row.visitsKeepMonths)} months, so you are not asked again.${
      row.honourGpc ? " If your browser sends a Global Privacy Control signal, you are never remembered and no ad click id is read." : ""
    }`,
  );
  p.push(
    remembers
      ? "You can say no at any time through Privacy choices on our site, and, if you are on our mailing list, through the preferences link in any of our emails: Stop connecting my visits to me."
      : "You can say no at any time through Privacy choices on our site.",
  );
  p.push((await scoringPrivacyParagraph(dbx)) ?? "");
  const paragraphs = p.filter(Boolean);
  return { paragraphs, text: paragraphs.join("\n\n") };
}
