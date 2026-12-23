import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { consoleUser } from "@/lib/agent/api";
import { json, readBody, theTenant } from "@/lib/admin/http";
import { findByNumbers } from "@/lib/contacts/contacts";
import { lookupInput } from "@/lib/contacts/input";

export const dynamic = "force-dynamic";

/** A POST, so the numbers stay out of the address. */
export async function POST(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  if (!rateLimit("contact-lookup", user.id, { max: 120, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, lookupInput);
  if (body instanceof Response) return body;
  return json({ matches: await findByNumbers(tenantId, body.numbers, body.clientId) });
}
