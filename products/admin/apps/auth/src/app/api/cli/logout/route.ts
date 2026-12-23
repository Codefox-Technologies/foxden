import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { revokeCliToken } from "@/modules/device/service";
import { bearer } from "../whoami/route";

/**
 * Revokes the token itself, which matters for a lost laptop. Always 204: an unknown token and an already
 * revoked one must not be distinguishable here.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = bearer(request);
  if (token) await revokeCliToken(db, token).catch(() => {});
  return new NextResponse(null, { status: 204 });
}
