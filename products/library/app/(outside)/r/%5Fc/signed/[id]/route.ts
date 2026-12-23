import { NextResponse, type NextRequest } from "next/server";
import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { getDb } from "@/lib/db/client";
import { signedCopy } from "@/lib/door/apps";
import { DOOR_PATH } from "@/lib/door/people";
import { DOOR_COOKIE, doorVisitor } from "@/lib/door/session";

/** GET /r/_c/signed/<document>: the signed copy of a document this client was a party to, as a download. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const who = await doorVisitor(getDb(), request.cookies.get(DOOR_COOKIE)?.value);
  const copy = who && id.length <= 120 ? await signedCopy(who, id) : null;
  if (!copy) return new NextResponse(null, { status: 303, headers: { location: DOOR_PATH, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  return new Response(new Uint8Array(copy.bytes), {
    headers: { "content-type": "application/pdf", "content-disposition": contentDisposition(`${copy.title.replace(/\.pdf$/i, "")}.pdf`), "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
  });
}
