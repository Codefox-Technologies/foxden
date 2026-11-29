import { NextResponse, type NextRequest } from "next/server";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";

/**
 * Security headers for the operator surface.
 *
 * Two of them are load-bearing for a call centre specifically, and both are the
 * kind of line that is silently wrong until somebody cannot hear a customer:
 *
 *  - **`microphone=(self)`**, not `microphone=()`. The agent console *is* a
 *    softphone. Copying another product's "disable every device" policy would
 *    leave a console that loads perfectly and can never take a call.
 *  - **`frame-ancestors 'none'`** for now. `00` §6 puts the softphone inside
 *    Fennec at M2, which means a configured per-client allow list — the same
 *    shape Pampas uses for embedded forms — and a microphone-in-iframe spike
 *    (`00` §6, M5). Until that exists, nothing may frame this app: an
 *    allow-anything default would let any page host a live microphone under
 *    our origin.
 */
export function proxy(req: NextRequest) {
  // OB-7: these processes have separate event loops and database pools. The
  // front proxy must route by path, without logging the instruction query.
  // An unset role serves the operator UI, never both webhook classes by default.
  // `all` is the explicit M0 single-process mode: both classes on one process,
  // chosen by configuration rather than reached by omission.
  let path: string;
  try { path = decodeURIComponent(req.nextUrl.pathname).replace(/\/+/g, "/").replace(/\/$/, ""); }
  catch { return new NextResponse("invalid_path", { status: 400 }); }
  // Driver slice 0: `/api/voice/twilio/*` are the Twilio driver's routes; the
  // bare `/api/voice/*` paths are their legacy aliases. Both classify the same.
  // Slice 1: `/api/voice/telnyx/*` pool with their Twilio equivalents.
  const route = path.replace(/^\/api\/voice\/(twilio|telnyx)\//, "/api/voice/");
  const pool = ["/api/voice/conference-status", "/api/voice/recording-status", "/api/voice/call-status"].includes(route) ? "callbacks"
    : ["/api/voice/incoming", "/api/voice/dial-action", "/api/voice/agent-join", "/api/voice/preflight", "/api/voice/voicemail-done", "/api/voice/menu"].includes(route) ? "instructions" : null;
  const role = process.env.CAPE_WEBHOOK_POOL;
  if (pool && role !== pool && role !== "all")
    return new NextResponse("webhook_pool_mismatch", { status: 503, headers: { "cache-control": "no-store" } });
  const res = NextResponse.next();
  // `microphone` and `no-referrer` are this product's real differences; the rest is the suite's baseline.
  const security = securityHeaderMap({ framing: "deny", permissions: { microphone: true }, referrer: "no-referrer" });
  for (const [name, value] of Object.entries(security)) res.headers.set(name, value);
  return res;
}

// Plan 03 P6: a list upload (up to 50 MB) streams straight to disk. A request the proxy matches has its body copied
// into memory first — and cut at 10 MB — so the one upload route is left out (its answer is JSON; no page headers needed).
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/admin/lists/upload).*)"] };
