import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { revokeCliToken } from "@/modules/device/service";
import { bearer } from "../whoami/route";

/**
 * `POST /api/cli/logout` — revoke the presented token, server-side.
 *
 * `foxden logout` deletes the local credentials file either way; this is what
 * makes the token itself dead rather than merely forgotten, which is the
 * difference that matters on a laptop that was lost rather than retired.
 *
 * Always 204, whether or not anything was revoked: an unknown token and an
 * already-revoked one must not be distinguishable here.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = bearer(request);
  if (token) await revokeCliToken(db, token).catch(() => {});
  return new NextResponse(null, { status: 204 });
}
