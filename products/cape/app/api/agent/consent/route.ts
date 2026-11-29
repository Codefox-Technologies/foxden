import { consoleUser, readJson } from "@/lib/agent/api";
import { consentOnCall, consentPost, recordConsentOnCall } from "@/lib/outbound/consent";

export const dynamic = "force-dynamic";

const headers = { "cache-control": "no-store" };

/**
 * Plan 03 P3: "Consent given on this call" — what the other party said about sales calls, recorded by an agent who was
 * on the call, against the call's recording and the offset into it (`lib/outbound/consent.ts`).
 *   POST { interactionId, outcome: "given" | "refused" } → 201 { record } | 404 not your call
 *        | 409 { code: "no_number" | "not_answered" | "no_recording" | "not_recorded" | "call_over" | "said_no" } (stage review C1)
 *   GET  ?interactionId=…                                 → { record, saidNo } — what this call holds, for the keys after a reload (M8);
 *                                                           empty for a call that isn't (yet) hers
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const body = await readJson(req, consentPost);
  if (body instanceof Response) return body;
  const result = await recordConsentOnCall({ userId: user.id, req }, body);
  if (result.status === "ok") return Response.json({ record: result.record }, { status: 201, headers });
  if (result.status === "not_found") return Response.json({ code: "not_found" }, { status: 404, headers });
  return Response.json({ code: result.status }, { status: 409, headers });
}

export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const id = new URL(req.url).searchParams.get("interactionId") ?? "";
  if (!/^int_[A-Za-z0-9]{16}$/.test(id)) return Response.json({ code: "invalid_request" }, { status: 400, headers });
  // A call she isn't (yet) confirmed on reads as holding nothing — the keys mount the moment she accepts, before her join
  // is applied, and an empty answer tells nobody anything a 404 would not.
  return Response.json(await consentOnCall(user.id, id) ?? { record: null, saidNo: false }, { headers });
}
