import { emitSuiteEventVia } from "@codefox/shared/contracts/suite-events-emit.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { bugReportOrgId, env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { forms, responses, suiteEventOutbox } from "@/lib/db/schema";
import { suiteEventsConfig } from "./config";

/** The most of a form's name an event carries (the catalogue's limit). */
const FORM_NAME_MAX = 200;

/** One event for each response: the outbox's key absorbs a repeat, and so does Admin's (product, id). */
export const responseSubmittedEventId = (responseId: string) => `soe_${responseId}`;

/**
 * An event starts work in other products, and a preview must not. Never an answer, a hidden value or who answered.
 * A failure is logged and swallowed inside a savepoint: the feed must never cost a respondent their submit.
 */
export async function announceResponse(tx: DbOrTx, responseId: string): Promise<void> {
  if (!suiteEventsConfig()) return;
  try {
    await tx.transaction(async (sp) => {
      const [row] = await sp
        .select({ formId: forms.id, formName: forms.name, submittedAt: responses.submittedAt })
        .from(responses)
        .innerJoin(forms, eq(forms.id, responses.formId))
        .where(and(
          eq(responses.id, responseId),
          inArray(responses.status, ["submitted", "edited"]),
          eq(responses.suspectedSpam, false),
          eq(responses.testMode, false),
          isNull(responses.deletedAt),
        ))
        .limit(1);
      if (!row?.submittedAt) return;
      const eventId = responseSubmittedEventId(responseId);
      await emitSuiteEventVia(
        {
          enabled: () => true,
          newEventId: () => eventId,
          // Pampas is one organisation for each server: the one its bug reports and agent tools already name.
          orgId: bugReportOrgId(),
          insert: async (event) => (await sp.insert(suiteEventOutbox).values({ id: event.id, event }).onConflictDoNothing().returning({ id: suiteEventOutbox.id })).length > 0,
        },
        {
          type: "pampas.response.submitted",
          eventId,
          subject: { formId: row.formId, responseId },
          data: {
            // Cut to the limit, never through the middle of a character (half of one is not valid text to store).
            formName: row.formName.slice(0, FORM_NAME_MAX).replace(/[\uD800-\uDBFF]$/, ""),
            submittedAt: row.submittedAt.toISOString(),
            url: `${env().BASE_URL}/forms/${row.formId}/responses/${responseId}`,
          },
        },
      );
    });
  } catch (error) {
    console.error(`[suite-events] response not recorded: ${error instanceof Error ? error.message : String(error)}`);
  }
}
