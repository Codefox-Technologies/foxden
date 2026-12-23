import { createHash } from "node:crypto";
import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { adPermissionEvents, adPermissions, adSettings, contacts, users, type AdsAnswer, type AdsEvidence, type AdsNamed, type AdsRule, type AdsSource, type ReleasedAudience } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { madeByTool, mustAsk, type Via } from "@/lib/outward/hold";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { companyName } from "@/lib/company/name";
import { currentQuestion, defaultQuestion, keepVersion, namedIn, QUESTION_MAX, type Question } from "./question";
import { ADS_REFUSE, NOT_ALLOWED_WORDS } from "./words";

/**
 * The one answer to "may this person be sent to an ad platform", and the only writer of a person's yes or no:
 * `recordAdsPermission` locks the contacts, appends an event and moves the answer in one transaction. A tool can
 * record a no, never a yes; a member's yes says how the person agreed; a privacy signal is only ever a no. The
 * table's checks hold the same three.
 * Whatever the rule, a no and Do not mail always win, and archived contacts and contacts with no address never pass.
 * No wider rule ever reaches a Microsoft destination (its terms).
 */

export type AdsPurpose = "audiences" | "conversions";
export const ADS_RULES: readonly AdsRule[] = ["said_yes", "customers_unless_no", "unless_no"];
const RANK: Readonly<Record<AdsRule, number>> = { said_yes: 0, customers_unless_no: 1, unless_no: 2 };
export const widens = (from: AdsRule, to: AdsRule): boolean => RANK[to] > RANK[from];
/** The stricter of two rules: what a live audience reads when the rule was narrowed after its release. */
export const stricter = (a: AdsRule, b: AdsRule): AdsRule => (RANK[a] <= RANK[b] ? a : b);

/**
 * `namedOnly`: a yes covers only the platforms its words named; off, every platform. `leaveOutEea`: under a wider
 * rule, people known to be in the EEA, the UK or Switzerland are sent only with a yes. Both off by default.
 */
export interface AdsReach {
  rule: AdsRule;
  namedOnly: boolean;
  leaveOutEea: boolean;
}
/** The stricter of two reaches, part by part: what a live audience reads when a setting narrowed after its release. */
export const stricterReach = (a: AdsReach, b: AdsReach): AdsReach => ({ rule: stricter(a.rule, b.rule), namedOnly: a.namedOnly || b.namedOnly, leaveOutEea: a.leaveOutEea || b.leaveOutEea });
/** A released copy's reach. A copy released before a setting existed keeps the narrower behaviour it was released under. */
export const reachOf = (r: ReleasedAudience): AdsReach => ({ rule: r.rule, namedOnly: r.namedOnly ?? true, leaveOutEea: r.leaveOutEea ?? true });

export type AdPlatformKind = "google" | "meta" | "linkedin" | "microsoft";
export const NAMED_OF: Readonly<Record<AdPlatformKind, AdsNamed>> = { google: "google_ads", meta: "meta_ads", linkedin: "linkedin_ads", microsoft: "microsoft_ads" };

export type NotAllowed = keyof typeof NOT_ALLOWED_WORDS;
export type Allowed = { allowed: true } | { allowed: false; why: NotAllowed };

export interface AdsChange {
  contactId: string;
  answer: AdsAnswer;
  source: AdsSource;
  evidence?: AdsEvidence;
  named?: AdsNamed[];
  actorId?: string | null;
  /** For a record brought in with its own date. */
  at?: Date;
}

/** The table's checks hold the same. */
export function invalidChange(c: AdsChange): string | null {
  if (c.answer === "yes" && c.source === "tool") return ADS_REFUSE.yesByTool;
  if (c.answer === "yes" && c.source === "gpc") return "A privacy signal is only ever a no.";
  if (c.answer === "yes" && c.source === "kept") return "A no kept past an erase is only ever a no.";
  if (c.answer === "yes" && c.source === "member" && !String(c.evidence?.note ?? "").trim()) return ADS_REFUSE.yesNeedsNote;
  return null;
}

const sameNamed = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/**
 * A change that leaves the answer as it is records nothing. Throws on a change that can never be recorded (a tool's
 * yes): the callers refuse before they get here.
 */
