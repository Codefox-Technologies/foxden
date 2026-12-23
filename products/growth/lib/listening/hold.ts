import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { AnswerBy } from "@/lib/db/schema/listening";
import { holdOn, type Via } from "@/lib/outward/hold";
import { getListeningSettings } from "./settings";

/**
 * The one hold (`lib/outward/hold.ts`), plus LinkedIn's rule (its API terms forbid automating posting, so an answer
 * there asked through a tool always waits), plus who may answer. Every way an answer leaves calls it.
 * A person allowed to answer sends now; a member while only managers may answer asks. A tool's call asks while the
 * hold is on; off, it sends as its person could on a screen, except on LinkedIn, always an ask.
 * Stopping is never held.
 */

export type ReplyRight = "send" | "ask";

/** Never an agent. */
export const mayAnswer = (by: Pick<User, "kind" | "role">, answerBy: AnswerBy): boolean => by.kind !== "agent" && (answerBy === "anyone" || canManage(by));

export function replyRightOf(input: { by: Pick<User, "kind" | "role">; via: Via; hold: boolean; linkedin: boolean; answerBy: AnswerBy }): ReplyRight {
  const { by, via, hold, linkedin, answerBy } = input;
  const agent = by.kind === "agent";
  const tool = agent || via === "tool";
  if (!tool) return mayAnswer(by, answerBy) ? "send" : "ask";
  if (hold || linkedin) return "ask";
  // The hold is off: a tool sends as its person could on a screen; an agent only while anyone may answer.
  if (agent) return answerBy === "anyone" ? "send" : "ask";
  return mayAnswer(by, answerBy) ? "send" : "ask";
}

export async function replyRight(dbx: DbOrTx, by: User, network: string, via: Via): Promise<ReplyRight> {
  const [hold, settings] = await Promise.all([holdOn(dbx), getListeningSettings(dbx)]);
  return replyRightOf({ by, via, hold, linkedin: network === "linkedin", answerBy: settings.answerBy });
}

export async function mayRelease(dbx: DbOrTx, by: User): Promise<boolean> {
  return mayAnswer(by, (await getListeningSettings(dbx)).answerBy);
}
