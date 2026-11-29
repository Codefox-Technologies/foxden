import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { getPerson } from "@/lib/search";

export const dynamic = "force-dynamic";

/** Person detail: rollup + recent meetings + top topics. 404 when nobody by that email. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ email: string }> },
) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { email: rawEmail } = await params;
  const email = decodeURIComponent(rawEmail).toLowerCase().trim();
  if (!email.includes("@") || email.length > 254) {
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }

  const person = await getPerson(ctx, email);
  if (!person) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(person);
}
