/**
 * A mention in a page's own text, told to the person mentioned (design §9): the delivery
 * lane hands this the write path's `library.version.created` event, after the watch fan-out
 * (lib/outbox/handlers/notices.ts), and it tells each person the version newly mentions, once, through
 * `notify()` (lib/notifications/notify.ts), which keeps §7.5 and each person's choices.
 *
 * - **Told on the version that adds the mention, never for one already there.** A person is told when the
 *   version mentions them more times than the version before it did. The mentions are read out of the doc
 *   (lib/editor/mention.ts), so one in code, or escaped, is none; one kept through an edit, moved, or cut and
 *   pasted back is not told again.
 * - **Only what people and their AI write:** an editor's session, an MCP write and an accepted suggestion. An
 *   import or a mirror's run, a rename's rewrite of links, and a restore (which puts back what an earlier
 *   version said, whose mentions were told when they were written) tell nobody.
 * - **Who is told** is resolved among the organisation's people by address, by a comment's rule
 *   (`resolveMentions`): never someone who cannot read the page, never an agent (no inbox), never someone
 *   switched off, never the version's only author. Every outcome is kept in the ledger (`text_mentions`,
 *   0038), once per version and person, so a retried event tells nobody twice; `notify()` checks the page
 *   and the person again at telling.
 * - A mention an AI wrote (an MCP write, or an agent's version) follows its person's "mentions made by an AI".
 */
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { resolveMentions } from "@/lib/comments/people";
import { pages, spaces, textMentions, users, versions, type MentionOutcome } from "@/lib/db/schema";
import { markdownToDoc } from "@/lib/doc/codec";
import { mentionsInDoc } from "@/lib/editor/mention";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify, type Notice } from "../notify";
import { namesWords, writerWords } from "../words";

/** The channels whose versions tell the people they newly mention. */
export const TELLING_CHANNELS = ["editor", "mcp", "proposal"] as const;

/** What a notice says in place of the passage when the version may hold a credential (§16.4). */
export const WITHHELD_PASSAGE = "This version may hold a credential, so its text is not sent here. Open Vulpes to read it.";

/** The most characters of the passage a notice quotes. */
const PASSAGE_CHARS = 280;

/** A person a version newly mentions: the address and name as written, and the passage that names them anew. */
export interface AddedMention {
  name: string;
  email: string;
  passage: string;
}

const mentions = (markdown: string) => (markdown.includes("mailto:") ? mentionsInDoc(markdownToDoc(markdown)) : new Map<string, never>());

/** Each person `after` mentions more times than `before` did, by address ignoring case, first mentioned first. */
export function addedMentions(before: string, after: string): AddedMention[] {
  const was = mentions(before);
  const out: AddedMention[] = [];
  for (const [key, now] of mentions(after)) {
    const then = was.get(key);
    if (now.count <= (then?.count ?? 0)) continue;
    const passage = now.passages.find((p) => !then?.passages.includes(p)) ?? now.passages[0]!;
    out.push({ name: now.name, email: now.email, passage });
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const clip = (s: string) => (s.length > PASSAGE_CHARS ? `${s.slice(0, PASSAGE_CHARS - 1).trimEnd()}…` : s);

export async function fanOut(payload: Record<string, unknown>, ctx: DeliveryContext): Promise<void> {
  const organisationId = str(payload.organisationId);
  const pageId = str(payload.pageId);
  const versionId = str(payload.versionId);
  const version = Number(payload.version);
  const channel = str(payload.channel);
  const authorIds = Array.isArray(payload.authorIds) ? payload.authorIds.filter((a): a is string => typeof a === "string") : [];
  if (!(TELLING_CHANNELS as readonly string[]).includes(channel) || !Number.isInteger(version)) return;

  const db = ctx.db;
  const [made] = await db
    .select({ markdown: versions.markdown, flagged: versions.credentialFlagged, at: versions.createdAt })
    .from(versions)
    .where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), eq(versions.id, versionId)));
  if (!made?.markdown) return;
  const [prior] = await db
    .select({ markdown: versions.markdown })
    .from(versions)
    .where(and(eq(versions.pageId, pageId), lt(versions.number, version)))
    .orderBy(desc(versions.number))
    .limit(1);
  const added = addedMentions(prior?.markdown ?? "", made.markdown);
  if (!added.length) return;
  const [page] = await db
    .select({ title: pages.title, trashedAt: pages.trashedAt, space: spaces.name })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.organisationId, organisationId), eq(pages.id, pageId)));
  if (!page || page.trashedAt) return;

  const soleAuthor = authorIds.length === 1 ? authorIds[0]! : "";
  const resolved = (await resolveMentions(db, { organisationId, pageId, authorId: soleAuthor }, added)).filter(
    (r): r is typeof r & { userId: string; outcome: MentionOutcome } => r.userId !== null && r.outcome !== "unknown",
  );
  if (!resolved.length) return;
  const writers = authorIds.length ? await db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(and(eq(users.organisationId, organisationId), inArray(users.id, authorIds))) : [];
  const viaAi = channel === "mcp" || !!payload.mcpSessionId;
  const byAi = viaAi || writers.some((u) => u.kind === "agent");

  await db.transaction(async (tx) => {
    // The first run decides each outcome; a retry finds them kept, and `notify()` tells nobody twice.
    await tx
      .insert(textMentions)
      .values(resolved.map((r) => ({ organisationId, pageId, versionId, version, userId: r.userId, outcome: r.outcome })))
      .onConflictDoNothing();
    const told = new Set(
      (await tx.select({ userId: textMentions.userId }).from(textMentions).where(and(eq(textMentions.versionId, versionId), eq(textMentions.outcome, "told")))).map((r) => r.userId),
    );
    const notices: Notice[] = resolved
      .filter((r) => told.has(r.userId))
      .map((r) => {
        const others = authorIds.map((id) => writers.find((u) => u.id === id)).filter((u) => !!u && u.id !== r.userId) as typeof writers;
        const passage = added.find((a) => a.email.toLowerCase() === r.email.toLowerCase())?.passage ?? "";
        return {
          organisationId,
          userId: r.userId,
          kind: "page.mention",
          title: `${namesWords(others.map((u) => writerWords(u.name, viaAi && u.kind === "person")))} mentioned you in ${page.title}`,
          body: made.flagged ? WITHHELD_PASSAGE : clip(passage),
          href: `/p/${pageId}`,
          ...(soleAuthor ? { actorId: soleAuthor } : {}),
          actorName: others[0]?.name ?? null,
          byAi,
          context: page.space,
          pageId,
          dedupeKey: `page.mention:${versionId}:${r.userId}`,
          at: made.at,
        };
      });
    await notify(tx, notices);
  });
}
