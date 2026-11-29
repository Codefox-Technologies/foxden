import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v3";
import { db } from "@/db/client";
import type { CopilotProposal } from "@/db/schema";
import { getAllowedUser } from "@/lib/session";
import { CopilotError, copilotOn } from "@/modules/copilot/service";
import { decideCopilotProposal } from "@/modules/copilot/turn";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ decision: z.enum(["confirm", "cancel"]) });

/** How a proposal ended, as the panel draws it. */
const ended = (proposal: CopilotProposal) => ({
  status: proposal.status,
  text: proposal.result?.text ?? (proposal.status === "cancelled" ? "Cancelled. Nothing was changed." : ""),
  links: proposal.result?.links ?? [],
});

/**
 * POST `{ decision }`: the person confirms or cancels a change the copilot
 * proposed. Only its own person, only while it is pending, only once. A
 * confirm runs the tool as the person, through the same MCP server and the
 * same allowlist as the turn, checked again now: a change the person may no
 * longer make (a role, a module or an integration changed) is refused.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ messageId: string }> }) {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await copilotOn(db))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send decision: confirm or cancel." }, { status: 400 });
  const { messageId } = await params;

  try {
    const proposal = await decideCopilotProposal({ userId: user.id, role: user.role, messageId, decision: parsed.data.decision });
    return NextResponse.json(ended(proposal));
  } catch (err) {
    if (err instanceof CopilotError) {
      // A change already decided says how it ended too: a first press whose
      // answer was lost on the way back reads as done, not as a failure.
      return NextResponse.json({ error: err.message, ...(err.proposal ? ended(err.proposal) : {}) }, { status: err.status });
    }
    throw err;
  }
}
