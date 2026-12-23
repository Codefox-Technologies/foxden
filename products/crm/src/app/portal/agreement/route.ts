import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getCurrentPartner } from "@/lib/portal-session";
import { readPortalAgreement } from "@/modules/portal/agreement";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

export const runtime = "nodejs";

/**
 * Under `/portal` so the partner's cookie (scoped to that path) reaches it. A route handler runs no
 * layout, so the guard is here. No id in the URL: the session's partner is the only key. No session and no
 * file are the same 404.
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
