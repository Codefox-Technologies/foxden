import { requireApiUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { PERSON_COPY } from "@/lib/compliance/people/copy";
import { personFileStream, startPersonExport } from "@/lib/compliance/people/export";
import { readSubjectRef } from "@/lib/compliance/people/subject";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Streamed and never stored, for a person who can manage Growth. The activity entry names the contacts by id and
 * the subject by its key.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ ref: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const input = readSubjectRef((await params).ref);
  if (!input) return Response.json({ error: PERSON_COPY.expired }, { status: 410 });
  const db = getDb();
  const record = await startPersonExport(db, user, input, { via: "screen" });
  if ("error" in record) return Response.json({ error: record.error }, { status: 403 });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(personFileStream(db, record, user.name ?? `A person who can manage ${HEAD.name}`), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="person-${day}.json"`, "Cache-Control": "no-store" },
  });
}
