import { libraryCallReadSchema, verifyLibraryToCape } from "@codefox/shared/contracts/library-cape.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { logAccess, requestMeta } from "@/lib/admin/access-log";
import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { callForLibrary } from "@/lib/library/call";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A read names one call: a body far past this is not one. */
const MAX_BODY_CHARS = 4 * 1024;

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * POST /api/suite/library/calls (H14; `@codefox/shared/contracts/library-cape.ts`): Vulpes Library reading the notes of one
 * customer call Cape told the suite had ended, to file them in the client's space. Signed with `LIBRARY_CAPE_SECRET`
 * over the timestamp and the exact body, inside five minutes; unset, the door answers 503 and reads nothing. It answers
 * what a page is made of (lib/library/call.ts), never the transcript, the recording or the number, and "not found"
 * alike for no such call, an internal one, and another organisation's. Every signed read, answered or not found, is in
 * the access log as Library's (`library.call`), before anything is said; a request the pair's secret did not sign is
 * refused and logs nothing (anyone can send one, so a row each would let them fill the log), and the rate limit holds it.
 */
export async function POST(req: Request): Promise<Response> {
  const secret = env().LIBRARY_CAPE_SECRET;
  if (!secret) return answer({ error: "not_configured" }, 503);
  if (!rateLimit("library-calls", clientIp(req) ?? "unknown", { max: 120, windowMs: 60_000 })) return answer({ error: "rate_limited" }, 429);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return answer({ error: "invalid_body" }, 400);
  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return answer({ error: "invalid_body" }, 400);
  const meta = requestMeta(req);
  const audit = (outcome: string, callId: string) => logAccess(db, { userId: null, app: "library", action: "library.call",
    subject: `call:${callId.slice(0, 120)}`, meta, detail: { outcome } });
  const verified = verifyLibraryToCape({ rawBody: raw, headers: req.headers, secret });
  if (!verified.ok) return answer({ error: verified.code }, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer({ error: "invalid_body" }, 400);
  }
  const read = libraryCallReadSchema.safeParse(body);
  if (!read.success) return answer({ error: "invalid_body" }, 400);
  const call = await callForLibrary(db, read.data.orgId, read.data.callId);
  await audit(call ? "served" : "not_found", read.data.callId);
  return answer(call ? { found: true, call } : { found: false });
}
