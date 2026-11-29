import { requireApiUser } from "@/lib/auth/require-api-user";
import { listUnresolved } from "@/lib/executor/unresolved-list";

export const dynamic = "force-dynamic";

/** ES-16 / RN-7: the unresolved-execution worklist, admin only. Open records
 * by default; `?disposition=all` includes the closed ones. */
export async function GET(req: Request) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (user.role !== "admin") return Response.json({ code: "forbidden" }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const limit = Number(params.get("limit") ?? 100);
  const records = await listUnresolved({ includeClosed: params.get("disposition") === "all", limit: Number.isFinite(limit) ? limit : 100 });
  return Response.json({ records }, { headers: { "cache-control": "no-store" } });
}
