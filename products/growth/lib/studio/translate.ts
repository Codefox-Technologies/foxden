import { and, eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { blogPosts, campaigns, pages, studioDrafts, type TranslatedFrom } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { languageLabel } from "@/lib/languages/codes";
import { languagesNow } from "@/lib/languages/now";
import { LANGUAGES_REFUSE } from "@/lib/languages/words";
import { giveBack, takeCall } from "./caps";
import { translateWith, type UnknownOutcome } from "./drafter";
import { draftOfRequest, saveDraft, type CreateDraftOptions, type DraftRow } from "./drafts";
import { markUsed } from "./place";
import { TRANSLATE_WORDS, type TranslateKind, type TranslateSource } from "./translate-guard";
import { getVoice } from "./voice";

/**
 * The answer goes through the translation guard and lands as a ready draft made for the person who asked. Nothing
 * applies itself, and every hold stands after that.
 */

export const TRANSLATE_REFUSE = {
  kind: 'kind is "page", "blog_post" or "campaign".',
  notFound: (kind: TranslateKind) => (kind === "page" ? "No page has that id: list_pages finds them." : kind === "blog_post" ? "No blog post has that id: list_blog_posts finds them." : "No email has that id: list_campaigns finds them."),
  notOn: (code: string) => `${languageLabel(code)} is not turned on. Turn it on on Settings, Writing (set_languages) first.`,
  same: (code: string) => `It is written in ${languageLabel(code)} already. Choose another language.`,
  ofTranslation: "This is a translation itself. Translate the page or post it was made from.",
  noDraft: "No translation draft of yours has that id for this, in that language: draft_translation makes one.",
} as const;

export interface SourceRead {
  source: TranslateSource;
  language: string;
}

export async function translationSource(dbx: DbOrTx, kind: TranslateKind, id: string): Promise<Refused | SourceRead> {
  const languages = await languagesNow(dbx);
  if (kind === "page") {
    const [p] = await dbx.select({ name: pages.name, document: pages.draft, language: pages.language, translationOf: pages.translationOf }).from(pages).where(eq(pages.id, id)).limit(1);
    if (!p) return { error: TRANSLATE_REFUSE.notFound(kind) };
    if (p.translationOf) return { error: TRANSLATE_REFUSE.ofTranslation };
    return { source: { kind, name: p.name, document: p.document }, language: p.language };
  }
  if (kind === "blog_post") {
    const [p] = await dbx.select({ name: blogPosts.headline, document: blogPosts.draft, language: blogPosts.language, translationOf: blogPosts.translationOf }).from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
    if (!p) return { error: TRANSLATE_REFUSE.notFound(kind) };
    if (p.translationOf) return { error: TRANSLATE_REFUSE.ofTranslation };
    return { source: { kind, name: p.name || "Untitled post", document: p.document }, language: p.language };
  }
  const [c] = await dbx.select({ name: campaigns.name, subject: campaigns.subject, document: campaigns.document }).from(campaigns).where(eq(campaigns.id, id)).limit(1);
  if (!c) return { error: TRANSLATE_REFUSE.notFound(kind) };
  return { source: { kind, name: c.name, subject: c.subject, document: c.document }, language: languages.default };
}

export interface DraftTranslationInput {
  kind: unknown;
  id: unknown;
  language: unknown;
  requestId?: string | null;
}

/** A translation shares the drafts' cap. The same request id again answers the same draft. */
export async function draftTranslation(db: Db, by: User, input: DraftTranslationInput, opts: CreateDraftOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const kind = input.kind as TranslateKind;
  if (kind !== "page" && kind !== "blog_post" && kind !== "campaign") return { error: TRANSLATE_REFUSE.kind };
  const to = typeof input.language === "string" ? input.language.trim().toLowerCase() : "";
  const languages = await languagesNow(db);
  if (!languages.on.includes(to)) return { error: to ? TRANSLATE_REFUSE.notOn(to) : LANGUAGES_REFUSE.unknown(String(input.language ?? "")) };
  const read = await translationSource(db, kind, typeof input.id === "string" ? input.id : "");
  if ("error" in read) return read;
  if (read.language === to) return { error: TRANSLATE_REFUSE.same(to) };
  const requestId = input.requestId ?? null;
  if (requestId) {
    const made = await draftOfRequest(db, by.id, requestId);
    if (made) return made;
  }
  const notReady = await aiNotReady("fast", opts);
  if (notReady) return { error: AI_WORDS[notReady] };
  const taken = await takeCall(db, by.id, "translate", requestId);
  if ("error" in taken) return taken;
  const voice = await getVoice(db);
  const done = await translateWith(read.source, read.language, to, voice ? { tone: voice.tone, avoidWords: voice.avoidWords } : null, by, {
    ...opts,
    requestId: `growth.studio.translate:${by.id}:${requestId ?? newId("sdr")}`,
    keepForRepeat: requestId !== null,
  });
  if ("notAsked" in done) return giveBack(db, taken).then(() => ({ error: done.error }));
  if ("error" in done) return done;
  const translatedFrom: TranslatedFrom = { kind, id: typeof input.id === "string" ? input.id : "", language: read.language };
  const common = {
    name: `${read.source.name}, in ${languageLabel(to).replace(/ \(.*\)$/, "")}`,
    how: "ai" as const,
    brief: "",
    startFrom: null,
    explanation: TRANSLATE_WORDS.banner(read.language, to),
    notes: done.notes,
    read: [],
    leftOut: [],
    voiceVersion: voice?.version ?? null,
    materialIds: [],
    requestId,
    usage: done.usage,
    target: { place: "translation" as const },
    language: to,
    translatedFrom,
  };
  if (kind === "page") return saveDraft(db, by, by, { ...common, kind: "page", document: null, subjects: [], page: { document: done.document as never, picture_ideas: [], form_id: null } }, opts);
  if (kind === "blog_post") return saveDraft(db, by, by, { ...common, kind: "blog_post", document: null, subjects: [], blogPost: { document: done.document as never, picture_ideas: [] } }, opts);
  return saveDraft(db, by, by, { ...common, kind: "email", document: done.document as never, subjects: [{ subject: done.subject ?? "", preview: "" }] }, opts);
}

/** Locked for its use in the caller's transaction. */
export async function translationDraftFor(tx: Tx, by: Pick<User, "id">, draftId: string, kind: TranslateKind, sourceId: string, language: string): Promise<Refused | { draft: DraftRow; document: unknown; subject: string | null }> {
  const [draft] = await tx
    .select()
    .from(studioDrafts)
    .where(and(eq(studioDrafts.id, draftId), eq(studioDrafts.madeFor, by.id), eq(studioDrafts.state, "ready"), eq(studioDrafts.language, language)))
    .for("update")
    .limit(1);
  const from = draft?.translatedFrom;
  if (!draft || !from || from.kind !== kind || from.id !== sourceId) return { error: TRANSLATE_REFUSE.noDraft };
  const document = kind === "page" ? draft.page?.document : kind === "blog_post" ? draft.blogPost?.document : draft.document;
  return { draft, document, subject: kind === "campaign" ? (draft.subjects[0]?.subject ?? null) : null };
}

/** In the same transaction as the translation's write. */
export async function useTranslationDraft(tx: Tx, by: Pick<User, "id">, draft: DraftRow, into: { kind: "page" | "blog_post" | "campaign"; id: string }): Promise<void> {
  await markUsed(tx, by, draft.id, into, { as: "translation", language: draft.language ?? null });
}
