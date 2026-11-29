import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { activeSetupApi, clientFor, listOrders, placeOrder, quoteNumber, recordOrder, searchNumbers, setupUnsupported } from "@/lib/provider";

export const dynamic = "force-dynamic";

/** Stage 6 B3: the recent orders, as the background pass has left them. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const unsupported = setupUnsupported(env());
  if (unsupported) return unsupported;
  return json({ orders: await listOrders() });
}

const E164 = /^\+[1-9]\d{6,14}$/;
const body = z.object({ e164: z.string().regex(E164), country: z.string().regex(/^[A-Z]{2}$/),
  // What the admin typed to confirm: the number itself, spaces and dashes allowed.
  confirm: z.string().max(40),
  // The costs the screen showed; the order goes ahead only at those.
  upfrontCost: z.string().max(20), monthlyCost: z.string().max(20), currency: z.string().max(8),
  clientId: z.string().trim().max(64).optional() }).strict();

const sameMoney = (a: string, b: string) => Number(a) === Number(b);

/**
 * Stage 6 B3, founder D22: buy one number on the operator's Telnyx account.
 * The number typed back exactly; never a country with ordering
 * requirements (ZA goes through Mission Control); Telnyx's quote now must be the
 * one the admin saw. The order is placed assigned to the TeXML app and recorded;
 * the engine's pass follows it to active, requirements needed or failed.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const input = await readBody(req, body);
  if (input instanceof Response) return input;
  if (input.confirm.replace(/[\s()-]/g, "") !== input.e164) return json({ code: "confirmation_mismatch", field: "confirm" }, 422);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const client = await clientFor(tenantId, input.clientId);
  if ("code" in client) return json({ code: client.code, field: "clientId" }, 422);
  const active = await activeSetupApi(e);
  if ("refused" in active) return active.refused;
  const country = await searchNumbers(active.api, { country: input.country, limit: 1 });
  if (!country.orderable) return json({ code: "requirements_apply", requirements: country.requirements, portalUrl: country.portalUrl }, 409);
  const offer = await quoteNumber(active.api, input.country, input.e164);
  if (!offer) return json({ code: "number_unavailable" }, 409);
  if (!sameMoney(offer.upfrontCost, input.upfrontCost) || !sameMoney(offer.monthlyCost, input.monthlyCost) || offer.currency !== input.currency)
    return json({ code: "cost_changed", offer }, 409);
  const placed = await placeOrder(active.api, input.e164, active.texmlAppId);
  if (!placed.ok) return json({ code: "order_refused", status: placed.status, reason: placed.reason }, 422);
  return json({ order: await recordOrder({ userId: user.id, req }, { order: placed.order, offer, tenantId, clientId: client.clientId }) }, 201);
}
