import { after } from "next/server";
import { getDb } from "@/lib/db/client";
import { answerClick } from "@/lib/tracking/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Reached only once `proxy.ts` has found the signature good; the click is recorded after the answer has gone. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  return answerClick(req, token, { db: getDb(), later: (task) => after(task) });
}
