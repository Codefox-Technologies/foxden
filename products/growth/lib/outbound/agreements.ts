import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { channelPermissions, contacts, type ChannelPermissionChannel } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Via } from "@/lib/outward/hold";
import { AGREEMENT_COPY } from "./words";
import { latestAgreement } from "./ask";

/**
 * An agreement is a consent: evidence a tool must never invent, so only a member on the screen records one. Every
 * write is a new row; the latest per person and channel is the state. Withdrawing is open to anyone, a tool too.
 */
export async function recordAgreement(
  db: Db,
  by: User,
  via: Via,
  input: { contactId: string; channel: ChannelPermissionChannel; said: string },
): Promise<Refused | { id: string }> {
  if (via !== "screen") return { error: AGREEMENT_COPY.toolRefused };
  const said = input.said.trim();
  if (!said) return { error: AGREEMENT_COPY.saidMissing };
  if (said.length > 500) return { error: AGREEMENT_COPY.saidTooLong };
  return db.transaction(async (tx) => {
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId));
    if (!contact) return { error: AGREEMENT_COPY.noContact };
    const id = newId("chp");
    const row: typeof channelPermissions.$inferInsert = { id, contactId: input.contactId, channel: input.channel, state: "granted", wording: said, source: "person", evidence: { from: "person" }, recordedBy: by.id, at: new Date() };
    await tx.insert(channelPermissions).values(row);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.agreement_recorded", targetType: "contact", targetId: input.contactId, meta: { channel: input.channel } });
    return { id };
  });
}

/**
 * A manager took the person off the do-not-mail list by hand: their No to the one ask is lifted with it. Nothing else
 * is: a withdrawn agreement stays.
 */
export async function liftRefusal(tx: DbOrTx, contactId: string, by: Pick<User, "id">): Promise<void> {
  if ((await latestAgreement(tx, contactId, "outreach"))?.state !== "refused") return;
  const row: typeof channelPermissions.$inferInsert = { id: newId("chp"), contactId, channel: "outreach", state: "lifted", wording: null, source: "person", evidence: { from: "do_not_mail" }, recordedBy: by.id, at: new Date() };
  await tx.insert(channelPermissions).values(row);
}

/** Nothing changes when none stands. */
export async function withdrawAgreement(
  db: Db,
  by: { userId: string | null; via: Via | "system" },
  input: { contactId: string; channel: ChannelPermissionChannel; source: "person" | "culpeo"; at?: Date },
): Promise<{ withdrawn: boolean }> {
  return db.transaction(async (tx) => {
    const now = await latestAgreement(tx, input.contactId, input.channel);
    if (now?.state !== "granted") return { withdrawn: false };
    const row: typeof channelPermissions.$inferInsert = { id: newId("chp"), contactId: input.contactId, channel: input.channel, state: "withdrawn", wording: null, source: input.source, evidence: { from: input.source }, recordedBy: by.userId, at: input.at ?? new Date() };
    await tx.insert(channelPermissions).values(row);
    await writeAudit(tx, { actor: by.userId ? { type: "user", id: by.userId } : { type: "system" }, action: "outreach.agreement_withdrawn", targetType: "contact", targetId: input.contactId, meta: { channel: input.channel, source: input.source } });
    return { withdrawn: true };
  });
}
