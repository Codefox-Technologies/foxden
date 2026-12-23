import { and, eq, isNull } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  type FennecPersonResponse,
  type FennecSequenceAddResponse,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { marketingOfPerson, sequenceAdd, sequenceStop } from "@codefox/shared/suite/growth-messages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { contacts, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";

/**
 * Read as the page opens and never kept. Both acts go as the person who pressed; Swift decides what they
 * may do, and an add waits there for a person's click while Swift's hold is on. A Swift that does not
 * answer never breaks the page.
 */

/** `off`: not linked. `silent`: linked, and Swift did not answer (or is too old to). */
export type MarketingView = { state: "off" } | { state: "silent" } | ({ state: "answered" } & FennecPersonResponse);

export const MARKETING_WORDS = {
  off: "Swift is not linked to this Fennec.",
  silent: "Swift did not answer. Try again in a moment.",
  gone: "That contact is not in Fennec any more.",
  stopped: "Their outreach in Swift is stopped.",
  recordGone: "That record is not in Fennec any more.",
  noneGoing: "Nobody there is in a sequence in Swift now.",
} as const;

export const READ_TIMEOUT_MS = 4_000;
export const WRITE_TIMEOUT_MS = 15_000;

export function peer(): { origin: string; secret: string } | null {
  const secret = env().GROWTH_FENNEC_SECRET;
  const origin = originFor("growth", process.env);
  return secret && origin ? { origin, secret } : null;
}

/** Null when Swift gave no answer that can be read. */
export async function ask<Ask, Answer>(to: { origin: string; secret: string }, message: SuiteMessage<Ask, Answer>, data: Ask, timeoutMs: number): Promise<Answer | null> {
  const said = await askPeer(message, data, { from: "fennec", to: "growth", peer: to, timeoutMs });
  return said.ok ? said.data : null;
}

export async function emailOf(db: Db, userId: string): Promise<string | null> {
  const [row] = await db.select({ email: users.email }).from(users).where(and(eq(users.id, userId), isNull(users.disabledAt))).limit(1);
  return row?.email ?? null;
}

async function contactExists(db: Db, contactId: string): Promise<boolean> {
  const [row] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).limit(1);
  return Boolean(row);
}

export async function marketingOf(db: Db, input: { contactId: string; userId: string }): Promise<MarketingView> {
  const to = peer();
  if (!to) return { state: "off" };
  const actorEmail = await emailOf(db, input.userId);
  if (!actorEmail) return { state: "silent" };
  const answer = await ask(to, marketingOfPerson, { contactId: input.contactId, actorEmail }, READ_TIMEOUT_MS);
  return answer ? { state: "answered", ...answer } : { state: "silent" };
}

export const refuse = (reason: string, words: string) => ({ ok: false as const, reason, words });

/** `key` is one per press, so a second delivery adds nobody twice. */
export async function addToGrowthSequence(
  db: Db,
  input: { contactId: string; sequenceId: string; reason: string | null; key: string; userId: string },
): Promise<FennecSequenceAddResponse> {
  const to = peer();
  if (!to) return refuse("not_linked", MARKETING_WORDS.off);
  const actorEmail = await emailOf(db, input.userId);
  if (!actorEmail || !(await contactExists(db, input.contactId))) return refuse("gone", MARKETING_WORDS.gone);
  const payload = { key: input.key, actorEmail, contactId: input.contactId, sequenceId: input.sequenceId, reason: input.reason?.trim().slice(0, 500) || null };
  const answer = await ask(to, sequenceAdd, payload, WRITE_TIMEOUT_MS);
  if (!answer) return refuse("no_answer", MARKETING_WORDS.silent);
  if (answer.ok) {
    await writeAudit(db, { actorUserId: input.userId, action: "contact.sequence_asked", entityType: "contact", entityId: input.contactId, after: { sequenceId: input.sequenceId, outcome: answer.outcome } });
  }
  return answer;
}

/** Never held in Swift: it takes effect at once. */
export async function stopGrowthOutreach(db: Db, input: { contactId: string; userId: string }, now: Date = new Date()): Promise<{ ok: true; words: string } | { ok: false; reason: string; words: string }> {
  const to = peer();
  if (!to) return refuse("not_linked", MARKETING_WORDS.off);
  const actorEmail = await emailOf(db, input.userId);
  if (!actorEmail || !(await contactExists(db, input.contactId))) return refuse("gone", MARKETING_WORDS.gone);
  const payload = { key: newId("stp"), contactId: input.contactId, dealId: null, reason: "Stopped in Fennec", at: now.toISOString(), actorEmail };
  const answer = await ask(to, sequenceStop, payload, WRITE_TIMEOUT_MS);
  if (!answer) return refuse("no_answer", MARKETING_WORDS.silent);
  await writeAudit(db, { actorUserId: input.userId, action: "contact.outreach_stopped", entityType: "contact", entityId: input.contactId });
  return { ok: true, words: MARKETING_WORDS.stopped };
}
