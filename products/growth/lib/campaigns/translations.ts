import { createHash } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { campaignTranslations, campaigns, type CampaignTranslationState } from "@/lib/db/schema";
import { checkDocument, type EmailDocument } from "@/lib/design/document";
import { freezeConditions } from "@/lib/design/conditions-server";
import { readForSave } from "@/lib/design/templates";
import { newId } from "@/lib/ids";
import { languageLabel } from "@/lib/languages/codes";
import { LANGUAGES_COPY } from "@/lib/languages/words";
import { withoutGoneQuotes } from "@/lib/listening/quotes-kept";
import { footerWordsFor, footerWordsOf, type FooterWords } from "@/lib/languages/footer";
import { carrierRefusal } from "@/lib/journeys/carrier-refusal";
import { sendDesignTest, type TestSent } from "@/lib/mail/test-send";
import { holdLanguage, languagesNow } from "@/lib/languages/now";
import type { LanguagesOn } from "@/lib/languages/pick";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { translationDraftFor, useTranslationDraft } from "@/lib/studio/translate";
import { audienceOf, BACK_TO_DRAFT, getCampaign, WHY_LEFT_OUT, type CampaignRow } from "./campaigns";
import { stable } from "./fingerprint";
import type { ReadyTranslations } from "./ready-translations";
import { CAMPAIGN_REFUSE } from "./words";

/**
 * A translation is a draft until a person marks it ready; a tool may write one, but only a person readies it. Ready
 * translations freeze when the campaign starts (at the release, for a send that goes later); a draft never rides.
 * Each change is the campaign's: it moves `updated_at`, and the release's fingerprint covers every translation that
 * would ride. Never machine-translated at send.
 */

export const CAMPAIGN_TRANSLATION_REFUSE = {
  notDraft: "This email has gone, or is on its way: its translations are frozen with it. Duplicate it to send again.",
  notOn: (code: string) => `${languageLabel(code)} is not turned on. Turn it on on Settings, Writing (set_languages) first.`,
  base: (code: string) => `${languageLabel(code)} is the email's own language: change the email itself.`,
  none: (code: string) => `This email has no ${languageLabel(code).replace(/ \(.*\)$/, "")} translation yet: set_campaign_translation makes one.`,
  document: "The translation's email cannot be read: open it in the editor and save it again.",
  subject: "Give the translation a subject before you mark it ready.",
  readySubject: "A ready translation keeps its subject: write one, or take ready back first.",
  personOnly: "Only a person marks a translation ready, in its editor where they read it: ready is the word that says a person read it. Write it with set_campaign_translation, then ask a person.",
  readIt: "Mark a translation ready in its editor, where you read it: open it from the email's Check.",
  changed: "This translation changed since you opened it. Read it again before you mark it ready.",
  from: 'from is "copy" (the email and its subject, to translate by hand) or the draft_id draft_translation answered.',
} as const;

export type TranslationRow = typeof campaignTranslations.$inferSelect;

export async function campaignTranslationsOf(dbx: DbOrTx, campaignId: string): Promise<TranslationRow[]> {
  return dbx.select().from(campaignTranslations).where(eq(campaignTranslations.campaignId, campaignId)).orderBy(asc(campaignTranslations.language));
}

/**
 * Every translation write takes the campaign's row first, as a release does, so a release and a write never pass each
 * other. A draft, or one waiting for a person; one released or started is refused.
 */
async function changeable(tx: Tx, campaignId: unknown): Promise<Refused | CampaignRow> {
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, typeof campaignId === "string" ? campaignId : "")).for("update").limit(1);
  if (!c) return { error: CAMPAIGN_REFUSE.notFound };
  if (c.state !== "draft" && c.state !== "waiting") return { error: CAMPAIGN_TRANSLATION_REFUSE.notDraft };
  return c;
}

/**
 * `updated_at` moves (a release drawn before is refused under the lock), and a campaign waiting for a person goes
 * back to draft: what a person releases is what was asked.
 */
async function touched(tx: Tx, c: CampaignRow, by: User, now: Date): Promise<void> {
  const waiting = c.state === "waiting";
  await tx
    .update(campaigns)
    .set({ ...(waiting ? BACK_TO_DRAFT : {}), ...(by.kind === "agent" && !c.preparedByAgent ? { preparedByAgent: true } : {}), updatedBy: by.id, updatedAt: now })
    .where(eq(campaigns.id, c.id));
  if (waiting) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.back_to_draft", targetType: "campaign", targetId: c.id, meta: { why: "changed" } });
}

async function languageOf(dbx: DbOrTx, raw: unknown): Promise<Refused | string> {
  const code = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const languages = await languagesNow(dbx);
  if (!languages.on.includes(code)) return { error: CAMPAIGN_TRANSLATION_REFUSE.notOn(code || String(raw ?? "")) };
  if (code === languages.default) return { error: CAMPAIGN_TRANSLATION_REFUSE.base(code) };
  return code;
}