export async function recordAdsPermission(tx: Tx, changes: readonly AdsChange[]): Promise<AdsChange[]> {
  for (const c of changes) {
    const bad = invalidChange(c);
    if (bad) throw new RangeError(bad);
  }
  if (!changes.length) return [];
  const ids = [...new Set(changes.map((c) => c.contactId))].sort();
  const present = await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, ids)).orderBy(asc(contacts.id)).for("no key update");
  const live = new Set(present.map((r) => r.id));
  const current = new Map<string, { answer: AdsAnswer; named: AdsNamed[] }>();
  for (const row of live.size ? await tx.select().from(adPermissions).where(inArray(adPermissions.contactId, [...live])) : []) current.set(row.contactId, { answer: row.answer, named: row.named });

  const recorded: AdsChange[] = [];
  for (const c of changes) {
    if (!live.has(c.contactId)) continue;
    const named = c.answer === "yes" ? [...new Set(c.named ?? [])].sort() : [];
    const now = current.get(c.contactId);
    if (now && now.answer === c.answer && sameNamed(now.named, named)) continue;
    // A privacy signal comes from a door anyone can post to for any address, so it is recorded where there is no answer
    // or already a no, never over a yes the person proved.
    if (c.source === "gpc" && now?.answer === "yes") continue;
    const id = newId("ape");
    const [event] = await tx
      .insert(adPermissionEvents)
      .values({ id, contactId: c.contactId, answer: c.answer, source: c.source, evidence: c.evidence ?? {}, named, actorId: c.actorId ?? null, byTool: c.source === "tool", ...(c.at ? { at: c.at } : {}) })
      .returning({ at: adPermissionEvents.at });
    await tx
      .insert(adPermissions)
      .values({ contactId: c.contactId, answer: c.answer, named, eventId: id, since: event!.at })
      .onConflictDoUpdate({ target: adPermissions.contactId, set: { answer: c.answer, named, eventId: id, since: event!.at } });
    await writeAudit(tx, {
      actor: c.actorId ? { type: "user", id: c.actorId } : { type: "system" },
      action: "paid.permission_recorded",
      targetType: "contact",
      targetId: c.contactId,
      meta: { answer: c.answer, source: c.source },
    });
    current.set(c.contactId, { answer: c.answer, named });
    recorded.push(c);
  }
  // A no takes the person out of every audience within the minute, outside the daily sync.
  const noes = recorded.filter((c) => c.answer === "no").map((c) => c.contactId);
  if (noes.length) {
    const { markRemovingFor } = await import("./sync");
    await markRemovingFor(tx, noes, new Date());
  }
  // A click id is kept to measure ads for someone who may be measured: after their own no neither copy stays, paid's
  // own or revenue's on a remembered browser's visits. Only a no that is the person's own: a privacy signal posted for
  // a typed address proves nothing and must never destroy the company's measurement. Their own no clears them even when
  // it repeats a no already held.
  const ownNoes = [...new Set(changes.filter((c) => live.has(c.contactId) && c.answer === "no" && c.source !== "gpc").map((c) => c.contactId))];
  if (ownNoes.length) {
    await tx.execute(sql`DELETE FROM ad_clicks WHERE contact_id IN ${ownNoes}`);
    await tx.execute(sql`UPDATE site_visits SET click_id = NULL WHERE contact_id IN ${ownNoes} AND click_id IS NOT NULL`);
  }
  return recorded;
}

export const questionEvidence = (q: Question): AdsEvidence => ({ words: q.words, words_version: q.version });

/**
 * On the contact's page only (a tool cannot agree for anyone): how the person agreed is required, kept as the proof
 * with the question's words as they stand.
 */
export async function recordAdsYes(db: Db, by: User, input: { contactId: string; note: unknown }, via: Via): Promise<Refused | { recorded: boolean }> {
  if (madeByTool(by, via)) return { error: ADS_REFUSE.yesByTool };
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note) return { error: ADS_REFUSE.yesNeedsNote };
  if (note.length > 500) return { error: ADS_REFUSE.noteLong };
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId)).limit(1);
    if (!c) return { error: ADS_REFUSE.noContact };
    const q = await currentQuestion(tx);
    await keepVersion(tx, q);
    const done = await recordAdsPermission(tx, [{ contactId: c.id, answer: "yes", source: "member", named: q.named, evidence: { ...questionEvidence(q), note }, actorId: by.id }]);
    return { recorded: done.length > 0 };
  });
}

