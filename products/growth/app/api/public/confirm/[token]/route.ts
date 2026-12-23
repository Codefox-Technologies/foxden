import { clientIp } from "@/lib/auth/request-guard";
import { backTo, formOf, tooMany } from "@/lib/campaigns/reader-http";
import { getDb } from "@/lib/db/client";
import { submitAllowed } from "@/lib/forms/guards";
import { confirmSignup } from "@/lib/forms/signup";
import { readIssued } from "@/lib/public/issued";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A link scanner's GET changes nothing, and this POST confirms (twice is once) only with the stamp the page
 * issued when it was drawn (`issued`), made no sooner than a person could act: anything else goes back to the
 * page and nothing changes.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  if (!submitAllowed(clientIp(req) ?? "unknown")) return tooMany();
  if (readIssued((await formOf(req)).get("issued"), token, "confirm") !== "ok") return backTo(`/confirm/${encodeURIComponent(token)}?again=1`);
  await confirmSignup(getDb(), token);
  return backTo(`/confirm/${encodeURIComponent(token)}`);
}
