import { and, eq } from "drizzle-orm";
import { conversationOpenWith } from "@codefox/shared/suite/growth-messages.ts";
import type { Db } from "@/lib/db/client";
import { enrolments, enrolmentSteps, instanceSettings } from "@/lib/db/schema";
import { askCulpeoDoor } from "../culpeo-ask";
import { culpeoLink } from "../practice-culpeo";
import { ENGINE_WORDS } from "../words";

/**
 * Culpeo answers yes or no and since when, never a word of the conversation. Asked only while Culpeo is
 * linked and Settings, Outreach has it on; a Culpeo without this door (404) holds nothing.
 * A linked Culpeo that cannot be asked is never read as a no: the email waits and is looked at again in
 * ten minutes. Emails only: a call, a WhatsApp template and a LinkedIn step are not asked about.
 */

/** Null when a linked Culpeo did not say. */
export type SupportAsk = (email: string, at: Date) => Promise<{ open: boolean } | null>;

const TALKING_WAIT_MS = 3_600_000;
const SILENT_WAIT_MS = 10 * 60_000;
/** The lines this look leaves on a step that waits, which it also takes off. */
export const SUPPORT_WAITS: readonly string[] = [ENGINE_WORDS.supportTalking, ENGINE_WORDS.supportSilent];

const askCulpeo: SupportAsk = async (email, at) => {
  const asked = await askCulpeoDoor(conversationOpenWith, { email }, { at, timeoutMs: 5_000 });
  if (asked.ok) return asked.data;
  return asked.why === "off" || asked.why === "absent" ? { open: false } : null;
};

/** Null: it may go on to its claim. Otherwise the step is put ahead, saying why. */
export async function supportHolds(db: Db, stepRowId: string, now: Date, ask?: SupportAsk): Promise<string | null> {
  const [row] = await db
    .select({ kind: enrolmentSteps.kind, state: enrolmentSteps.state, dueAt: enrolmentSteps.dueAt, skipReason: enrolmentSteps.skipReason, address: enrolments.address, enrolment: enrolments.state })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .where(eq(enrolmentSteps.id, stepRowId))
    .limit(1);
  // Only an email that would otherwise be claimed now; one in a provider's hands is settled, never held.
  if (!row || row.kind !== "email" || row.state !== "due" || row.dueAt.getTime() > now.getTime() || row.enrolment !== "active" || !row.address) return null;
  const linked = !!ask || culpeoLink() !== null;
  const on = linked && (await db.select({ on: instanceSettings.outreachWaitForSupport }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1))[0]?.on !== false;
  const answer = on ? await (ask ?? askCulpeo)(row.address, now) : { open: false };
  const still = and(eq(enrolmentSteps.id, stepRowId), eq(enrolmentSteps.state, "due"));
  if (answer && !answer.open) {
    // The conversation is resolved, or the setting or the link went: the line no longer stands on the step.
    if (row.skipReason && SUPPORT_WAITS.includes(row.skipReason)) await db.update(enrolmentSteps).set({ skipReason: null }).where(still);
    return null;
  }
  const why = answer ? ENGINE_WORDS.supportTalking : ENGINE_WORDS.supportSilent;
  await db.update(enrolmentSteps).set({ dueAt: new Date(now.getTime() + (answer ? TALKING_WAIT_MS : SILENT_WAIT_MS)), skipReason: why }).where(still);
  return why;
}
