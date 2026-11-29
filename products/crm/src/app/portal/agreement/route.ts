import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getCurrentPartner } from "@/lib/portal-session";
import { readPortalAgreement } from "@/modules/portal/agreement";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

export const runtime = "nodejs";

/**
 * The signed-in partner's own signed agreement, as a download.
 *
 * Under `/portal` so the partner's cookie (scoped to that path) reaches it, and
 * outside the `(signed-in)` group because a route handler runs no layout: the
 * guard is here instead. No id in the URL, so there is nothing to swap for
 * another partner's: the session's partner is the only key. No session, or no
 * file, is the same 404, so the response says nothing about who has one.
 */
export async function GET(): Promise<NextResponse> {
  const session = await getCurrentPartner();
  const file = session ? await readPortalAgreement(db, session.partnerId) : null;
  if (!file) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": attachmentDisposition(file.fileName),
      "Content-Length": String(file.bytes.length),
    },
  });
}
