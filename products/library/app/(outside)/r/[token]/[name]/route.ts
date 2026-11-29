import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { answerDownload } from "@/lib/rooms/http";

/** A download address (`/r/<t>/<name>`, such as `deck.pdf`; lib/rooms/http.ts's `answerDownload`). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string; name: string }> };

async function answer(request: Request, { params }: Ctx, count: boolean): Promise<Response> {
  const { token, name } = await params;
  return answerDownload(getDb(), blobStore(), { token, cookie: (await cookies()).get(VISIT_COOKIE)?.value, name }, request, count);
}

export const GET = (request: Request, ctx: Ctx) => answer(request, ctx, true);
/** A HEAD (a link checker, a probe) is answered the same way and counted as nothing. */
export const HEAD = (request: Request, ctx: Ctx) => answer(request, ctx, false);