/** Anyone who can use Growth, on the contact's page or through a tool: a no is never held. */
export async function recordAdsNo(db: Db, by: User, input: { contactId: string; note?: unknown }, via: Via): Promise<Refused | { recorded: boolean }> {
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > 500) return { error: ADS_REFUSE.noteLong };
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId)).limit(1);
    if (!c) return { error: ADS_REFUSE.noContact };
    const done = await recordAdsPermission(tx, [{ contactId: c.id, answer: "no", source: madeByTool(by, via) ? "tool" : "member", evidence: note ? { note } : {}, actorId: by.id }]);
    return { recorded: done.length > 0 };
  });
}

const EEA = [
  ...["at", "be", "bg", "hr", "cy", "cz", "dk", "ee", "fi", "fr", "de", "gr", "el", "hu", "ie", "it", "lv", "lt", "lu", "mt", "nl", "pl", "pt", "ro", "sk", "si", "es", "se", "is", "li", "no", "gb", "uk", "ch"],
  ...["austria", "belgium", "bulgaria", "croatia", "cyprus", "czechia", "czech republic", "denmark", "estonia", "finland", "france", "germany", "greece", "hungary", "ireland", "italy", "latvia", "lithuania", "luxembourg", "malta", "netherlands", "the netherlands", "poland", "portugal", "romania", "slovakia", "slovenia", "spain", "sweden", "iceland", "liechtenstein", "norway", "united kingdom", "great britain", "england", "scotland", "wales", "northern ireland", "switzerland"],
];

/** The joins `adsWhyNot` reads, from `contacts c`: the answer (`ap`) and a live Do not mail entry (`sup`). */
export const ADS_JOINS: SQL = sql`
  LEFT JOIN ad_permissions ap ON ap.contact_id = c.id
  LEFT JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL`;

/** A Microsoft destination takes only people who said yes, under any rule (its Customer Match terms). */
export const ruleFor = (rule: AdsRule, platform: AdPlatformKind | null): AdsRule => (platform === "microsoft" ? "said_yes" : rule);

/** Why a contact may not be sent, or NULL when they may. With a platform and `namedOnly` on, a yes must name it. */
export function adsWhyNot(reach: AdsReach, platform: AdPlatformKind | null = null): SQL {
  const r = ruleFor(reach.rule, platform);
  const named = platform && reach.namedOnly ? sql`WHEN ap.answer = 'yes' AND NOT (ap.named @> ARRAY[${NAMED_OF[platform]}]::text[]) THEN 'not_named'` : sql``;
  const whens = [
    ...(reach.leaveOutEea ? [sql`WHEN lower(btrim(coalesce(c.attributes->>'country', ''))) IN ${EEA} THEN 'region'`] : []),
    ...(r === "customers_unless_no" ? [sql`WHEN NOT EXISTS (SELECT 1 FROM subscriptions cs WHERE cs.contact_id = c.id AND cs.state = 'subscribed' AND cs.basis = 'customer') THEN 'not_asked'`] : []),
  ];
  const wider = r === "said_yes" ? sql`'not_asked'` : whens.length ? sql`CASE ${sql.join(whens, sql` `)} ELSE NULL END` : sql`NULL`;
  return sql`CASE
    WHEN c.archived_at IS NOT NULL THEN 'archived'
    WHEN btrim(c.email) = '' THEN 'no_address'
    WHEN sup.normalized_email IS NOT NULL THEN 'do_not_mail'
    WHEN ap.answer = 'no' THEN 'said_no'
    ${named}
    WHEN ap.answer = 'yes' THEN NULL
    ELSE ${wider}
  END`;
}

export async function adsRule(dbx: DbOrTx, purpose: AdsPurpose): Promise<AdsRule> {
  return (await adsReach(dbx, purpose)).rule;
}

