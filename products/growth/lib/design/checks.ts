import type { Area } from "@/lib/areas";
import type { RuleGroup } from "@/lib/audience/rules/tree";
import type { DbOrTx } from "@/lib/db/client";
import type { EmailDocument } from "./document";

export interface EmailCheckInput {
  kind: "campaign" | "journey";
  id: string;
  step?: string;
  document: EmailDocument;
  subject: string;
  /**
   * Every rule tree that picks them (a journey's trigger, the conditions on the path to the email in either lane, and
   * its exits). No rules: everyone on the topic.
   */
  /**
   * A journey's: the topic its emails go out on and the one whose joining starts it. A campaign's topic is read from
   * the campaign itself.
   */
  audience: { rules: RuleGroup[]; words: string; topics?: string[] };
  /**
   * A condition picks who sees a block, so a check on who an email picks (review gating) reads them beside the
   * audience's.
   */
  conditions?: Array<{ name: string; rules: RuleGroup }>;
}

export interface EmailCheckResult {
  blocking: string[];
  advice: string[];
}

export type EmailCheck = (dbx: DbOrTx, input: EmailCheckInput) => Promise<EmailCheckResult>;

/** Loaded when called and never at import: the areas' modules may import the campaigns' own. */
export const AREA_EMAIL_CHECKS = {
  studio: async () => (await import("@/lib/studio/email-checks")).studioEmailChecks,
  feedback: async () => (await import("@/lib/feedback/email-checks")).feedbackEmailChecks,
  emails: async () => (await import("@/lib/emails/email-checks")).emailsEmailChecks,
  delivery: async () => (await import("@/lib/delivery/email-checks")).deliveryEmailChecks,
} as const satisfies Partial<Record<Area, () => Promise<readonly EmailCheck[]>>>;

export async function emailChecks(): Promise<readonly EmailCheck[]> {
  return (await Promise.all(Object.values(AREA_EMAIL_CHECKS).map((load) => load()))).flat();
}

export async function runEmailChecks(dbx: DbOrTx, input: EmailCheckInput): Promise<EmailCheckResult> {
  const out: EmailCheckResult = { blocking: [], advice: [] };
  for (const check of await emailChecks()) {
    const found = await check(dbx, input);
    out.blocking.push(...found.blocking);
    out.advice.push(...found.advice);
  }
  return out;
}
