import { finishSignIn, startSignIn } from "@/lib/provider-signin";

export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ provider: string; step: string }> }) {
  const { provider, step } = await ctx.params;
  if (provider === "google" || provider === "entra") {
    if (step === "start") return startSignIn(request, provider);
    if (step === "callback") return finishSignIn(request, provider);
  }
  return new Response(null, { status: 404 });
}
