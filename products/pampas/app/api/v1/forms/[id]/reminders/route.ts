import { eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { sendRemindersNow } from "@/lib/recipients/reminders";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/forms/{id}/reminders — `sendRemindersNow` as-is: invites every
 * `created` recipient, then reminder emails to the unsubmitted, honouring
 * remindersStopped / expiry / caps / outbound limits and ignoring only the
 * cadence timing. Deliberately NO form-status gate (dashboard parity — the
 * explicit send is the escape hatch and works regardless of form status).
 * Audits `recipient.remind_now` under the apiKey actor.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "readwrite");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const result = await sendRemindersNow(id, { type: "apiKey", id: gate.key.id });
  return Response.json(result, { headers: gate.headers });
}
