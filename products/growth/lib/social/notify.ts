import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { postTargets } from "@/lib/db/schema";
import { managerIds, tellManagers, tellPerson, type AreaNotice } from "@/lib/notifications/tell";
import type { PostRow } from "./posts";

/** Unread notices about one post fold into one (`groupKey`). */

const href = (p: Pick<PostRow, "id">) => `/posts/${p.id}`;

/** The managers for a company post, its owner for a person's own. */
export async function tellDeciders(dbx: DbOrTx, post: Pick<PostRow, "ownerId">, notice: AreaNotice): Promise<void> {
  if (post.ownerId) await tellPerson(dbx, post.ownerId, notice);
  else await tellManagers(dbx, notice);
}

export async function tellAsked(dbx: DbOrTx, post: Pick<PostRow, "id" | "name" | "ownerId" | "askNote" | "askedFor">, asker: string): Promise<void> {
  await tellDeciders(dbx, post, {
    topic: "asks",
    tone: "warning",
    title: `${asker} asks to publish "${post.name}"`,
    body: post.askNote ?? (post.askedFor ? "At the time it asks for." : "Now."),
    href: href(post),
    groupKey: `post-asked:${post.id}`,
  });
}

export async function tellAnswer(dbx: DbOrTx, post: Pick<PostRow, "id" | "name">, askerId: string | null, answer: { released: true } | { sentBack: string }, by: string): Promise<void> {
  await tellPerson(dbx, askerId, {
    topic: "answers",
    tone: "released" in answer ? "success" : "warning",
    title: "released" in answer ? `"${post.name}" was released` : `"${post.name}" was sent back`,
    body: "released" in answer ? null : answer.sentBack,
    href: href(post),
    groupKey: `post-answer:${post.id}`,
  }, by);
}

export async function tellWent(dbx: DbOrTx, post: Pick<PostRow, "id" | "name" | "ownerId" | "releasedBy">, counts: { published: number; failed: number; unknown: number; skipped: number }): Promise<void> {
  const all = counts.failed + counts.unknown + counts.skipped === 0;
  // In the words its page and `get_post` say (`post_targets.failure_detail`).
  const why = counts.failed ? await dbx.select({ said: postTargets.failureDetail }).from(postTargets).where(and(eq(postTargets.postId, post.id), eq(postTargets.state, "failed"))).orderBy(postTargets.position).limit(2) : [];
  const said = why.map((w) => (w.said && w.said.length > 240 ? `${w.said.slice(0, 239)}…` : w.said)).filter(Boolean).join(" ");
  const notice: AreaNotice = all
    ? { topic: "answers", tone: "success", title: `"${post.name}" is published`, body: counts.published === 1 ? "On its account." : `On all ${counts.published} accounts.`, href: href(post), groupKey: `post-went:${post.id}` }
    : {
        topic: "trouble",
        tone: counts.published ? "warning" : "danger",
        title: counts.published ? `"${post.name}" is partly published` : counts.unknown ? `"${post.name}": not known whether it went` : `"${post.name}" did not go`,
        body: [counts.published ? `${counts.published} published` : null, counts.failed ? `${counts.failed} did not go` : null, counts.unknown ? `${counts.unknown} not known` : null, counts.skipped ? `${counts.skipped} left out` : null].filter(Boolean).join(", ") + `.${said ? ` ${said}` : ""} Its page says why.`,
        href: href(post),
        groupKey: `post-went:${post.id}`,
      };
  await tellPerson(dbx, post.releasedBy, notice);
  if (!all) {
    if (post.ownerId) {
      if (post.ownerId !== post.releasedBy) await tellPerson(dbx, post.ownerId, notice);
    } else for (const id of await managerIds(dbx)) if (id !== post.releasedBy) await tellPerson(dbx, id, notice);
  }
}
