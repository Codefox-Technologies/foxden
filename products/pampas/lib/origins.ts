import { env } from "@/lib/config/env";
export function checkOrigin(req: Request, allowed: string[]): { ok: true; origin: string | null } | { ok: false; code: "origin_not_allowed" } {
  const e = env();
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin" ? { ok: true, origin: null } : { ok: false, code: "origin_not_allowed" };
  const set = new Set([e.BASE_URL, e.FORMS_ORIGIN, ...allowed.map((o) => o.replace(/\/$/, ""))]);
  return set.has(origin) ? { ok: true, origin } : { ok: false, code: "origin_not_allowed" };
}
export function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin) return {};
  return { "access-control-allow-origin": origin, "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS", "access-control-allow-headers": "content-type,authorization,x-pampas-pw,x-pampas-upload-token", "access-control-max-age": "600", vary: "origin" };
}
