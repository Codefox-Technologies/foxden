import { answerW } from "@/lib/public/w";

/** No session is read; every answer sets its own headers. */
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ rest: string[] }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  return answerW(req, (await ctx.params).rest);
}

export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  return answerW(req, (await ctx.params).rest);
}

export async function OPTIONS(req: Request, ctx: Ctx): Promise<Response> {
  return answerW(req, (await ctx.params).rest);
}