export interface SetTranslationInput {
  campaignId: unknown;
  language: unknown;
  subject?: unknown;
  document?: unknown;
  from?: unknown;
}

/**
 * A tool's write takes a ready translation back to draft. Only a draft's translations change (one waiting for a
 * person goes back to draft).
 */
export async function setCampaignTranslation(db: Db, by: User, input: SetTranslationInput, via: Via): Promise<Refused | TranslationRow> {
  const code = await languageOf(db, input.language);
  if (typeof code !== "string") return code;
  const tool = madeByTool(by, via);
  return db.transaction(async (tx) => {
    const campaign = await changeable(tx, input.campaignId);
    if ("error" in campaign) return campaign;
    // The language is held on while its translation is written: turned off meanwhile, it is refused.
    if (!(await holdLanguage(tx, code))) return { error: CAMPAIGN_TRANSLATION_REFUSE.notOn(code) };
    const [have] = await tx.select().from(campaignTranslations).where(and(eq(campaignTranslations.campaignId, campaign.id), eq(campaignTranslations.language, code))).for("update").limit(1);
    let document: EmailDocument | null = null;
    let subject: string | null = null;
    let draft = null;
    if (input.from !== undefined && input.from !== null && input.from !== "") {
      if (typeof input.from !== "string") return { error: CAMPAIGN_TRANSLATION_REFUSE.from };
      if (input.from === "copy") {
        document = campaign.document;
        subject = campaign.subject;
      } else {
        const found = await translationDraftFor(tx, by, input.from, "campaign", campaign.id, code);
        if ("error" in found) return found;
        const read = await readForSave(tx, by, found.document, have?.document ?? campaign.document);
        if ("error" in read) return read;
        document = read.document;
        subject = found.subject;
        draft = found.draft;
      }
    } else if (!have) return { error: CAMPAIGN_TRANSLATION_REFUSE.none(code) };
    if (input.document !== undefined) {
      const read = await readForSave(tx, by, input.document, have?.document ?? campaign.document);
      if ("error" in read) return read;
      document = read.document;
    }
    if (input.subject !== undefined) subject = typeof input.subject === "string" ? input.subject.trim().replace(/\s+/g, " ").slice(0, 200) : "";
    if ((input.document !== undefined || draft || input.from === "copy") && !document) return { error: CAMPAIGN_TRANSLATION_REFUSE.document };
    // A translation that stays ready keeps a subject: one blanked would be left out at the start.
    if (!tool && have?.state === "ready" && subject !== null && !subject) return { error: CAMPAIGN_TRANSLATION_REFUSE.readySubject };
    const now = new Date();
    const backToDraft = tool && have?.state === "ready" ? { state: "draft" as const, readiedBy: null, readiedAt: null } : {};
    // A person's own edit of a ready translation keeps it ready: they read it against the email as it is now.
    const readAgainst = !tool && have?.state === "ready" ? { baseVersion: baseVersionOf(campaign) } : {};
    let row: TranslationRow;
    if (have) {
      [row] = await tx
        .update(campaignTranslations)
        .set({ ...(document ? { document } : {}), ...(subject !== null ? { subject } : {}), ...backToDraft, ...readAgainst, ...(tool ? { madeByTool: true } : {}), updatedBy: by.id, updatedByTool: tool, updatedAt: now })
        .where(eq(campaignTranslations.id, have.id))
        .returning() as [TranslationRow];
    } else {
      [row] = await tx.insert(campaignTranslations).values({ id: newId("ctl"), campaignId: campaign.id, language: code, subject: subject ?? "", document: document!, madeBy: by.id, madeByTool: tool, updatedBy: by.id, updatedByTool: tool, createdAt: now, updatedAt: now }).returning() as [TranslationRow];
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: have ? "campaign.translation_changed" : "campaign.translation_made", targetType: "campaign", targetId: campaign.id, meta: { language: code, ...(draft ? { from: "studio" } : input.from === "copy" ? { from: "copy" } : {}), ...(tool ? { by_tool: true } : {}), ...(backToDraft.state ? { back_to_draft: true } : {}) } });
    if (draft) await useTranslationDraft(tx, by, draft, { kind: "campaign", id: campaign.id });
    await touched(tx, campaign, by, now);
    return row;
  });
}

/** The words read, as its editor carries them to Mark ready. */
export const translationVersion = (row: Pick<TranslationRow, "subject" | "document">): string => createHash("sha256").update(stable({ subject: row.subject, document: row.document })).digest("base64url").slice(0, 22);

/** Hashed as a translation is. */
export const baseVersionOf = (base: { subject: string | null; document: EmailDocument }): string => translationVersion({ subject: base.subject ?? "", document: base.document });

