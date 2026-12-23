import { callingRepairs } from "@/lib/admin/calling-repair";
import { z } from "zod/v3";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { addExistingCustomer, callingPut, customerPost, limitsPost, listConsent, ownSalesPost, profileBoundsPost, providerCapPost, readCalling, setLimits, setOwnSales,
  setProfileBounds, setProviderCap, updateCalling, homeCountryOf } from "@/lib/admin/calling";
import { numberRefusal } from "@/lib/outbound/number";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** A null `outcomeSetId` is the built-in set; null `liveCalls` means as many as agents signed in. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  // The page carries the consent ledger (numbers and what they said), so every read is logged.
  await logAccess(db, { userId: user.id, action: "admin.calling.view", subject: `tenant:${tenantId}`, req });
  const page = await readCalling(tenantId, db, await outboundServer());
  return json({ ...page, repairs: callingRepairs(page), consent: await listConsent(tenantId) });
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
