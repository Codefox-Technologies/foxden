import { worklistChange } from "@/lib/worklist/api";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  return worklistChange(req, await ctx.params);
}
