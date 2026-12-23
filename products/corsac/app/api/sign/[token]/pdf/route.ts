import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { accessCodeSubject } from "@/lib/access-code";
import { CEREMONY_COOKIE, readCookie, toResponse } from "@/lib/ceremony/http";
import { accessCodeRequiredFor, ceremonySnapshot, resolveCeremony } from "@/lib/ceremony/state";
import { db } from "@/lib/db/client";
import { isOtpVerified } from "@/lib/otp";
import { getObject } from "@/lib/storage";

/**
 * Served only while the ceremony is live. A signing token never expires, so once a signer has finished it must
 * not stay a permanent read capability for the source document. Declined, voided and expired ceremonies are
 * closed too.
 */
const SERVABLE = new Set(["active", "waiting"]);

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const ceremony = await resolveCeremony(db, token);
    const snap = await ceremonySnapshot(db, ceremony);
    // An access code stands before the document itself: no bytes to a browser that has not entered it, whatever
    // the turn.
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
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-length": String(bytes.length),
        "content-disposition": contentDisposition(ceremony.doc.sourceFilename ?? "document.pdf", "inline"),
        "cache-control": "private, no-store",
      },
    });
  } catch (e) {
    return toResponse(e);
  }
}
