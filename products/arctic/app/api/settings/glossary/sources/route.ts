import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { getGlossary } from "@/lib/glossary-store";
import { listSuggestions } from "@/lib/glossary-suggestions";
import { termSources } from "@/lib/glossary-review";

export const dynamic = "force-dynamic";

/**
 * Where one term was said: `?term=Codefox`. The meetings listed are the ones
 * the caller may open; the rest are counted as `hidden`. A member asks about
 * the glossary's terms; an admin may also ask about a pending suggestion.
 */
export async function GET(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const term = new URL(req.url).searchParams.get("term")?.trim().toLowerCase();
  if (!term) return NextResponse.json({ error: "Send ?term=" }, { status: 400 });
  const entry = (await getGlossary(ctx.orgId)).entries.find((e) => e.term.toLowerCase() === term);
  const suggestion =
    !entry && ctx.role === "admin"
      ? (await listSuggestions(ctx.orgId)).find((s) => s.term.toLowerCase() === term)
      : undefined;
  const item = entry ?? suggestion;
  if (!item) return NextResponse.json({ error: "No such term." }, { status: 404 });
  return NextResponse.json(await termSources(ctx, [item.term, ...item.soundsLike]));
}
