import { providerReportResponse } from "@codefox/shared/email/provider-reports.ts";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { applyReport } from "@/lib/mail/reports";

/** With no `RESEND_WEBHOOK_SECRET` this answers 503, and the provider keeps the report until there is one. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request): Promise<Response> {
  return providerReportResponse(req, {
    secret: env().RESEND_WEBHOOK_SECRET,
    onReport: (report) => applyReport(getDb(), report),
  });
}
