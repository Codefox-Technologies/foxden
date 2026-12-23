import { serviceReportResponse } from "@/lib/delivery/reports/route";

/**
 * Each service's reports are checked its provider's way before anything is read. The suite's own Resend keeps
 * `/api/hooks/email`.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ service: string }> }): Promise<Response> {
  return serviceReportResponse(req, (await params).service);
}
