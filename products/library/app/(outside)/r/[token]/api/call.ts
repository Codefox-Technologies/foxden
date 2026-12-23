import { cookies } from "next/headers";
import { readCapped } from "@codefox/shared/http/body.ts";
import { getDb } from "@/lib/db/client";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { roomCall, type Call } from "@/lib/rooms/visits/ingest";
import { MAX_BODY_BYTES } from "@/lib/rooms/visits/track";

/** The body is cut off past 8 KB, never buffered whole. Nothing here reads an address. */
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

export async function answerCall(call: Call, request: Request, params: Promise<{ token: string }>): Promise<Response> {
  const { token } = await params;
  const bytes = await readCapped(request, MAX_BODY_BYTES);
  const answer = await roomCall(getDb(), call, {
    token,
    cookie: (await cookies()).get(VISIT_COOKIE)?.value,
    contentType: request.headers.get("content-type"),
    body: bytes && Buffer.from(bytes.buffer).toString("utf8"),
    userAgent: request.headers.get("user-agent") ?? "",
  });
  if ("location" in answer) return new Response(null, { status: 303, headers: { location: answer.location, ...HEADERS } });
  return Response.json(answer.json, { status: answer.status, headers: HEADERS });
}
