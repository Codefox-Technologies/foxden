import { and, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { blogChanges, users, type BlogChange } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers } from "@/lib/notifications/tell";
import { nameOf } from "@/lib/outward/asker";
import { BLOG_CHANGE_REFUSE, BLOG_LIMITS, BLOG_REFUSE } from "./words";

/**
 * The blog is public, so while the hold is on a tool's change to it waits for a person, who releases exactly the
 * change they saw. One waits at a time. A person's own change on a screen is never held.
 */

export type BlogChangeRow = typeof blogChanges.$inferSelect;

export const changeFields = (change: BlogChange): string[] =>
  "archive" in change && change.archive ? ["archived"] : "restore" in change && change.restore ? ["restored"] : Object.keys(change.fields ?? {}).sort();

export async function holdBlogChange(tx: Tx, by: User, change: BlogChange, opts: { note?: unknown; about: string }): Promise<Refused | BlogChangeRow> {
  const [open] = await tx.select({ id: blogChanges.id }).from(blogChanges).where(isNull(blogChanges.answeredAt)).limit(1);
  if (open) return { error: BLOG_REFUSE.waitsAlready };
  const askNote = typeof opts.note === "string" && opts.note.trim() ? opts.note.trim().slice(0, BLOG_LIMITS.note) : null;
  const [row] = await tx.insert(blogChanges).values({ id: newId("bch"), change, askedBy: by.id, askNote }).onConflictDoNothing().returning();
  // Two asks at once: the open-change index lets one in.
  if (!row) return { error: BLOG_REFUSE.waitsAlready };
  const category = "category" in change ? change.category : null;
  await writeAudit(tx, {
    actor: { type: "user", id: by.id },
    action: "blog.change_asked",
    targetType: category ? "blog_category" : "blog",
    targetId: category ?? "blog",
    meta: { fields: changeFields(change).join(",") },
  });
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: `${await nameOf(tx, by.id)} asks to change ${opts.about}`,
    body: "What readers see waits for you: release the change on Blog settings, or send it back with a reason.",
    href: "/blog/settings",
    groupKey: "blog:settings",
  });
  return row!;
}

/** The change that waits, or null. */
export async function openBlogChange(dbx: DbOrTx): Promise<BlogChangeRow | null> {
  const [row] = await dbx.select().from(blogChanges).where(isNull(blogChanges.answeredAt)).limit(1);
  return row ?? null;
}

export async function waitingBlogChange(dbx: DbOrTx): Promise<{ change: BlogChangeRow; askedByName: string | null; askedByAgent: boolean } | null> {
  const change = await openBlogChange(dbx);
  if (!change) return null;
  const [asker] = change.askedBy ? await dbx.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, change.askedBy)).limit(1) : [];
  return { change, askedByName: asker?.name ?? null, askedByAgent: asker?.kind === "agent" };
}

export async function lockedBlogChange(tx: Tx, changeId: string): Promise<Refused | BlogChangeRow> {
  const [change] = await tx.select().from(blogChanges).where(eq(blogChanges.id, changeId)).for("update").limit(1);
  if (!change || change.answeredAt) return { error: BLOG_CHANGE_REFUSE.noLongerWaiting };
  return change;
}

/** There is nothing left to release it on. */
export async function closeCategoryChange(tx: Tx, by: User, categoryId: string): Promise<void> {
  await tx
    .update(blogChanges)
    .set({ answer: "closed", answeredBy: by.id, answeredAt: new Date() })
    .where(and(isNull(blogChanges.answeredAt), sql`${blogChanges.change}->>'category' = ${categoryId}`));
}
