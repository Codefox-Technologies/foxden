import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { newId } from "@/common/ids";
import { authenticateApiKey } from "@/modules/mcp-keys/service";
import { creatorRefusalDetail } from "@codefox/shared/keys/creator-gate.ts";
import { enqueueMcpCall, readDirectiveState } from "@/modules/mcp-directives/service";
import {
  shouldRefuseMcpCall,
  type McpCallEvent,
} from "@codefox/shared/contracts/mcp-events-client";
import { captureFromLinkedin } from "@/modules/integrations/lusha/capture";
import { captureCompanyFromLinkedin } from "@/modules/integrations/lusha/company-capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Capture endpoint for the Fennec browser extension's side panel. The panel can't
 * reuse the CRM session cookie (it's a chrome-extension:// origin), so it
 * authenticates with the rep's own API key (Settings → API keys) as a bearer
 * token, the `fmk_` key store with per-user attribution. CORS is
 * open because the only credential is that bearer key (no cookies), and the key is
 * the trust boundary. It is also the only way in: the extension's manifest grants
 * no host permission for any CRM (it used to name crm.codefox.ai), so every answer
 * below carries these headers or the panel cannot read it. The scraped fields are
 * untrusted and capped downstream in captureFromLinkedin.
 *
 * Because the credential is an MCP key, this endpoint owes the MCP control plane
 * everything a tool dispatch owes it: the directive check before the call (admin
 * can disable a key, an identity or a tool) and the per-day ceiling that caps
 * Lusha spend, then one outbox row after. Skipping that was a way to spend
 * credits the MCP path would have refused. It reuses the shared pieces —
 * `readDirectiveState` / `shouldRefuseMcpCall` / `enqueueMcpCall` — rather than
 * the dispatch wrapper in src/mcp/server.ts, which is a `registerTool`
 * monkey-patch and has no shape a REST route could call.
 *
 * One consequence worth knowing: the ceiling is per identity, not per key, so a
 * rep's panel captures and their MCP `capture_from_linkedin` calls now draw on
 * the same daily budget. That is the point — it is a Lusha spend cap, and two
 * doors onto the same spend should not each get their own allowance — but it is
 * a change for anyone who used both.
 */

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Max-Age": "86400",
};

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

