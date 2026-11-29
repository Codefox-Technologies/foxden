import { hasProbeCookie, PROBE_COOKIE, setCookie } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";
const PROBE_MS = 5 * 60 * 1000;

// Step one of the carrier choice: try to store a partitioned cookie. Only the chat frame calls this, on first open.
export async function POST(): Promise<Response> {
  return routeResponse(async () =>
    dataResponse({ ok: true }, { headers: { "set-cookie": setCookie(PROBE_COOKIE, "1", new Date(Date.now() + PROBE_MS), { partitioned: true }) } }));
}

// Step two: did it come back?
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => dataResponse({ cookies: hasProbeCookie(request) }));
}
