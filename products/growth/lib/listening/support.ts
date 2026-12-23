import { eq } from "drizzle-orm";
import { type GrowthHandover } from "@codefox/shared/contracts/growth-culpeo.ts";
import { conversationHandOver } from "@codefox/shared/suite/growth-messages.ts";
import type { Refused } from "@/lib/access/manage";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { mentions, type MentionSupport } from "@/lib/db/schema";
import { askCulpeoDoor } from "@/lib/outbound/culpeo-ask";
import { culpeoLink } from "@/lib/outbound/practice-culpeo";
import { mentionFor } from "./fennec";
import { OWN_LINE_MAX } from "./fennec-words";
import { INBOX_REFUSE } from "./inbox-words";
import { SUPPORT_REFUSE } from "./support-words";

/**
 * Only by a person's press or a tool acting as a person, never by a rule. Nothing reaches the person
 * (the reply is written in Culpeo), so this is not held for a release. An email address is sent only
 * when typed, and nothing past the keeping rule.
 * Once per mention: asked again, Culpeo answers the same conversation. The mention keeps where it is,
 * never a name or an address of the person's.
 */

export interface SupportInput {
  name?: unknown;
  email?: unknown;
  /** A line of the presser's own, which support reads first. */
  note?: unknown;
}

export interface HandedToSupport {
  conversationId: string;
  url: string;
  /** By name, in Culpeo. */
  inbox: string;
  /** False: this mention was already with support, and this is the same conversation. */
  created: boolean;
}

/** The item's action is drawn, and the tool acts, only then. The practice Culpeo counts. */
export const supportLinked = (): boolean => culpeoLink() !== null;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const TROUBLE = { absent: SUPPORT_REFUSE.absent, refused: SUPPORT_REFUSE.refused, unreachable: SUPPORT_REFUSE.unreachable, unreadable: SUPPORT_REFUSE.unreadable } as const;

export async function handToSupport(db: Db, by: User, id: string, input: SupportInput = {}, now: Date = new Date()): Promise<Refused | HandedToSupport> {
  if (!supportLinked()) return { error: SUPPORT_REFUSE.alone };
  const m = await mentionFor(db, id, now);
  if (!m) return { error: INBOX_REFUSE.notFound };
  if (!m.url) return { error: SUPPORT_REFUSE.noLink };
  const name = text(input.name) ?? m.name ?? m.handle;
  if (!name) return { error: m.bound ? SUPPORT_REFUSE.nameTerms : SUPPORT_REFUSE.name };
  if (name.length > 200) return { error: SUPPORT_REFUSE.nameLong };
  const typed = text(input.email);
  if (typed && !isEmail(typed)) return { error: SUPPORT_REFUSE.email };
  const note = text(input.note);
  if (note && note.length > OWN_LINE_MAX) return { error: SUPPORT_REFUSE.ownLine };

  const request: GrowthHandover = {
    mentionId: m.id,
    name,
    handle: m.handle,
    email: typed ? normalizeEmail(typed) : null,
    words: m.words,
    source: m.source,
    mentionUrl: m.url,
    itemUrl: m.itemUrl,
    staffName: by.name.trim().slice(0, 200) || by.email,
    staffEmail: by.email,
    note,
  };
  const asked = await askCulpeoDoor(conversationHandOver, request, { at: now });
  if (!asked.ok) return { error: asked.why === "off" ? SUPPORT_REFUSE.alone : SUPPORT_REFUSE.failed(TROUBLE[asked.why]) };
  // Culpeo's own refusal (no inbox to put it in), in its words.
  if (!asked.data.ok) return { error: asked.data.words };
  const made = asked.data;
  const entry: MentionSupport = { conversation_id: made.conversationId, url: made.url, by: by.id, at: now.toISOString() };
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ support: mentions.support }).from(mentions).where(eq(mentions.id, id)).for("update").limit(1);
    // Forgotten while Culpeo answered: the conversation stays there, and nothing is kept here. A second
    // press for the same conversation writes nothing.
    if (!row || row.support?.conversation_id === made.conversationId) return;
    await tx.update(mentions).set({ support: entry }).where(eq(mentions.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "inbox.handed_to_support", targetType: "mention", targetId: id, meta: { created: made.created } });
  });
  return { conversationId: made.conversationId, url: made.url, inbox: made.inbox, created: made.created };
}