/** A finding, never a stop. A translation readied before this was kept says nothing. */
export const olderThanEmail = (row: { state: string; baseVersion: string | null }, base: { subject: string | null; document: EmailDocument }): boolean =>
  row.state === "ready" && row.baseVersion !== null && row.baseVersion !== baseVersionOf(base);

/**
 * Ready is bound to what was read: `version` is taken again under the row's lock, and a translation changed since is
 * refused. A tool's call is refused.
 */
export async function setCampaignTranslationReady(db: Db, by: User, input: { campaignId: unknown; language: unknown; ready: unknown; version?: unknown }, via: Via): Promise<Refused | TranslationRow> {
  if (madeByTool(by, via) || by.kind === "agent") return { error: CAMPAIGN_TRANSLATION_REFUSE.personOnly };
  const code = await languageOf(db, input.language);
  if (typeof code !== "string") return code;
  const ready = input.ready === true;
  if (ready && (typeof input.version !== "string" || !input.version)) return { error: CAMPAIGN_TRANSLATION_REFUSE.readIt };
  return db.transaction(async (tx) => {
    const campaign = await changeable(tx, input.campaignId);
    if ("error" in campaign) return campaign;
    const [have] = await tx.select().from(campaignTranslations).where(and(eq(campaignTranslations.campaignId, campaign.id), eq(campaignTranslations.language, code))).for("update").limit(1);
    if (!have) return { error: CAMPAIGN_TRANSLATION_REFUSE.none(code) };
    if (ready && translationVersion(have) !== input.version) return { error: CAMPAIGN_TRANSLATION_REFUSE.changed };
    if (ready && !have.subject.trim()) return { error: CAMPAIGN_TRANSLATION_REFUSE.subject };
    if (ready && !checkDocument(have.document).document) return { error: CAMPAIGN_TRANSLATION_REFUSE.document };
    if ((have.state === "ready") === ready) return have;
    const now = new Date();
    const [row] = await tx
      .update(campaignTranslations)
      .set(ready ? { state: "ready" as CampaignTranslationState, readiedBy: by.id, readiedAt: now, baseVersion: baseVersionOf(campaign), updatedAt: now } : { state: "draft" as CampaignTranslationState, readiedBy: null, readiedAt: null, updatedAt: now })
      .where(eq(campaignTranslations.id, have.id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: ready ? "campaign.translation_readied" : "campaign.translation_unreadied", targetType: "campaign", targetId: campaign.id, meta: { language: code } });
    await touched(tx, campaign, by, now);
    return row!;
  });
}

/** One cancelled before it ever started is dead, and its translations may go too. */
export async function removeCampaignTranslation(db: Db, by: User, input: { campaignId: unknown; language: unknown }): Promise<Refused | { removed: boolean }> {
  const code = typeof input.language === "string" ? input.language.trim().toLowerCase() : "";
  return db.transaction(async (tx) => {
    const [dead] = await tx.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.id, typeof input.campaignId === "string" ? input.campaignId : ""), eq(campaigns.state, "cancelled"), isNull(campaigns.startedAt))).for("update").limit(1);
    if (dead) {
      const gone = await tx.delete(campaignTranslations).where(and(eq(campaignTranslations.campaignId, dead.id), eq(campaignTranslations.language, code))).returning({ id: campaignTranslations.id });
      if (gone.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.translation_removed", targetType: "campaign", targetId: dead.id, meta: { language: code } });
      return { removed: gone.length > 0 };
    }
    const campaign = await changeable(tx, input.campaignId);
    if ("error" in campaign) return campaign;
    const gone = await tx.delete(campaignTranslations).where(and(eq(campaignTranslations.campaignId, campaign.id), eq(campaignTranslations.language, code))).returning({ id: campaignTranslations.id });
    if (gone.length) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "campaign.translation_removed", targetType: "campaign", targetId: campaign.id, meta: { language: code } });
      await touched(tx, campaign, by, new Date());
    }
    return { removed: gone.length > 0 };
  });
}

/** To the person asking and nobody else. */
export async function sendCampaignTranslationTest(
  db: Db,
  by: User,
  campaignId: string,
  language: unknown,
  input: { document?: unknown; senderId?: string; show?: unknown; asContactId?: string } = {},
): Promise<Refused | TestSent> {
  const campaign = await getCampaign(db, campaignId);
  if (!campaign) return { error: CAMPAIGN_REFUSE.notFound };
  const carrier = await carrierRefusal(db, campaign);
  if (carrier) return carrier;
  const code = typeof language === "string" ? language.trim().toLowerCase() : "";
  const [row] = await db.select().from(campaignTranslations).where(and(eq(campaignTranslations.campaignId, campaign.id), eq(campaignTranslations.language, code))).limit(1);
  if (!row) return { error: CAMPAIGN_TRANSLATION_REFUSE.none(code || String(language ?? "")) };
  return sendDesignTest(db, by, {
    document: input.document ?? row.document,
    senderId: input.senderId ?? campaign.senderId ?? undefined,
    subject: row.subject || campaign.subject || campaign.name,
    campaignId: campaign.id,
    footerWords: (await footerWordsOf(db, code)).words,
    ...(input.show !== undefined ? { show: input.show } : {}),
    ...(input.asContactId ? { asContactId: input.asContactId } : {}),
  });
}

