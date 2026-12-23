import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { getVaultRoute, putVaultRoute } from "@/lib/secret/handlers";

export const dynamic = "force-dynamic";

/** The vault key arrives wrapped, so only the person's passkeys or recovery code open it. */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return getVaultRoute(ctx);
}

export async function PUT(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return putVaultRoute(ctx, req);
}
