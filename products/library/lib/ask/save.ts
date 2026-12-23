/**
 * "Save as a page" (design §13.2): an answer becomes a doc in the asker's personal space, so it joins
 * everything else they keep. Its title is the question; each claim is a paragraph, and under it each citation is a link to the cited
 * page at that version (with the quote, for the highlight), which the index keeps as an edge like any link.
 *
 * - **Only the asker's own answer, and only what it cited.** The log row names the asker and the versions the answer
 *   cited (it keeps no text), so a citation the browser sends is kept only when its version is one of those, its
 *   page is still one the asker can open, and its quote is still in that version's text; a claim left citing
 *   nothing is not kept. The claims' words come back from the browser: they are the asker's own answer, written into
 *   the asker's own space.
 * - **Written as the person, on channel `editor`.** The write path's `writePage` takes only the outside channels
 *   (`OutsideChannel` excludes `editor`, whose edits otherwise reach a page through its live session), so a saved
 *   answer is made as a new template copy is (lib/templates/copy.ts): the page and its first version, under the page
 *   lock, through `insertVersion`, which indexes its links, scans it for credentials and announces the version.
 * - **Once.** The log row is locked and keeps the page it made, so a second save of the same answer opens that page
 *   (while it is still there) rather than making another.
 */
import { and, eq, inArray } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { docToMarkdown, schema } from "@/lib/doc/codec";
import { withPageLock } from "@/lib/doc/log";
import { getDb, type Db } from "@/lib/db/client";
import { askAnswers, fileTexts, users, versions } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { insertPage, newPagePlace } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { insertVersion } from "@/lib/write/versions";
import { citationHref, locate, MAX_CLAIMS } from "./cite";
import { docText } from "./context";
import { ownAnswer } from "./log";
import { SAVED_FROM_ASK_NOTE, savedAnswers } from "./saved";

export interface SaveInput {
  answerId: string;
  question: string;
  claims: Array<{ text: string; citations: Array<{ versionId: string; quote: string }> }>;
}

export type Saved = { ok: true; pageId: string; replayed: boolean } | { ok: false; reason: "not-found" | "not-answered"; message: string };

const NOT_FOUND: Saved = { ok: false, reason: "not-found", message: "That answer is not one of yours, or it is no longer kept." };

/** What the saved page says first, so a reader knows what they are reading. */
const SAVED_PREAMBLE = (at: Date) => `Asked on ${formatDate(at)}. Written by AI from the pages cited under each point, each quote checked against its page.`;

type Json = { type: string; attrs?: Record<string, unknown>; marks?: Json[]; content?: Json[]; text?: string };
const text = (t: string, marks?: Json[]): Json => ({ type: "text", text: t, ...(marks ? { marks } : {}) });
const paragraph = (...content: Json[]): Json => ({ type: "paragraph", content });

/** The answer as markdown, through the codec, so a quote holding `[[`, `#` or `*` stays words. */
function answerMarkdown(at: Date, claims: Array<{ text: string; citations: Array<{ title: string; version: number; href: string; quote: string; savedFromAsk?: boolean }> }>): string {
  const doc: Json = {
    type: "doc",
    content: [
      paragraph(text(SAVED_PREAMBLE(at))),
      ...claims.flatMap((c) => [
        paragraph(text(c.text.replace(/\s+/g, " "))),
        {
          type: "bulletList",
          content: c.citations.map((x) => ({
            type: "listItem",
            content: [
              paragraph(
                text(`${x.title}, version ${x.version}`, [{ type: "link", attrs: { href: x.href } }]),
                // A source that was itself an answer saved from Ask says so here too (lib/ask/saved.ts).
                text(`${x.savedFromAsk ? " (an answer saved from Ask)" : ""}: “${x.quote.replace(/\s+/g, " ")}”`),
              ),
            ],
          })),
        },
      ]),
    ],
  };
  return docToMarkdown(schema.nodeFromJSON(doc));
}

export async function saveAnswer(asker: Viewer, input: SaveInput, db: Db = getDb()): Promise<Saved> {
  return db.transaction(async (tx) => {
    const row = await ownAnswer(tx, asker, input.answerId, { lock: true });
    if (!row) return NOT_FOUND;
    if (row.outcome !== "answered") return { ok: false, reason: "not-answered", message: "Only an answer can be saved." };
    if (row.savedPageId) {
      const earlier = await getPage(tx, asker, row.savedPageId);
      if (earlier && !earlier.trashedAt) return { ok: true, pageId: earlier.id, replayed: true };
    }

    // The versions the answer cited, as they stand: each page still one the asker can open, and its text now.
    const cited = row.citedVersionIds.length
      ? await tx
          .select({ id: versions.id, pageId: versions.pageId, number: versions.number, markdown: versions.markdown, fileText: fileTexts.text })
          .from(versions)
          .leftJoin(fileTexts, eq(fileTexts.versionId, versions.id))
          .where(and(eq(versions.organisationId, asker.organisationId), inArray(versions.id, row.citedVersionIds)))
      : [];
    const sources = new Map<string, { pageId: string; title: string; kind: "doc" | "file" | "artifact"; number: number; text: string; savedFromAsk?: boolean }>();
    for (const v of cited) {
      const page = await getPage(tx, asker, v.pageId);
      if (!page || page.trashedAt) continue;
      const body = page.kind === "doc" ? (v.markdown === null ? "" : docText(v.markdown)) : (v.fileText ?? "");
      sources.set(v.id, { pageId: page.id, title: page.title, kind: page.kind, number: v.number, text: body });
    }
    const saved = await savedAnswers(tx, asker.organisationId, [...sources.values()].map((s) => s.pageId));
    for (const s of sources.values()) if (saved.has(s.pageId)) s.savedFromAsk = true;
    const claims = input.claims.slice(0, MAX_CLAIMS).flatMap((c) => {
      const words = c.text.trim();
      if (!words) return [];
      const citations = c.citations.flatMap((x) => {
        const source = sources.get(x.versionId);
        const quote = source ? locate(source.text, x.quote) : null;
        if (!source || !quote) return [];
        return [{ title: source.title, version: source.number, quote, href: citationHref({ id: source.pageId, kind: source.kind }, source.number, quote), savedFromAsk: source.savedFromAsk }];
      });
      // As in the answer: a claim none of whose citations still holds is not kept.
      return citations.length ? [{ text: words, citations }] : [];
    });

    const [me] = await tx.select({ email: users.email }).from(users).where(and(eq(users.id, asker.id), eq(users.organisationId, asker.organisationId)));
    if (!me) return NOT_FOUND;
    const spaceId = await ensurePersonalSpace(tx, { id: asker.id, organisationId: asker.organisationId, email: me.email });
    const place = await newPagePlace(tx, asker, { spaceId, title: input.question });
    const pageId = await insertPage(tx, { organisationId: asker.organisationId, ...place, kind: "doc" });
    const markdown = answerMarkdown(row.askedAt, claims);
    await withPageLock(tx, pageId, (ptx) => insertVersion(ptx, { organisationId: asker.organisationId, pageId, markdown, authorIds: [asker.id], channel: "editor", note: SAVED_FROM_ASK_NOTE }));
    await tx.update(askAnswers).set({ savedPageId: pageId }).where(eq(askAnswers.id, row.id));
    return { ok: true, pageId, replayed: false };
  });
}
