import { z } from "zod/v3";
import { addBusinessDays } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { recordActivity } from "@/modules/activities/service";
import { createTask } from "@/modules/tasks/service";

/**
 * The timeline's activity composer: a note, a meeting or a call summary with participants, duration and outcome,
 * optionally spawning a linked follow-up task in the same transaction. The composer on every record page and
 * `add_note` (with its `kind` and the rest) both log through `logComposerEntry`.
 */
export const composerSchema = z.object({
  kind: z.enum(["note", "meeting", "call"]),
  body: z.string().min(1).max(20_000),
  contactId: z.string().optional(),
  dealId: z.string().optional(),
  companyId: z.string().optional(),
  participants: z.string().max(500).optional(),
  durationMinutes: z.coerce.number().int().min(0).max(24 * 60).optional(),
  outcomeSummary: z.string().max(2000).optional(),
  followUpTitle: z.string().max(300).optional(),
  followUpDays: z.coerce.number().int().min(0).max(90).optional(),
});

export type ComposerEntry = z.infer<typeof composerSchema>;

const KIND_TITLES = { note: "Note", meeting: "Meeting", call: "Call" } as const;

/**
 * Log one entry. Its subject is the opportunity when one is named, else the person; the company only when neither
 * is (the company page logs against the company itself). The caller has checked one of the three is there.
 */
export async function logComposerEntry(
  tx: DbOrTx,
  input: ComposerEntry,
  actorUserId: string,
): Promise<{ activityId: string; followUpTaskId: string | null; onCompany: string | undefined }> {
  const onCompany = !input.contactId && !input.dealId ? input.companyId : undefined;
  let followUpTaskId: string | null = null;
  if (input.followUpTitle) {
    followUpTaskId = await createTask(tx, {
      title: input.followUpTitle,
      contactId: input.contactId ?? null,
      dealId: input.dealId ?? null,
      ...(onCompany ? { subjectType: "company" as const, subjectId: onCompany } : {}),
      ownerId: actorUserId,
      createdBy: actorUserId,
      dueAt: addBusinessDays(new Date(), input.followUpDays ?? 1),
    });
  }
  const activityId = await recordActivity(tx, {
    kind: input.kind,
    subjectType: input.dealId ? "deal" : onCompany ? "company" : "contact",
    subjectId: input.dealId ?? onCompany ?? input.contactId!,
    contactId: input.contactId ?? null,
    dealId: input.dealId ?? null,
    actorUserId,
    title: KIND_TITLES[input.kind],
    body: input.body,
    participants: input.participants
      ? input.participants.split(",").map((p) => p.trim()).filter(Boolean)
      : null,
    durationMinutes: input.durationMinutes ?? null,
    outcomeSummary: input.outcomeSummary ?? null,
    followUpTaskId,
  });
  return { activityId, followUpTaskId, onCompany };
}
