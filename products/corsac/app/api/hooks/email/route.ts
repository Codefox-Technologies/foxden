import { providerReportResponse } from "@codefox/shared/email/provider-reports.ts";
import { env } from "@/lib/config/env";
import { applyMailReport } from "@/lib/email/reports";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return providerReportResponse(req, { secret: env().RESEND_WEBHOOK_SECRET, onReport: applyMailReport });
}
