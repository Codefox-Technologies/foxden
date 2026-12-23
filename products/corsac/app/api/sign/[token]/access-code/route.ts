import { proveWithCode } from "@/lib/ceremony/routes";

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return proveWithCode(req, (await ctx.params).token, "access-code");
}
