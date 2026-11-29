import type { NextRequest } from "next/server";
import { requireUser } from "@/lib/session";
import { exportCsv } from "@/modules/exports/csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Auth-gated CSV export of the list, respecting its filters (`exportCsv`, which `export_records` calls too). */
export async function GET(req: NextRequest): Promise<Response> {
  const user = await requireUser();
  const { csv, fileName } = await exportCsv("partner_leads", req.nextUrl.searchParams, user.id);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
