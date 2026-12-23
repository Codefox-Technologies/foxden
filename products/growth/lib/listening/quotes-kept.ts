import { and, inArray, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { mentions } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";

/**
 * A copy never brings back a forgotten author's words: every path that copies an email document into something not
 * yet sent keeps a mention's quote only while that mention is still held, read in the copying transaction with a
 * share lock. A Forget locks its mentions before it strips, so a copy either waits and finds them gone, or goes first
 * and is stripped by it.
 */
export async function withoutGoneQuotes(dbx: DbOrTx, doc: EmailDocument): Promise<EmailDocument> {
  const named = [...new Set(doc.blocks.flatMap((b) => (b.type === "quote" && "mentionId" in b && typeof b.mentionId === "string" ? [b.mentionId] : [])))];
  if (!named.length) return doc;
  const held = new Set(
    (await dbx.select({ id: mentions.id }).from(mentions).where(and(inArray(mentions.id, named), isNotNull(mentions.words))).for("share")).map((m) => m.id),
  );
  if (named.every((id) => held.has(id))) return doc;
  return { ...doc, blocks: doc.blocks.filter((b) => !(b.type === "quote" && "mentionId" in b && typeof b.mentionId === "string" && !held.has(b.mentionId))) };
}

export const mentionIdsIn = (value: unknown): string[] => [...new Set([...JSON.stringify(value ?? null).matchAll(/"mentionId":"(mnt_[0-9A-Za-z]{16})"/g)].map((m) => m[1]!))];

/** Before any lock a Forget takes after them: a journey's draft save takes them before its journey, as Forget does. */
export async function holdMentions(tx: DbOrTx, ids: readonly string[]): Promise<void> {
  if (ids.length) await tx.select({ id: mentions.id }).from(mentions).where(inArray(mentions.id, [...ids])).orderBy(mentions.id).for("share");
}
