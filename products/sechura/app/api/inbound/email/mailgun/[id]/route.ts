import { handleMailgun } from "@/lib/inbound/email/mailgun";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return handleMailgun(req, (await params).id);
}
