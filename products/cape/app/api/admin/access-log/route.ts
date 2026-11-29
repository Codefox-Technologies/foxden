import { listAccessLog } from "@/lib/admin/access-log";
import { invalid, json, requireRole } from "@/lib/admin/http";
import { reportingZone } from "@/lib/reports/reporting-zone";

export const dynamic = "force-dynamic";

/** Newest first; `before` is the `next` cursor of the previous page. `zone`: the centre's, which the times are shown in. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const params = new URL(req.url).searchParams;
  const before = params.get("before");
  if (before !== null && !/^[1-9]\d{0,18}$/.test(before)) return invalid([{ path: "before", message: "invalid_cursor" }]);
  const limit = Number(params.get("limit") ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return invalid([{ path: "limit", message: "1..200" }]);
  return json({ ...await listAccessLog(before === null ? null : BigInt(before), limit), zone: await reportingZone() });
}
