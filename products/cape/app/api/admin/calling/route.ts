import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { addExistingCustomer, callingPut, customerPost, limitsPost, listConsent, ownSalesPost, profileBoundsPost, providerCapPost, readCalling, setLimits, setOwnSales,
  setProfileBounds, setProviderCap, updateCalling, homeCountryOf } from "@/lib/admin/calling";
import { numberRefusal } from "@/lib/outbound/number";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/**
 * Plan 03 P3: Settings → Calling. Admin only; every change writes its access-log row in the same transaction.
 *   GET                                                → { settings, lines, clients, salesWindow, ownSales, consent, budget, limits, status }
 *        (0081: `status` is every layer an outbound call passes — the engine's own switches among them)
 *   PUT  { countries?, defaultNumberId?, purposes?, maxCallMinutes?, specialRateNumbers?, outcomeSetId?, homeCountry? } → { settings } | 400 (`defaultNumberId`: not a line here;
 *        `outcomeSetId` (0092): not a usable outbound set — null is the built-in)
 *   POST { action: "own-sales", state, reason, clientId (for "on") } → { setting } | 400 `clientId` | 409 { code: "not_allowed" } on an instance that does not allow D9
 *   POST { action: "existing-customer", number, reference, clientId? } → 201 { entry } | 400
 *   POST { action: "limits", clientId, liveCalls (null: agents signed in), dialsPerDay, budgetUsdPerDay } → { limits } | 404
 *        (review F4 I2: a client's outbound limits)
 *   POST { action: "provider-cap", usdPerDay } → { providerCap: { usdPerDay } } (0081: the provider account's daily cap, the install's)
 *   POST { action: "provider-profile", countries, concurrentCalls, dailySpendLimitUsd, maxDestinationRate } → { providerProfile: { bounds } }
 *        (0099: the Telnyx outbound profile's bounds, the install's; Settings → Provider's repair puts them on Telnyx)
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  // Review M4: the page carries the consent ledger (numbers and what they said) — every read is logged, as call and report reads are.
  await logAccess(db, { userId: user.id, action: "admin.calling.view", subject: `tenant:${tenantId}`, req });
  return json({ ...await readCalling(tenantId, db, await outboundServer()), consent: await listConsent(tenantId) });
}

export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, callingPut);
  if (body instanceof Response) return body;
  const result = await updateCalling({ userId: user.id, req }, tenantId, body);
  if (result.status === "no_line") return json({ code: "invalid_request", issues: [{ path: "defaultNumberId", message: "That isn’t one of this instance’s lines." }] }, 400);
  if (result.status === "no_set") return json({ code: "invalid_request", issues: [{ path: "outcomeSetId", message: "That isn’t an outbound outcome set you can use: it may be archived." }] }, 400);
  return json({ settings: result.settings });
}

const post = z.discriminatedUnion("action", [
  ownSalesPost.extend({ action: z.literal("own-sales") }).strict(),
  customerPost.extend({ action: z.literal("existing-customer") }).strict(),
  limitsPost.extend({ action: z.literal("limits") }).strict(),
  providerCapPost.extend({ action: z.literal("provider-cap") }).strict(),
  profileBoundsPost.extend({ action: z.literal("provider-profile") }).strict(),
]);

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, post);
  if (body instanceof Response) return body;
  if (body.action === "own-sales") {
    const result = await setOwnSales({ userId: user.id, req }, tenantId, { state: body.state, reason: body.reason, clientId: body.clientId });
    if (result.status === "not_allowed") return json({ code: "not_allowed" }, 409);
    if (result.status === "client_required") return json({ code: "invalid_request", issues: [{ path: "clientId", message: "Choose the client this covers: Codefox's own." }] }, 400);
    return json({ setting: result.setting, changed: result.status === "ok" });
  }
  if (body.action === "provider-cap") return json({ providerCap: await setProviderCap({ userId: user.id, req }, { usdPerDay: body.usdPerDay }) });
  if (body.action === "provider-profile") {
    const { action: _, ...bounds } = body;
    return json({ providerProfile: await setProfileBounds({ userId: user.id, req }, bounds) });
  }
  if (body.action === "limits") {
    const { action: _, ...limits } = body;
    const result = await setLimits({ userId: user.id, req }, tenantId, limits);
    if (result.status === "not_found") return json({ code: "not_found" }, 404);
    return json({ limits: result.limits });
  }
  const result = await addExistingCustomer({ userId: user.id, req }, tenantId, { number: body.number, reference: body.reference, clientId: body.clientId });
  if (result.status === "invalid_number") return json({ code: "invalid_request", issues: [{ path: "number", message: numberRefusal(await homeCountryOf(db, tenantId)) }] }, 400);
  if (result.status === "client_required") return json({ code: "invalid_request", issues: [{ path: "clientId", message: "Choose the client this customer belongs to." }] }, 400);
  return json({ entry: result.entry }, 201);
}
