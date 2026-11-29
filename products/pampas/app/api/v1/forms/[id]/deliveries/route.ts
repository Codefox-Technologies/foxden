import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { encodeCursor, pageParams } from "@codefox/shared/list/cursor";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { listFormDeliveryLog, type Delivery, type DeliveryAttempt } from "@/lib/destinations/service";

type Ctx = { params: Promise<{ id: string }> };

function serializeDelivery(row: Delivery) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

/** Attempts ride as stored — signature redacted and body scrubbed at write; never re-scrubbed here. */
function serializeAttempt(row: DeliveryAttempt) {
  return { ...row, at: row.at.toISOString() };
}

/**
 * GET /api/v1/forms/{id}/deliveries — the form's delivery log across all its
 * destinations, the `listDeliveryLog` row shape (`{ delivery, attempts }`),
 * keyset-paginated on (created_at, id) DESC (plan 9 ruling 6). The query is
 * `listFormDeliveryLog`, shared with MCP's `get_delivery_log`.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const { limit, cursor } = pageParams(new URL(req.url));
  // deliveries.createdAt is NOT NULL, so a null-keyset cursor is forged, not stale.
  if (cursor === "invalid" || (cursor !== null && cursor.k === null)) {
    return problem(400, "Invalid cursor", undefined, gate.headers);
  }
  const rows = await listFormDeliveryLog(id, { limit, cursor: cursor as { k: string; id: string } | null });
  const page = rows.slice(0, limit); // listFormDeliveryLog fetches limit + 1 — the extra row decides nextCursor

  const last = page[page.length - 1];
  const nextCursor = rows.length > limit ? encodeCursor({ k: last.delivery.createdAt, id: last.delivery.id }) : null;
  return Response.json(
    {
      data: page.map(({ delivery, attempts }) => ({
        delivery: serializeDelivery(delivery),
        attempts: attempts.map(serializeAttempt),
      })),
      nextCursor,
    },
    { headers: gate.headers },
  );
}
