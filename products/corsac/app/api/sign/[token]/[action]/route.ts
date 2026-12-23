import { signingAction } from "@/lib/ceremony/routes";

export async function POST(req: Request, ctx: { params: Promise<{ token: string; action: string }> }) {
  const { token, action } = await ctx.params;
  return signingAction(req, token, action);
}