export async function adsReach(dbx: DbOrTx, purpose: AdsPurpose): Promise<AdsReach> {
  const [row] = await dbx
    .select({ a: adSettings.audienceRule, c: adSettings.conversionRule, namedOnly: adSettings.yesNamesOnly, leaveOutEea: adSettings.leaveOutEea })
    .from(adSettings)
    .where(eq(adSettings.id, "default"))
    .limit(1);
  return { rule: (purpose === "audiences" ? row?.a : row?.c) ?? "unless_no", namedOnly: row?.namedOnly ?? false, leaveOutEea: row?.leaveOutEea ?? false };
}

/** The released reach, made stricter at once by any setting narrowed since. */
export async function liveReach(dbx: DbOrTx, released: ReleasedAudience): Promise<AdsReach> {
  return stricterReach(reachOf(released), await adsReach(dbx, "audiences"));
}

export async function adsAllowed(dbx: DbOrTx, contactIds: readonly string[], purpose: AdsPurpose, opts: { platform?: AdPlatformKind } = {}): Promise<Map<string, Allowed>> {
  const out = new Map<string, Allowed>();
  if (!contactIds.length) return out;
  const reach = await adsReach(dbx, purpose);
  const rows = (await dbx.execute(sql`
    SELECT c.id, ${adsWhyNot(reach, opts.platform ?? null)} AS why FROM contacts c ${ADS_JOINS} WHERE c.id IN ${[...new Set(contactIds)]}`)) as unknown as Array<{ id: string; why: NotAllowed | null }>;
  for (const r of rows) out.set(r.id, r.why === null ? { allowed: true } : { allowed: false, why: r.why });
  return out;
}

export interface AdsAnswerView {
  answer: AdsAnswer | null;
  source: AdsSource | null;
  since: Date | null;
  named: AdsNamed[];
  form: { id: string; name: string } | null;
  by: string | null;
}

/** Never another person's note beyond its source. */
export async function adsAnswerOf(dbx: DbOrTx, contactId: string): Promise<AdsAnswerView> {
  const [row] = (await dbx.execute(sql`
    SELECT ap.answer, ap.since, ap.named, e.source, e.evidence->>'form_id' AS form_id, f.name AS form_name, u.name AS by_name
    FROM ad_permissions ap JOIN ad_permission_events e ON e.id = ap.event_id
    LEFT JOIN forms f ON f.id = e.evidence->>'form_id'
    LEFT JOIN users u ON u.id = e.actor_id
    WHERE ap.contact_id = ${contactId}`)) as unknown as Array<{ answer: AdsAnswer; since: string | Date; named: AdsNamed[]; source: AdsSource; form_id: string | null; form_name: string | null; by_name: string | null }>;
  if (!row) return { answer: null, source: null, since: null, named: [], form: null, by: null };
  return { answer: row.answer, source: row.source, since: new Date(row.since), named: row.named, form: row.form_id && row.form_name ? { id: row.form_id, name: row.form_name } : null, by: row.by_name };
}

export interface AdsSettingsView {
  audienceRule: AdsRule;
  conversionRule: AdsRule;
  ruleReason: string | null;
  ruleSetBy: string | null;
  ruleSetAt: Date | null;
  question: Question;
  syncAt: string;
  syncZone: string;
  /** Whether a person saved the zone (until then the sync runs on UTC, and the form offers the viewer's own). */
  syncZoneSet: boolean;
  yesNamesOnly: boolean;
  /** People in the EEA, the UK and Switzerland are left out unless they said yes. */
  leaveOutEea: boolean;
  clickIdsYesOnly: boolean;
  metaLimitedDataUse: boolean;
  questionAsked: { words: string | null; byId: string | null; by: string | null; at: Date; fingerprint: string } | null;
}

