import { z } from "zod/v3";
import { consoleUser, readJson, unavailable } from "@/lib/agent/api";
import { requestMeta } from "@/lib/admin/access-log";
import { previewCard } from "@/lib/voice/inbound";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const body = z.object({ listId: z.string().regex(/^lst_[A-Za-z0-9]{16}$/).nullable().optional() }).strict();

/**
 * The console's Preview card (plan 03 P6). `GET` — the lead she holds now, if any, and the lists she may call from
 * (nothing is taken). `POST { listId? }` — the lead she holds, else the next one (on that list, or any she may call):
 * held by her alone until she calls it or skips it. Both → `PreviewResponse`, read in the worker (`previewCard`): the card
 * must judge each number with the dial's own outbound switches, which only the worker holds.
 */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const tenantId = await soleTenantId();
  if (!tenantId) return Response.json({ lists: [], lead: null, empty: "no_lists" }, { headers: noStore });
  try { return Response.json(await previewCard({ userId: user.id, tenantId, claim: false, meta: requestMeta(req) }), { headers: noStore }); }
  catch (error) { return unavailable(error); }
}
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  const tenantId = await soleTenantId();
  if (!tenantId) return Response.json({ lists: [], lead: null, empty: "no_lists" }, { headers: noStore });
  try { return Response.json(await previewCard({ userId: user.id, tenantId, claim: true, listId: input.listId ?? null, meta: requestMeta(req) }), { headers: noStore }); }
  catch (error) { return unavailable(error); }
}
