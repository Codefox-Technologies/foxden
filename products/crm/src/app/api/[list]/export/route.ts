import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/session";
import { exportCsv, isExportObject } from "@/modules/exports/csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Auth-gated, respecting the list's filters (`exportCsv`, which `export_records` calls too). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ list: string }> }): Promise<Response> {
  // The address spells partner leads with a hyphen, as its page does.
  const object = (await ctx.params).list.replaceAll("-", "_");
  if (!isExportObject(object)) return Response.json({ error: "not found" }, { status: 404 });
  const user = await requireUser();
  const { csv, fileName } = await exportCsv(object, req.nextUrl.searchParams, user.id);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
