import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { encodeCursor, pageParams } from "@codefox/shared/list/cursor";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { listResponsesPage, type ResponseListRow } from "@/lib/responses/admin";
import type { ResponseFilter } from "@/lib/responses/filter";
import { searchResponses } from "@/lib/responses/search";
import { responseFilterQuerySchema } from "./schemas";

type Ctx = { params: Promise<{ id: string }> };

/** ResponseListRow with its dates as ISO strings (the wire shape). */
function serializeListRow(row: ResponseListRow) {
  return {
    ...row,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

/** Query → ResponseFilter, the dashboard's lenient coercion (never a 422). */
function responseFilterFrom(url: URL): ResponseFilter {
  const query = responseFilterQuerySchema.parse(Object.fromEntries(url.searchParams));
  return { filter: query.filter, verified: query.verified, recipientId: query.recipient_id };
}

/**
 * GET /api/v1/forms/{id}/responses — keyset-paginated list, (submitted_at, id)
 * DESC (plan 9 ruling 6). Does NOT filter testMode — parity with the dashboard
 * list (plan 8 ruling 5's split; the summary is the side that filters).
 * `q` present → ruling 7's bounded search instead, under the same `filter`,
 * `verified` and `recipient_id`: capped at 50, no cursor (`nextCursor` is
 * always null on that path).
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const url = new URL(req.url);
  const q = url.searchParams.get("q");
  if (q !== null && q.trim() !== "") {
    const hits = await searchResponses(id, q, responseFilterFrom(url));
    return Response.json({ data: hits.map(serializeListRow), nextCursor: null }, { headers: gate.headers });
  }

  const { limit, cursor } = pageParams(url);
  // The list serves the submitted set, whose submitted_at is always present —
  // a null-keyset cursor is forged, not stale (ruling 6).
  if (cursor === "invalid" || (cursor !== null && cursor.k === null)) {
    return problem(400, "Invalid cursor", undefined, gate.headers);
  }
  const rows = await listResponsesPage(id, responseFilterFrom(url), {
    limit,
    cursor: cursor as { k: string; id: string } | null,
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit ? encodeCursor({ k: last.submittedAt, id: last.id }) : null;
  return Response.json({ data: page.map(serializeListRow), nextCursor }, { headers: gate.headers });
}
