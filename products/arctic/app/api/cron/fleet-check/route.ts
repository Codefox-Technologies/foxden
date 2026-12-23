import { NextResponse } from "next/server";
import { fleetProblems, takeDue } from "@/lib/fleet-alerts";
import { fleetRollup } from "@/lib/fleet-rollup";
import { sameSecret } from "@/lib/secret-compare";

export const dynamic = "force-dynamic";

/** In memory on purpose: after a restart a problem still showing is reported once more, which is all it costs. */
const sent = new Map<string, number>();

/**
 * Read by deploy/monitor.sh. Gated by `X-Cron-Secret`, 503 when no secret is set. `?format=text` reports each
 * problem and then keeps it quiet for a day; the JSON view reports nothing, so looking never swallows the next
 * alert.
 */
async function handle(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  if (!sameSecret(req.headers.get("x-cron-secret") ?? "", secret)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const now = new Date();
  const rollup = await fleetRollup(now);
  const problems = fleetProblems(rollup);
  if (new URL(req.url).searchParams.get("format") === "text") {
    const due = takeDue(problems, now.getTime(), sent);
    return new Response(due.map((p) => `${p.text}\n`).join(""), {
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return NextResponse.json({ rollup, problems });
}

export const GET = handle;
export const POST = handle;
