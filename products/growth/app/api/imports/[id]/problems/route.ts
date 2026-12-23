import { problemsCsv } from "@/lib/audience/imports";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const csv = await problemsCsv(getDb(), id);
  if (csv === null) return new Response("Not found", { status: 404 });
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="import-problems-${id}.csv"`,
      "cache-control": "no-store",
    },
  });
}
