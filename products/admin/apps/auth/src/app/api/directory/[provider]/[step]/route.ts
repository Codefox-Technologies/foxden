import { finishConnect, startConnect } from "@/lib/directory-routes";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ provider: string; step: string }> }) {
  const { provider, step } = await ctx.params;
  if (provider === "google" || provider === "entra") {
    if (step === "start") return startConnect(request, provider);
    if (step === "callback") return finishConnect(request, provider);
  }
  return new Response(null, { status: 404 });
}
