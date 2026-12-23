import { after } from "next/server";
import { getDb } from "@/lib/db/client";
import { answerOutreachClick } from "@/lib/outbound/tracking-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Reached only once `proxy.ts` has checked the signature. The click is recorded after the answer. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  return answerOutreachClick(req, token, { db: getDb(), later: (task) => after(task) });
}