export async function getAdsSettings(dbx: DbOrTx): Promise<AdsSettingsView> {
  const [row] = await dbx
    .select({ s: adSettings, by: users.name })
    .from(adSettings)
    .leftJoin(users, eq(users.id, adSettings.ruleSetBy))
    .where(eq(adSettings.id, "default"))
    .limit(1);
  // The row the migration seeds; a database without it (a test's emptied tables) reads as a fresh install's defaults.
  const s = row?.s;
  return {
    audienceRule: s?.audienceRule ?? "unless_no",
    conversionRule: s?.conversionRule ?? "unless_no",
    ruleReason: s?.ruleReason ?? null,
    ruleSetBy: row?.by ?? null,
    ruleSetAt: s?.ruleSetAt ?? null,
    question: await currentQuestion(dbx),
    syncAt: s?.syncAt ?? "05:00",
    syncZone: s?.syncZone ?? "UTC",
    syncZoneSet: Boolean(s?.syncZone),
    yesNamesOnly: s?.yesNamesOnly ?? false,
    leaveOutEea: s?.leaveOutEea ?? false,
    clickIdsYesOnly: s?.clickIdsYesOnly ?? false,
    metaLimitedDataUse: s?.metaLimitedDataUse ?? false,
    questionAsked:
      s && s.questionAsked !== null && s.questionAskedAt
        ? {
            words: s.questionAsked || null,
            byId: s.questionAskedBy,
            by: s.questionAskedBy ? ((await dbx.select({ name: users.name }).from(users).where(eq(users.id, s.questionAskedBy)))[0]?.name ?? null) : null,
            at: s.questionAskedAt,
            fingerprint: askedFingerprint(s),
          }
        : null,
  };
}

function askedFingerprint(s: typeof adSettings.$inferSelect): string {
  const seen = [s.questionAsked, s.questionAskedBy, s.questionAskedAt?.toISOString() ?? null, s.question, s.questionVersion];
  return createHash("sha256").update(JSON.stringify(seen)).digest("base64url").slice(0, 22);
}

export interface AdsSettingsInput {
  audienceRule?: unknown;
  conversionRule?: unknown;
  reason?: unknown;
  /** The question's words; blank puts back the default. */
  question?: unknown;
  syncAt?: unknown;
  syncZone?: unknown;
  yesNamesOnly?: unknown;
  leaveOutEea?: unknown;
  clickIdsYesOnly?: unknown;
  /** Zernio cannot carry Limited Data Use, so true adds nobody to Meta lists (removals still run). */
  metaLimitedDataUse?: unknown;
}

/** Each off by default. The keys are the names the tool and the activity log use. */
const NARROWING = { yes_names_only: "yesNamesOnly", leave_out_eea: "leaveOutEea", click_ids_yes_only: "clickIdsYesOnly", meta_limited_data_use: "metaLimitedDataUse" } as const;
type NarrowingField = (typeof NARROWING)[keyof typeof NARROWING];

