import { requireApiUser } from "@/lib/auth/require-api-user";
import { jsonError } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { startDraftPreview } from "@/lib/forms/service";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const body = await readJson<Record<string, unknown>>(req, 1_000);
  if (!body.ok) return jsonError(body.error, 400);

  const { id } = await ctx.params;
  // The working definition, published or not: Preview shows what is being built (MCP's preview_form mints the same).
  const preview = await startDraftPreview(id, { type: "user", id: user.id });
  if (!preview) return jsonError("not_found", 404);
  return Response.json({ url: preview.url });
}
