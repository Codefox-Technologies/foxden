import { handleInboundWebhook } from "@/lib/inbound/webhook";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return handleInboundWebhook(req, (await params).id);
}
