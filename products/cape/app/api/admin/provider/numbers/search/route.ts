import { json, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { activeSetupApi, searchNumbers, setupUnsupported } from "@/lib/provider";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/** Stage 6 B3: numbers to buy with their costs — or, for a country with ordering requirements (ZA), the requirements and Mission Control. Read-only. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const url = new URL(req.url);
  const country = (url.searchParams.get("country") ?? "").toUpperCase(), areaCode = url.searchParams.get("areaCode")?.trim() || undefined;
  const issues = [...(/^[A-Z]{2}$/.test(country) ? [] : [{ path: "country", message: "country_code" }]),
    ...(areaCode === undefined || /^\d{1,6}$/.test(areaCode) ? [] : [{ path: "areaCode", message: "digits" }])];
  if (issues.length) return json({ code: "invalid_request", issues }, 400);
  if (!rateLimit("provider-search", user.id, { max: 20, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const active = await activeSetupApi(e);
  if ("refused" in active) return active.refused;
  return json(await searchNumbers(active.api, { country, areaCode, limit: 10 }));
}
