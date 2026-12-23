import { getDb } from "@/lib/db/client";
import { doorOn } from "@/lib/door/people";
import { roomNotFound } from "@/lib/rooms/http";
import { lookLogo } from "@/lib/rooms/look";
import { doorLook, doorOrganisation } from "../load";

/** GET /r/_c/logo: the company's own logo, on the page anybody at the door sees. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const organisationId = doorOn() ? await doorOrganisation() : null;
  const logo = organisationId ? await lookLogo(getDb(), doorLook(organisationId)) : null;
  if (!logo) return roomNotFound();
  return new Response(new Uint8Array(logo.bytes), {
    headers: { "content-type": logo.type, "cache-control": "private, max-age=86400", etag: `"${logo.sha256}"`, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
  });
}
