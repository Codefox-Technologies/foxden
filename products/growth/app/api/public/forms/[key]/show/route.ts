import { getDb } from "@/lib/db/client";
import { pausedAddress, showForm } from "@/lib/forms/show";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The one door that shows a sign-up form (`lib/forms/show.ts`). A form that cannot take a sign-up now is a plain
 * page, never an error. Never cached or indexed, and the visitor's address never goes on to Pampas as a
 * referrer.
 */
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" } as const;

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await params;
  const answer = await showForm(getDb(), req, key);
  const location = answer.kind === "redirect" ? answer.location : pausedAddress(answer.state, answer.framed);
  return new Response(null, { status: 303, headers: { ...HEADERS, location } });
}
