import { resubscribeByToken } from "@/lib/campaigns/reader";
import { backTo, doesNotWork, formOf, mayAct, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { readIssued } from "@/lib/public/issued";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Only with the stamp the page issued when it was drawn (`issued`), made no sooner than a person could act: a
 * scanner that submits the page's forms undoes no unsubscribe.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!mayAct(req, token)) return tooMany();
  if (readIssued((await formOf(req)).get("issued"), token, "resubscribe") !== "ok") return backTo(`/u/${token}?again=1`);
  if ((await resubscribeByToken(getDb(), token)) === "invalid") return doesNotWork();
  return backTo(`/u/${token}`);
}
