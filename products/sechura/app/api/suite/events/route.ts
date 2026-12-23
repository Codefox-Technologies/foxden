import { handleSuiteDelivery } from "@/lib/suite-events/receive";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(request: Request): Promise<Response> {
  return handleSuiteDelivery(request);
}
