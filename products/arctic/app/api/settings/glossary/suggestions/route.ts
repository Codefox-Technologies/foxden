import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { reviewAllSuggestions } from "@/lib/glossary-review";

export const dynamic = "force-dynamic";

const Body = z.object({
  action: z.enum(["accept", "dismiss"]),
  ids: z.array(z.string().min(1).max(100)).min(1).max(200),
  forms: z.boolean().optional(),
});

/** Decides many suggestions at once. Managers only, like every glossary write. */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only a manager can review glossary suggestions." }, { status: 403 });
  }
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Send action (accept or dismiss) and the ids it is for." }, { status: 400 });
  const { action, ids, forms } = body.data;
  const result = await reviewAllSuggestions(ctx.orgId, ids, action, ctx.email, forms);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  if (result.decided) {
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "glossary.suggestion_reviewed", subjectType: "glossary_suggestion" });
  }
  return NextResponse.json({ decided: result.decided, left: result.left });
}
