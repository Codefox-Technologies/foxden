import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { answerItemFile } from "@/lib/rooms/http";

/** GET /r/<t>/file/<item>[?download=1]: the file an item serves this invitee now (lib/rooms/http.ts's `answerItemFile`). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; item: string }> }): Promise<Response> {
  const { token, item } = await params;
  return answerItemFile(getDb(), blobStore(), { token, cookie: (await cookies()).get(VISIT_COOKIE)?.value, itemId: item }, request);
}