export interface FrozenLanguages {
  languages: LanguagesOn;
  translations: Record<string, { subject: string; document: EmailDocument }>;
  footerWords: Record<string, FooterWords>;
}

/** A draft never rides, nor one whose email no longer reads. */
export async function freezeTranslations(dbx: DbOrTx, ready: ReadyTranslations, now: Date): Promise<FrozenLanguages> {
  const languages = await languagesNow(dbx);
  const footerWords = await footerWordsFor(dbx, languages.on, languages.default);
  const translations: FrozenLanguages["translations"] = {};
  for (const [language, r] of Object.entries(ready)) {
    if (!languages.on.includes(language) || language === languages.default) continue;
    const read = checkDocument(r.document).document;
    if (!read || !r.subject.trim()) continue;
    // A quote whose mention is no longer held never rides (the backstop to a Forget's strip).
    translations[language] = { subject: r.subject, document: await freezeConditions(dbx, await withoutGoneQuotes(dbx, read), now) };
  }
  return { languages, translations, footerWords };
}

export interface SendLanguage {
  language: string;
  state: "none" | CampaignTranslationState;
  readers: number;
  /** Its words were last written by a tool: a person reads them before marking it ready. */
  byTool: boolean;
  /** Ready, but it cannot go as it is (no subject, or an email that no longer reads): it would be left out at the start. */
  cannotGo: boolean;
  /** It still rides, and the ask says so. */
  older: boolean;
}

export async function sendLanguages(dbx: DbOrTx, campaign: CampaignRow): Promise<SendLanguage[]> {
  const languages = await languagesNow(dbx);
  const others = languages.on.filter((c) => c !== languages.default);
  if (!others.length) return [];
  const rows = await campaignTranslationsOf(dbx, campaign.id);
  const counts = new Map<string, number>();
  const where = campaign.topicId ? await audienceOf(dbx, campaign) : null;
  if (where && !("error" in where)) {
    const found = (await dbx.execute(sql`
      SELECT c.language, count(*)::int AS n FROM contacts c ${MAILABILITY_JOINS(where.topic.id)}
      WHERE ${where.where} AND (${WHY_LEFT_OUT}) IS NULL AND c.language IS NOT NULL GROUP BY c.language`)) as unknown as Array<{ language: string; n: number }>;
    for (const r of found) counts.set(r.language, Number(r.n));
  }
  return others.map((language) => {
    const row = rows.find((r) => r.language === language);
    const cannotGo = row?.state === "ready" && (!row.subject.trim() || !checkDocument(row.document).document);
    return { language, state: row?.state ?? "none", readers: counts.get(language) ?? 0, byTool: row?.updatedByTool ?? false, cannotGo, older: !!row && olderThanEmail(row, campaign) };
  });
}

/** The send ask's line about languages: who gets which, in one sentence; null when the company writes in one language. */
export function languagesLine(lines: readonly SendLanguage[], defaultCode: string): string | null {
  if (!lines.length) return null;
  const name = (c: string) => languageLabel(c).replace(/ \(.*\)$/, "");
  const riding = lines.filter((l) => l.state === "ready" && !l.cannotGo);
  // A ready translation that cannot go as it is is named, never left out unsaid.
  const base = lines.filter((l) => (l.state !== "ready" && l.readers > 0) || l.cannotGo);
  const why = (l: SendLanguage) => (l.cannotGo ? "its ready translation cannot go as it is (open it and save it again)" : l.state === "draft" ? "its translation is not marked ready" : "it has no translation");
  const parts = [
    riding.length ? `${riding.map((l) => `${name(l.language)} (${l.readers} ${l.readers === 1 ? "reader" : "readers"})`).join(", ")} ${riding.length === 1 ? "rides" : "ride"} in ${riding.length === 1 ? "its own language" : "their own languages"}.` : "No translation rides.",
    ...base.map((l) => `${l.readers} ${l.readers === 1 ? "reader" : "readers"} of ${name(l.language)} get ${name(defaultCode)}: ${why(l)}.`),
    // Read against an older email: said, never a stop.
    ...riding.filter((l) => l.older).map((l) => LANGUAGES_COPY.olderThanEmail(name(l.language))),
  ];
  return parts.join(" ");
}