const isZone = (z: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

/** A rule may be made stricter by a tool too; widening is a person's, on the screen. */
export async function updateAdsSettings(db: Db, by: User, input: AdsSettingsInput, via: Via): Promise<Refused | { changed: string[]; waiting?: string[] }> {
  return db.transaction((tx) => updateAdsSettingsIn(tx, by, input, via));
}

/** In the caller's transaction, so Compliance's presets apply all or nothing. */
export async function updateAdsSettingsIn(tx: Tx, by: User, input: AdsSettingsInput, via: Via): Promise<Refused | { changed: string[]; waiting?: string[] }> {
  if (by.kind === "agent" || !canManage(by)) return { error: ADS_REFUSE.manage };
  const rules: Array<["audiences" | "conversions", AdsRule | undefined]> = [];
  for (const [purpose, raw] of [["audiences", input.audienceRule], ["conversions", input.conversionRule]] as const) {
    if (raw === undefined || raw === null || raw === "") continue;
    if (!ADS_RULES.includes(raw as AdsRule)) return { error: ADS_REFUSE.rule };
    rules.push([purpose, raw as AdsRule]);
  }
  const syncAt = typeof input.syncAt === "string" && input.syncAt.trim() ? input.syncAt.trim() : undefined;
  if (syncAt !== undefined && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(syncAt)) return { error: ADS_REFUSE.syncAt };
  const syncZone = typeof input.syncZone === "string" && input.syncZone.trim() ? input.syncZone.trim() : undefined;
  if (syncZone !== undefined && !isZone(syncZone)) return { error: ADS_REFUSE.syncZone };
  const question = input.question === undefined ? undefined : typeof input.question === "string" ? input.question.trim() : "";
  if (question && question.length > QUESTION_MAX) return { error: ADS_REFUSE.questionLong };
  if (question && namedIn(question).length === 0) return { error: ADS_REFUSE.questionNamesNone };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length > 1000) return { error: ADS_REFUSE.ruleNoteLong };
  // The settings that narrow who may be sent: turning one on narrows (a tool may), turning one off widens (a person's).
  const narrowing: Array<[string, NarrowingField, boolean]> = [];
  for (const [key, field] of Object.entries(NARROWING)) {
    const raw = input[field];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "boolean") return { error: ADS_REFUSE.onOff };
    narrowing.push([key, field, raw]);
  }

  await tx.insert(adSettings).values({ id: "default" }).onConflictDoNothing();
  const [s] = await tx.select().from(adSettings).where(eq(adSettings.id, "default")).for("update").limit(1);
  const changed: string[] = [];
  const patch: Partial<typeof adSettings.$inferInsert> = {};
  const entries: Array<Record<string, string | number | boolean | null>> = [];
  for (const [purpose, to] of rules) {
    const from = purpose === "audiences" ? s!.audienceRule : s!.conversionRule;
    if (to === undefined || from === to) continue;
    if (widens(from, to) && madeByTool(by, via)) return { error: ADS_REFUSE.widenByTool };
    if (purpose === "audiences") patch.audienceRule = to;
    else patch.conversionRule = to;
    changed.push(`${purpose}_rule`);
    entries.push({ purpose, from, to });
  }
  for (const [key, field, on] of narrowing) {
    if (s![field] === on) continue;
    if (!on && madeByTool(by, via)) return { error: field === "clickIdsYesOnly" ? ADS_REFUSE.clicksByTool : field === "metaLimitedDataUse" ? ADS_REFUSE.lduByTool : ADS_REFUSE.widenByTool };
    patch[field] = on;
    changed.push(key);
    entries.push({ setting: key, on });
  }
  // Written only once nothing above refused: a refusal inside the transaction still commits.
  for (const meta of entries) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.rules_changed", targetType: "settings", meta });
  if (patch.audienceRule || patch.conversionRule) {
    // The note belongs to this change: a change without one leaves no earlier note standing beside rules it did not explain.
    Object.assign(patch, { ruleReason: reason || null, ruleSetBy: by.id, ruleSetAt: new Date() });
  }
  const waiting: string[] = [];
  if (question !== undefined) {
    // The default words as they read now are the default, not words of the company's own: a rename still reaches them.
    const own = question && question !== defaultQuestion(await companyName(tx)) ? question : null;
    if (own !== (s!.question?.trim() || null)) {
      if (await mustAsk(tx, by, via)) {
        // Public words on every asking form and the preferences page: through a tool they wait for a person. A second
        // ask withdraws the first (its asker is told), and a person who looked at the first can no longer release it.
        const withdrew = s!.questionAsked !== null;
        if (withdrew && s!.questionAskedBy && s!.questionAskedBy !== by.id) {
          await tellPerson(tx, s!.questionAskedBy, { topic: "answers", tone: "warning", title: "Your words for the ads question were withdrawn", body: `Newer words were asked for in their place. A person who can manage ${HEAD.name} decides those.`, href: "/settings/privacy#question", groupKey: "ad-question-answer" });
        }
        Object.assign(patch, { questionAsked: own ?? "", questionAskedBy: by.id, questionAskedAt: new Date() });
        waiting.push("question");
        await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.question_asked", targetType: "settings", ...(withdrew ? { meta: { withdrew_earlier: true } } : {}) });
        await tellManagers(tx, { topic: "asks", tone: "accent", title: "New words for the ads question wait for you", body: own ?? "The default words", href: "/settings/privacy#question", groupKey: "ad-question" });
      } else {
        // A person's own words replace a tool's that waited: its asker is told.
        if (s!.questionAsked !== null) {
          await tellPerson(tx, s!.questionAskedBy, { topic: "answers", tone: "warning", title: "Your words for the ads question were replaced", body: `${by.name} set the question's words on Settings, Privacy.`, href: "/settings/privacy#question", groupKey: "ad-question-answer" }, by.id);
        }
        Object.assign(patch, await questionPatch(tx, s!, own, by), { questionAsked: null, questionAskedBy: null, questionAskedAt: null });
        changed.push("question");
      }
    }
  }
  if ((syncAt !== undefined && syncAt !== s!.syncAt) || (syncZone !== undefined && syncZone !== s!.syncZone)) {
    patch.syncAt = syncAt ?? s!.syncAt;
    patch.syncZone = syncZone ?? s!.syncZone;
    changed.push("sync");
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.sync_time_changed", targetType: "settings", meta: { at: patch.syncAt, zone: patch.syncZone } });
  }
  if (!changed.length && !waiting.length) return { changed };
  await tx.update(adSettings).set({ ...patch, updatedAt: new Date() }).where(eq(adSettings.id, "default"));
  if (patch.questionVersion) await keepVersion(tx, await currentQuestion(tx));
  return waiting.length ? { changed, waiting } : { changed };
}

