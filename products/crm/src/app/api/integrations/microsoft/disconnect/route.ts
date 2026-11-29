import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { invalidateCachePrefix } from "@/modules/integrations/google/signals";
import { deleteConnection } from "@/modules/integrations/microsoft/connection";

export const runtime = "nodejs";

export async function POST(): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  await db.transaction((tx) => deleteConnection(tx, user.id));
  invalidateCachePrefix(`ms-signals:${user.id}:`);
  return NextResponse.json({ ok: true });
}
