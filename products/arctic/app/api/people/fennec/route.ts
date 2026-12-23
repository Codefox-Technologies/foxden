import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { fennecPeopleFor, worthKnowingFor } from "@/lib/fennec-people";

export const dynamic = "force-dynamic";

/** A POST so no address rides in a URL. Who may be asked about is decided by `fennecPeopleFor`. */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { emails?: unknown; about?: unknown } | null;
  if (!body || !Array.isArray(body.emails)) return NextResponse.json({ error: "emails_expected" }, { status: 400 });
  if (body.about === "know") return NextResponse.json({ know: await worthKnowingFor(ctx, body.emails) }, { headers: { "cache-control": "no-store" } });
  return NextResponse.json({ people: await fennecPeopleFor(ctx, body.emails) }, { headers: { "cache-control": "no-store" } });
}
