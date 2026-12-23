import { agentAction } from "@/lib/agent/actions";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  return agentAction(req, (await ctx.params).action);
}
