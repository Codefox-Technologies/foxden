import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { addRecipientsBodySchema } from "./schemas";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/forms/{id}/recipients — the `listRecipients` rows MINUS
 * `tokenHash` (never selected) and MINUS prefill values: `prefillKeys`
 * carries the keys only — prefill values are respondent-adjacent data and
 * stay off this surface.
 */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const rows = await listRecipients(id);
  return Response.json(
    {
      data: rows.map(({ prefill, ...row }) => ({
        ...row,
        lastRemindedAt: row.lastRemindedAt ? row.lastRemindedAt.toISOString() : null,
        expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
        prefillKeys: Object.keys(prefill ?? {}),
      })),
    },
    { headers: gate.headers },
  );
}

/**
 * POST /api/v1/forms/{id}/recipients — batch add. Email format is judged by
 * `addRecipients` itself: bad addresses are counted into `invalid`, never a
 * 422 for the batch (dashboard parity). Audits `recipient.add` under the
 * apiKey actor — ids and counts only, never emails.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return problem(400, "Invalid body", "The request body must be JSON", gate.headers);
  }
  const parsed = addRecipientsBodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error, gate.headers);

  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const { recipients, auth_mode, single_use, expires_at, prefill } = parsed.data;
  // A past instant mints links that are dead on arrival; MCP's add_recipients refuses it too.
  if (expires_at !== undefined && new Date(expires_at).getTime() <= Date.now()) {
    return problem(422, "Validation failed", "expires_at is in the past: pass a future date-time, or omit it for links that never expire", gate.headers, {
      code: "expires_at_past",
    });
  }
  const result = await addRecipients(id, { type: "apiKey", id: gate.key.id }, recipients, {
    authMode: auth_mode,
    singleUse: single_use ?? false,
    expiresAt: expires_at === undefined ? undefined : new Date(expires_at),
    prefill,
  });
  return Response.json(result, { headers: gate.headers });
}
