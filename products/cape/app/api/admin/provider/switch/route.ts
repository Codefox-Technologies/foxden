import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { interactionDriver } from "@/lib/calls/interaction-driver";
import { env } from "@/lib/config/env";
import { lockForSwitch, requestDriver } from "@/lib/config/selection";
import { db, type DbOrTx } from "@/lib/db/client";
import { numbers, outboundSettings, providerSelection } from "@/lib/db/schema";
import { driverConfig, driverPinned } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";
import { readNumberRoutes } from "@/lib/admin/number-routes";
import { providerView, signedAccount } from "@/lib/provider/account";
import { engineHealth } from "@/lib/voice/inbound";
import { switchBody } from "../schema";

async function overview(q: DbOrTx, tenant: string) {
  const [selection] = await q.select().from(providerSelection);
  const pinned = driverPinned();
  const selected = pinned ? driverConfig().id : selection?.driver ?? "twilio";
  const lines = await q.select({ id: numbers.id, label: numbers.label, e164: numbers.e164, driver: numbers.driver })
    .from(numbers).where(eq(numbers.tenantId, tenant)).orderBy(numbers.createdAt, numbers.id);
  const [settings] = await q.select({ fallback: outboundSettings.defaultNumberId }).from(outboundSettings).where(eq(outboundSettings.tenantId, tenant));
  const e = env();
  const twilio = (await providerView({ ...e, CAPE_VOICE_DRIVER: "twilio" }, q)).twilio!;
  const telnyx = await providerView({ ...e, CAPE_VOICE_DRIVER: "telnyx" }, q);
  const a = telnyx.account;
  const signed = a?.publicKey ? await signedAccount(q, a.publicKey, a.texmlAppId) : null;
  const mismatch = !!signed && signed !== a?.accountSid;
  function summary(driver: DriverId, account: string | null, missing: string | null) {
    const own = lines.filter(l => l.driver === driver);
    return { driver, account: account?.slice(-4) ?? null, lines: own,
      callerId: (own.find(l => l.id === settings?.fallback) ?? own[0])?.e164 ?? null,
      missing: missing ?? (own.length ? null : "Connect a number") };
  }
  const providers = {
    twilio: summary("twilio", twilio.accountSid, !twilio.configured ? "Connect the account on the server"
      : !twilio.joinApp ? "Add the calling app on the server" : !twilio.preflightApp ? "Add the headset check app on the server" : null),
    telnyx: summary("telnyx", a?.accountSid ?? null, mismatch ? "Calls arrive under another account. Use the Telnyx organisation owner’s API key."
      : telnyx.unreadable ? "Replace the saved key"
      : !a?.accountSid || !a.apiKeyHint || !a.publicKey ? "Connect the account" : !a.texmlAppId ? "Create the calling app"
      : !a.connectionId ? "Connect the team’s browsers" : null),
  };
  const revision = createHash("sha256").update(JSON.stringify([selected, providers, telnyx.engine.generation,
    a?.accountSid, a?.texmlAppId, a?.connectionId, twilio.accountSid, twilio.joinApp])).digest("hex");
  const previous = selection?.previousDriver ?? null;
  const updating = selected === "telnyx" && telnyx.engine.pending && !!a?.texmlAppId && !!a.connectionId;
  return { selected, previous, updating, mismatch, pinned, pending: !!selection?.switchingSince, since: selection?.switchingSince?.toISOString() ?? null, providers, revision };
}

async function status(tenant: string) {
  const [view, health, incoming] = await Promise.all([
    overview(db, tenant), engineHealth().catch(() => null),
    db.execute<{ id: string; at: string }>(sql`
      SELECT n.id, incoming.started_at AS at FROM numbers n
      CROSS JOIN LATERAL (
        SELECT started_at FROM interactions WHERE tenant_id = n.tenant_id AND client_id = n.client_id
          AND number_id = n.id AND direction = 'inbound' ORDER BY started_at DESC LIMIT 1
      ) incoming WHERE n.tenant_id = ${tenant}`),
  ]);
  return { ...view, online: !!health?.dispatchOpen && !view.pending,
    lastIncoming: Object.fromEntries(incoming.map(r => [r.id, new Date(r.at).toISOString()])) };
}
export type SwitchStatus = Awaited<ReturnType<typeof status>>;

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenant = await theTenant();
  if (tenant instanceof Response) return tenant;
  const view = await status(tenant);
  if (new URL(req.url).searchParams.get("preview") !== "1") return json(view);
  try {
    const routes = await readNumberRoutes(tenant);
    if (routes.driver !== view.selected) return json({ code: "provider_changed" }, 409);
    return json({ ...view, forwarding: Object.values(routes.byId).some(line => line.current.kind === "forward"),
      destinations: Object.fromEntries(view.providers[view.selected].lines.map(line =>
        [line.id, routes.byId[line.id]?.whenIdle ?? { kind: "unknown" }])) });
  } catch { return json({ code: "routing_unavailable" }, 503); }
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  if (driverPinned()) return json({ code: "provider_pinned" }, 409);
  const tenant = await theTenant();
  if (tenant instanceof Response) return tenant;
  const body = await readBody(req, switchBody);
  if (body instanceof Response) return body;
  return db.transaction(async tx => {
    const code = await lockForSwitch(tx, !!body.recover);
    if (code) return json({ code }, 409);
    await tx.select().from(providerSelection).for("update");
    const view = await overview(tx, tenant);
    if (body.revision !== view.revision || view.selected === body.to) return json({ code: "provider_changed" }, 409);
    if (body.recover) {
      if (!view.since || view.previous !== body.to || Date.now() - Date.parse(view.since) < 30_000)
        return json({ code: "provider_changed" }, 409);
    } else if (view.pending) return json({ code: "provider_switching" }, 409);
    if (view.providers[body.to].missing) return json({ code: "provider_not_ready" }, 409);

    const [recent] = await tx.execute<{ retry_at: string }>(sql`
      SELECT i.closed_at + interval '5 minutes' AS retry_at
      FROM interactions i LEFT JOIN numbers n ON n.id = i.number_id
      WHERE i.closed_at > now() - interval '5 minutes'
        AND ${interactionDriver(sql`i.id`, sql`coalesce(n.driver, ${view.selected})`)} = ${view.selected}
      ORDER BY i.closed_at DESC LIMIT 1`);
    if (recent) return json({ code: "recent_call", retryAt: new Date(recent.retry_at).toISOString() }, 409);

    await requestDriver(tx, body.to, view.selected);
    await logAccess(tx, { userId: user.id, req, action: "admin.provider.update", subject: "provider:" + body.to,
      detail: { from: view.selected, to: body.to, recovery: !!body.recover } });
    return json({ selected: body.to, pending: true }, 202);
  });
}
