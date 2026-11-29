import { NextResponse } from "next/server";
import { fleetProblems, takeDue } from "@/lib/fleet-alerts";
import { fleetRollup } from "@/lib/fleet-rollup";
import { sameSecret } from "@/lib/secret-compare";

export const dynamic = "force-dynamic";

/**
 * When each problem was last reported, per key. In memory: a restart forgets
 * it, so a problem still showing after a deploy is reported once more, which
 * is the whole cost of not keeping a table for it.
 */
const sent = new Map<string, number>();

/**
 * The fleet check, read by deploy/monitor.sh when MONITOR_FLEET_URL is set.
 * Gated exactly like calendar-sync: `X-Cron-Secret` against CRON_SECRET, and
 * 503 rather than open when no secret is configured.
 *
 * `?format=text` is the monitor's view: the problems due now, one per line,
 * each then quiet for a day (lib/fleet-alerts.ts takeDue). Without it, JSON
 * with the rollup and every current problem, for a person checking by hand;
 * that view reports nothing, so looking never swallows the next alert.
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
