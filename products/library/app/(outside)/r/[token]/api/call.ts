import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { roomCall, type Call } from "@/lib/rooms/visits/ingest";
import { MAX_BODY_BYTES } from "@/lib/rooms/visits/track";

/**
 * A room's tracking calls (`/r/<t>/api/open|beat|ask`): the request read (its body cut off
 * past 8 KB, never buffered whole), and lib/rooms/visits/ingest.ts's answer. Nothing here reads an address.
 */
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" };

async function readCapped(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function answerCall(call: Call, request: Request, params: Promise<{ token: string }>): Promise<Response> {
  const { token } = await params;
  const answer = await roomCall(getDb(), call, {
    token,
    cookie: (await cookies()).get(VISIT_COOKIE)?.value,
    contentType: request.headers.get("content-type"),
    body: await readCapped(request),
    userAgent: request.headers.get("user-agent") ?? "",
  });
  if ("location" in answer) return new Response(null, { status: 303, headers: { location: answer.location, ...HEADERS } });
  return Response.json(answer.json, { status: answer.status, headers: HEADERS });
}
