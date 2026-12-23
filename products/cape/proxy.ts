import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";

/**
 * `microphone=(self)`, never `microphone=()`: the agent console is a softphone, and a "disable every device" policy
 * leaves one that loads perfectly and can never take a call. `frame-ancestors 'none'`: anything looser would let any
 * page host a live microphone under our origin.
 */
export function proxy(req: NextRequest) {
  // The front proxy must route by path, without logging the instruction query. An unset role serves the operator UI,
  // never both webhook classes; `all` is explicit.
  let path: string;
  try { path = decodeURIComponent(req.nextUrl.pathname).replace(/\/+/g, "/").replace(/\/$/, ""); }
  catch { return new NextResponse("invalid_path", { status: 400 }); }
  // `/api/voice/twilio/*` are the Twilio driver's routes; the bare `/api/voice/*` paths are their legacy aliases. Both
  // classify the same.
  const route = path.replace(/^\/api\/voice\/(twilio|telnyx)\//, "/api/voice/");
  const pool = ["/api/voice/conference-status", "/api/voice/recording-status", "/api/voice/call-status"].includes(route) ? "callbacks"
    : ["/api/voice/incoming", "/api/voice/dial-action", "/api/voice/agent-join", "/api/voice/preflight", "/api/voice/voicemail-done", "/api/voice/menu"].includes(route) ? "instructions" : null;
  const role = process.env.CAPE_WEBHOOK_POOL;
  if (pool && role !== pool && role !== "all")
    return new NextResponse("webhook_pool_mismatch", { status: 503, headers: { "cache-control": "no-store" } });
  // The page guard reads it: a person signing in comes back to the exact address, its tab and filter with it.
  const headers = new Headers(req.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
  const res = NextResponse.next({ request: { headers } });
  // `microphone` and `no-referrer` are this product's real differences; the rest is the suite's baseline.
  const security = securityHeaderMap({ framing: "deny", permissions: { microphone: true }, referrer: "no-referrer" });
  for (const [name, value] of Object.entries(security)) res.headers.set(name, value);
  return res;
}

// A request the proxy matches has its body copied into memory first, and cut at 10 MB, so the one upload route (up to
// 50 MB, straight to disk) is left out.
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/admin/lists/upload).*)"] };
