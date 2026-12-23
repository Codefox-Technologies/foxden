import { z } from "zod";
import { TODAY_DONE_PRODUCTS } from "@codefox/shared/contracts/today.ts";
import { isTimeZone } from "@codefox/shared/time/zone.ts";
import { currentDecider } from "@/app/waiting/decider";
import { db } from "@/db/client";
import { appUrl } from "@/lib/app-url";
import { answer, preflight, whoAsks } from "@/modules/suite-inbox/http";
import { waitingFor } from "@/modules/suite-waiting/service";
import { markToday, todayFor } from "@/modules/today/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Also read from the page of a product that draws the day, on the bell's terms (`suite-inbox/http.ts`). */
export const OPTIONS = preflight;

export async function GET(request: Request): Promise<Response> {
  const who = await whoAsks(request);
  if (who instanceof Response) return who;
  const by = await currentDecider();
  if (!by) return answer(request, { error: "unauthorized" }, 401);
  const query = new URL(request.url).searchParams;
  const zone = query.get("zone");
  if (!isTimeZone(zone)) return answer(request, { error: "bad_zone" }, 400);
  const [today, { waiting }] = await Promise.all([todayFor(db, by.identityId, zone, query.get("without")), waitingFor(db, by)]);
  return answer(request, { ...today, waiting: { count: waiting.length, href: appUrl("/waiting") } });
}

const change = z.strictObject({
  /** `<app>:<the product's id>`. More than one only to take back what one tick did in two places. */
  ids: z.array(z.string().max(300).refine((id) => TODAY_DONE_PRODUCTS.some((app) => id.startsWith(`${app}:`) && id.length > app.length + 1))).min(1).max(10),
  done: z.boolean(),
});

/** From a suite origin only. */
export async function POST(request: Request): Promise<Response> {
  const who = await whoAsks(request);
  if (who instanceof Response) return who;
  const asked = change.safeParse(await request.json().catch(() => null));
  if (!asked.success) return answer(request, { error: "bad_request" }, 400);
  return answer(request, await markToday(db, who.identityId, asked.data.ids, asked.data.done));
}