function bearer(req: NextRequest): string | null {
  const m = (req.headers.get("authorization") || "").match(/^bearer\s+(.+)$/i);
  return m?.[1]?.trim() ?? null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/**
 * One MCP outbox row, the same shape the dispatch wrapper writes. Never throws:
 * a dropped audit row must not fail a capture the rep is watching.
 */
function auditCall(
  caller: { userId: string; keyId: string },
  tool: string,
  status: McpCallEvent["status"],
  errorCode: string | null,
  startedAt: Date,
  bytesIn: number,
  bytesOut: number,
): Promise<void> {
  const event: McpCallEvent = {
    v: 1,
    app: "fennec",
    requestId: newId("mcr"),
    keyRef: caller.keyId,
    identityRef: caller.userId,
    tool,
    status,
    errorCode,
    bytesIn,
    bytesOut,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
  };
  return enqueueMcpCall(db, event)
    .then(() => undefined)
    .catch((err: unknown) => {
      console.error("[extension-capture] outbox enqueue failed:", err);
    });
}

export async function POST(req: NextRequest) {
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CORS });

  // Deliberately NOT gated on `features.lusha()`. Capture creates a named lead
  // from the scraped fields; the Lusha reveal is an extra that
  // `captureFromLinkedin` already skips when the panel brought its own key and
  // that `enrichPerson` answers `not_configured` for when there is none. The
  // three MCP twins (`capture_from_linkedin` and friends) are absent from
  // INTEGRATION_TOOLS for exactly this reason and say so; this route refusing
  // 503 was the same product decision made the other way, so an instance with
  // the extension and no server key had a panel that could not file anybody.

  const token = bearer(req);
  let caller: Awaited<ReturnType<typeof authenticateApiKey>> = null;
  try {
    caller = token ? await authenticateApiKey(db, token) : null;
  } catch (err) {
    // A database error is still an answer the panel must be able to read (see
    // the capture's own catch below), not "check your address".
    console.error("[extension-capture] key lookup failed:", err);
    return json({ ok: false, error: "capture_failed" }, 500);
  }
  if (!caller) return json({ ok: false, error: "unauthorized" }, 401);
  // A live key whose owner lost access: still `unauthorized` to the panel, with
  // the suite's code and words for why (the creator gate).
  if ("refused" in caller) {
    const { refused } = caller;
    return json({ ok: false, error: "unauthorized", code: refused, detail: creatorRefusalDetail(refused, "Fennec") }, 401);
  }

  let payload: Record<string, unknown>;
  try {
    // A body of literal `null` is valid JSON, so req.json() resolves rather than
    // throwing — reject non-objects here or the field reads below would 500.
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ ok: false, error: "bad_json" }, 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }

  const url = str(payload.url);
  if (!url) return json({ ok: false, error: "missing_url" }, 400);

  // Provider ids the panel already consulted with its own keys ("lusha" here
  // makes the server skip its own Lusha enrich — no double credit spend).
  const providers = Array.isArray(payload.providers)
    ? payload.providers.filter((x): x is string => typeof x === "string").slice(0, 8)
    : undefined;

  const tool = payload.type === "company" ? "capture_company_from_linkedin" : "capture_from_linkedin";
  const startedAt = new Date();
  const bytesIn = JSON.stringify(payload).length;

  let refusal: { refuse: true; code: string } | { refuse: false };
  try {
    refusal = shouldRefuseMcpCall(
      await readDirectiveState(db, { keyRef: caller.keyId, identityRef: caller.userId, tool }),
    );
  } catch (err) {
    // Fail CLOSED. Both capture tools carry a DEFAULT_TOOL_LIMITS ceiling, so a
    // directive read we cannot complete means we cannot prove this call is under
    // budget — the same trade the MCP wrapper makes for the money tools.
    console.error("[extension-capture] directive read failed:", err);
    refusal = { refuse: true, code: "directive_unavailable" };
  }
  if (refusal.refuse) {
    await auditCall(caller, tool, "refused", refusal.code, startedAt, bytesIn, 0);
    return json({ ok: false, error: "refused", code: refusal.code }, 403);
  }

  try {
    const res =
      payload.type === "company"
        ? await captureCompanyFromLinkedin({
            url,
            name: str(payload.name),
            industry: str(payload.industry),
            location: str(payload.location),
            size: str(payload.size),
            website: str(payload.website),
            tagline: str(payload.tagline),
            about: str(payload.about),
            providers,
            actorUserId: caller.userId,
          })
        : await captureFromLinkedin({
            url,
            name: str(payload.name),
            photoUrl: str(payload.photoUrl),
            photoSource: payload.photoSource === "apollo" ? "apollo" : "linkedin",
            firstName: str(payload.firstName),
            lastName: str(payload.lastName),
            jobTitle: str(payload.jobTitle),
            company: str(payload.company),
            location: str(payload.location),
            headline: str(payload.headline),
            about: str(payload.about),
            email: str(payload.email),
            phone: str(payload.phone),
            website: str(payload.website),
            directPhone: str(payload.directPhone),
            hqPhone: str(payload.hqPhone),
            doNotCall: payload.doNotCall === true || undefined,
            providers,
            actorUserId: caller.userId,
          });
    await auditCall(caller, tool, "succeeded", null, startedAt, bytesIn, JSON.stringify(res).length);
    return json(res);
  } catch (err) {
    // The rail carries shape, not payloads — `handler_error` is what the MCP
    // wrapper's safeErrorCode falls back to, and the message stays local.
    await auditCall(caller, tool, "failed", "handler_error", startedAt, bytesIn, 0);
    // Answered, not rethrown: Next's own 500 carries no CORS headers, and the
    // extension holds no host permission for any CRM, so the panel could not
    // read it and would tell the rep to check the address of a server that
    // answered. The log keeps the stack the rethrow used to print.
    console.error("[extension-capture] capture failed:", err);
    return json({ ok: false, error: "capture_failed" }, 500);
  }
}
