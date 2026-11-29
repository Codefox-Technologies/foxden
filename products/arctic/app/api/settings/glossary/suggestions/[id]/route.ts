import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { recordActivity } from "@/lib/activity";
import { reviewSuggestion, type ReviewAction } from "@/lib/glossary-review";
import type { AcceptEdits } from "@/lib/glossary-learn";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const ACTIONS: readonly ReviewAction[] = ["accept", "dismiss", "restore"];

/**
 * Decide one glossary suggestion: `{ action: "accept" | "dismiss" | "restore" }`.
 * An accept may carry the admin's edits (`term`, `soundsLike`, `note`), and is
 * validated like a save from the page. Admins only, like every glossary write.
 */
export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Only a manager can review glossary suggestions." }, { status: 403 });
  }
  const { id } = await params;
  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* the action check below answers */
  }
  const action = body.action as ReviewAction;
  if (!ACTIONS.includes(action)) {
    return NextResponse.json({ error: "Send action: accept, dismiss or restore." }, { status: 400 });
  }
  const edits: AcceptEdits = {};
  if (typeof body.term === "string") edits.term = body.term;
  if (Array.isArray(body.soundsLike)) edits.soundsLike = body.soundsLike.filter((v): v is string => typeof v === "string");
  if (typeof body.note === "string" || body.note === null) edits.note = body.note as string | null;
  const result = await reviewSuggestion(ctx.orgId, id, action, ctx.email, edits);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "glossary.suggestion_reviewed", subjectType: "glossary_suggestion", subjectId: id });
  return NextResponse.json({ suggestion: result.suggestion });
}
