import { getDatabase } from "@/lib/db/client";
import { acceptMail } from "@/lib/mailbox/inbound";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Mailgun is the caller, so its signature is what lets a request in. The path ends in `/mime` because that is how a
 * Mailgun route asks for the whole mail.
 */
export async function POST(request: Request): Promise<Response> {
  return acceptMail(getDatabase(), request);
}
