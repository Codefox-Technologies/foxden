import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import type { PageStartAsk, PageStarted } from "@codefox/shared/suite/library-messages.ts";
import { decideAccess } from "@/lib/access/feed";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { pages, users } from "@/lib/db/schema";
import { docToMarkdown, schema } from "@/lib/doc/codec";
import { withPageLock } from "@/lib/doc/log";
import { insertPage, newPagePlace } from "@/lib/pages/write";
import { markUntrusted } from "@/lib/write/untrusted";
import { insertVersion } from "@/lib/write/versions";

/**
 * A question somebody answered in another app, begun as a page (`pageStart`): the answer, under the question, in the
 * person's own space, for them to finish and move where the team reads it. Written as a saved answer is
 * (lib/ask/save.ts). The question is a stranger's words, so the version is marked as outside text.
 *
 * The page's id comes from the app, the person and the app's own key, so asking twice finds the first page.
 */
export async function startPage(db: Db, from: string, ask: PageStartAsk): Promise<PageStarted> {
  const [me] = await db
    .select({ id: users.id, organisationId: users.organisationId, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.email, ask.viewerEmail), eq(users.kind, "person"), isNull(users.deactivatedAt)))
    .limit(1);
  if (!me || !logAccessDecision(me.id, await decideAccess(me.id))) return { state: "no_access" };
  const id = `pge_${createHash("sha256").update(JSON.stringify([from, me.id, ask.key])).digest("hex").slice(0, 24)}`;
  const made = (title: string): PageStarted => ({ state: "made", page: { id, title, url: `${env().BASE_URL.replace(/\/+$/, "")}/p/${id}` } });
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${id}))`);
    const [there] = await tx.select({ title: pages.title }).from(pages).where(eq(pages.id, id));
    if (there) return made(there.title);
    const spaceId = await ensurePersonalSpace(tx, me);
    const question = ask.question.replace(/\s+/g, " ");
    const place = await newPagePlace(tx, me, { spaceId, title: question.length > 120 ? `${question.slice(0, 119).trimEnd()}…` : question });
    await insertPage(tx, { id, organisationId: me.organisationId, ...place, kind: "doc" });
    const markdown = paragraphs(question.length > 120 ? [question, ...ask.answer.split("\n")] : ask.answer.split("\n"));
    const version = await withPageLock(tx, id, (ptx) => insertVersion(ptx, { organisationId: me.organisationId, pageId: id, markdown, authorIds: [me.id], channel: "editor", note: "Begun from an answer in Support" }));
    await markUntrusted(tx, { organisationId: me.organisationId, versionId: version.id }, "other");
    return made(place.title);
  });
}

/** Plain words as paragraphs, a line each, through the codec, so a `#` or a `[[` in them stays a word. */
function paragraphs(texts: string[]): string {
  const content = texts.map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));
  return docToMarkdown(schema.nodeFromJSON({ type: "doc", content }));
}
