import { providerReportResponse } from "@codefox/shared/email/provider-reports";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { applyEmailEvent } from "@/modules/messaging/service";

export const runtime = "nodejs";

/** A complaint, a delay and a plain "sent" change nothing here. */
const EVENTS = {
  delivered: "email.delivered",
  opened: "email.opened",
  clicked: "email.clicked",
  bounced: "email.bounced",
} as const;

/**
 * The signature (`RESEND_WEBHOOK_SECRET`) and the replay window are the suite's
 * (`providerReportResponse`); the message is found by Resend's id for it.
 */
export async function POST(req: Request): Promise<Response> {
  return providerReportResponse(req, {
    secret: env().RESEND_WEBHOOK_SECRET,
    onReport: async ({ type, messageId, at }) => {
      if (!messageId || !(type in EVENTS)) return;
      const event = EVENTS[type as keyof typeof EVENTS];
      await db.transaction((tx) => applyEmailEvent(tx, messageId, event, at));
    },
  });
}