async function questionPatch(tx: Tx, s: typeof adSettings.$inferSelect, own: string | null, by: User): Promise<Partial<typeof adSettings.$inferInsert>> {
  // The outgoing words are kept as their version, so a page drawn with them still records what it showed.
  await keepVersion(tx, await currentQuestion(tx));
  const version = s.questionVersion + 1;
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.question_changed", targetType: "settings", meta: { version } });
  return { question: own, questionVersion: version };
}

export async function releaseAdsQuestion(db: Db, by: User, fingerprint: unknown): Promise<Refused | { version: number }> {
  if (by.kind === "agent" || !canManage(by)) return { error: ADS_REFUSE.decideQuestion };
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(adSettings).where(eq(adSettings.id, "default")).for("update").limit(1);
    if (!s || s.questionAsked === null) return { error: ADS_REFUSE.noQuestionAsked };
    // Exactly the words the person looked at: a later ask, or any change to the words now, is looked at again.
    if (fingerprint !== askedFingerprint(s)) return { error: ADS_REFUSE.questionChanged };
    const patch = await questionPatch(tx, s, s.questionAsked || null, by);
    await tx.update(adSettings).set({ ...patch, questionAsked: null, questionAskedBy: null, questionAskedAt: null, updatedAt: new Date() }).where(eq(adSettings.id, "default"));
    await keepVersion(tx, await currentQuestion(tx));
    await tellPerson(tx, s.questionAskedBy, { topic: "answers", tone: "success", title: "Your words for the ads question were released", href: "/settings/privacy#question", groupKey: "ad-question-answer" }, by.id);
    return { version: patch.questionVersion as number };
  });
}

/** The longest reason the question's send back keeps (the review drawer refuses a longer one before its Undo window). */
export const QUESTION_SEND_BACK_MAX = 300;

export async function sendBackAdsQuestion(db: Db, by: User, fingerprint: unknown, reason: unknown): Promise<Refused | { sentBack: true }> {
  if (by.kind === "agent" || !canManage(by)) return { error: ADS_REFUSE.decideQuestion };
  const why = typeof reason === "string" ? reason.trim().slice(0, QUESTION_SEND_BACK_MAX) : "";
  if (!why) return { error: ADS_REFUSE.sayWhy };
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(adSettings).where(eq(adSettings.id, "default")).for("update").limit(1);
    if (!s || s.questionAsked === null) return { error: ADS_REFUSE.noQuestionAsked };
    if (fingerprint !== askedFingerprint(s)) return { error: ADS_REFUSE.questionChanged };
    await tx.update(adSettings).set({ questionAsked: null, questionAskedBy: null, questionAskedAt: null, updatedAt: new Date() }).where(eq(adSettings.id, "default"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.question_sent_back", targetType: "settings" });
    await tellPerson(tx, s.questionAskedBy, { topic: "answers", tone: "warning", title: "Your words for the ads question were sent back", body: why, href: "/settings/privacy#question", groupKey: "ad-question-answer" }, by.id);
    return { sentBack: true as const };
  });
}
