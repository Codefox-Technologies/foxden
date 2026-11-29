import { accessCodeSubject } from "@/lib/access-code";
import { CEREMONY_COOKIE, readCookie, toResponse } from "@/lib/ceremony/http";
import { accessCodeRequiredFor, ceremonySnapshot, resolveCeremony } from "@/lib/ceremony/state";
import { db } from "@/lib/db/client";
import { isOtpVerified } from "@/lib/otp";
import { getObject } from "@/lib/storage";

/**
 * The source PDF for a ceremony, guarded by the same token resolution as the
 * state route. Served only while the ceremony is live (active/waiting). Once a
 * signer has finished (already_signed/completed_doc), the raw source is no
 * longer served through the signing link — the signer receives the sealed
 * artifact by email and can re-verify it on the public verify page. This stops
 * a never-expiring signing token from being a permanent read capability for
 * the source document. Declined/voided/expired ceremonies are closed too.
 */
const SERVABLE = new Set(["active", "waiting"]);

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const ceremony = await resolveCeremony(db, token);
    const snap = await ceremonySnapshot(db, ceremony);
    // An access code (0029) stands before the document itself: the bytes are
    // not served to a browser that has not entered it, whatever the turn.
    if (
      accessCodeRequiredFor(ceremony.recipient) &&
      !(await isOtpVerified(
        db,
        accessCodeSubject(ceremony.recipient.signingToken!),
        readCookie(req, CEREMONY_COOKIE),
      ))
    ) {
      return Response.json({ error: "Enter the access code the sender gave you" }, { status: 403 });
    }
    if (!SERVABLE.has(snap.kind)) {
      return Response.json(
        { error: "This document is no longer available" },
        { status: 403 },
      );
    }
    if (!ceremony.doc.sourceFileKey) {
      return Response.json({ error: "This document has no file" }, { status: 404 });
    }
    const bytes = await getObject(ceremony.doc.sourceFileKey);
    const filename = (ceremony.doc.sourceFilename ?? "document.pdf").replace(/["\\\r\n]/g, "");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-length": String(bytes.length),
        "content-disposition": `inline; filename="${filename}"`,
        "cache-control": "private, no-store",
      },
    });
  } catch (e) {
    return toResponse(e);
  }
}
