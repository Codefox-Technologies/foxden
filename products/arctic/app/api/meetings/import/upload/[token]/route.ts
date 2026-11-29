import { NextResponse } from "next/server";
import { receiveImportChunk } from "@/lib/import/handlers";
import { readUploadToken, uploadTokenSecretFromEnv } from "@/lib/import/upload-token";
import { isDeactivated } from "@/lib/members";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

const DEAD = "This upload address is not valid any more. Ask for a new one with upload_recording.";

/**
 * PUT ?offset=N, the raw bytes as the body: one chunk of a recording an agent uploads from a computer, to the
 * address `upload_recording` answered. The token stands in for the session (`lib/import/upload-token.ts`), and the
 * chunk goes through the browser's own receiver, so the order, the 409 with the bytes the server holds, the size
 * checks and the queueing on the last byte are the same.
 */
export async function PUT(req: Request, { params }: Ctx) {
  const { token } = await params;
  const grant = readUploadToken(token, uploadTokenSecretFromEnv());
  if (!grant) return NextResponse.json({ error: DEAD }, { status: 401 });
  // The account off-switch, as getSessionCtx applies it to a session.
  if (await isDeactivated(grant.userId)) return NextResponse.json({ error: DEAD }, { status: 401 });
  return receiveImportChunk({ userId: grant.userId, orgId: grant.orgId, role: "member", email: "" }, req, grant.meetingId);
}
