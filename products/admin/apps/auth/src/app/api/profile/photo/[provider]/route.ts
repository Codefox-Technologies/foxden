import { startPhotoImport } from "@/lib/photo-import";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (provider !== "google" && provider !== "microsoft") return new Response(null, { status: 404 });
  return startPhotoImport(provider);
}
