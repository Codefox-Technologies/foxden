import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";

export async function topicsOffOnly(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.select({ on: instanceSettings.journeysTopicsOffOnly }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.on === true;
}

/**
 * The topic rules that mail someone put on as an existing customer: they must match `lib/audience/consent.ts`'s
 * mailability.
 */
export const CUSTOMER_RULES: readonly string[] = ["customers", "not_unsubscribed"];
export const topicAskedOnly = (name: string): string =>
  `${name} mails only people who asked, so nobody put on it as a customer would be mailed: set its rule to include existing customers on the topic's page, or choose another topic.`;

export const TOPICS_RULE_COPY = {
  label: "Journeys may only take people off topics",
  on: "On: no journey puts anyone on a topic; a Put on a topic step is refused.",
  off: "Off: a journey may put people on a topic as existing customers, never anyone who left it or is on the do-not-mail list.",
  refuse: `Journeys may only take people off topics here (Settings, Sending): take the Put on a topic step out, or ask a person who can manage ${HEAD.name} to change that.`,
  setRefuse: `Only a person who can manage ${HEAD.name} can change what journeys may do with topics.`,
  offByTool: "While what assistants ask waits for a person, a tool cannot let journeys put people on topics: a person chooses it on Settings, Sending.",
} as const;

/**
 * A manager's, never an agent's. While the hold is on, a tool may turn it on but not off: putting people on topics
 * lets more mail go.
 */
export async function setTopicsOffOnly(db: Db, by: User, on: unknown, via: Via = "screen"): Promise<Refused | { on: boolean; changed: boolean }> {
  return db.transaction((tx) => setTopicsOffOnlyIn(tx, by, on, via));
}

export async function setTopicsOffOnlyIn(tx: Tx, by: User, on: unknown, via: Via): Promise<Refused | { on: boolean; changed: boolean }> {
  if (by.kind === "agent" || !canManage(by)) return { error: TOPICS_RULE_COPY.setRefuse };
  if (typeof on !== "boolean") return { error: "off_only is true or false." };
  const was = await topicsOffOnly(tx);
  if (was === on) return { on, changed: false };
  if (was && !on && (await mustAsk(tx, by, via))) return { error: TOPICS_RULE_COPY.offByTool };
  await tx.update(instanceSettings).set({ journeysTopicsOffOnly: on, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.topics_rule_changed", targetType: "settings", meta: { off_only: on } });
  return { on, changed: true };
}
