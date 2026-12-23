import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { providerSelection } from "@/lib/db/schema/provider";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";
import { env } from "@/lib/config/env";
import { chooseTreatment } from "@/lib/engine/voicemail";
import { outboundServer } from "@/lib/voice/inbound";
import { activeSetupApi, capeWebhooks, listTwilioNumbers, pointTwilioNumber, providerView, targetOf, twilioSetupClient } from "@/lib/provider";
import { readIdleRoute, setIdleRoute } from "@/lib/provider/twilio/idle";
import { setTelnyxRoute, telnyxRoutes } from "@/lib/provider/telnyx/idle";
import { normaliseDialled, countryOf } from "@/lib/outbound/number";
import { originOf, ratesFor } from "@/lib/outbound/billing";
import { logAccess } from "./access-log";

type Row = typeof numbers.$inferSelect;
type Actor = { userId: string; req: Request };
export type LineRef = Pick<Row, "id" | "label" | "e164" | "driver">;
export type CallerDestination =
  | { kind: "cape"; treatment: "queue" | "menu" | "closed-hours" | "no-agents" }
  | { kind: "forward"; to: LineRef }
  | { kind: "message"; text: string }
  | { kind: "outage"; voicemail: boolean | null }
  | { kind: "quiet" }
  | { kind: "unknown"; reason: "external" | "unavailable" | "unverified" };
export type NumberRoutes = {
  driver: DriverId;
  byId: Record<string, { current: CallerDestination; whenIdle: CallerDestination }>;
};

type CarrierLine = {
  kind: "normal" | "message" | "forward" | "quiet" | "external"; to: string | null;
  voicemail: boolean | null; key: string;
  apply: (target: string) => Promise<void>;
};
const ref = ({ id, label, e164, driver }: Row): LineRef => ({ id, label, e164, driver });
const baseUrl = () => env().BASE_URL.replace(/\/$/, "");

async function carrierLines(driver: DriverId, rows: Row[]) {
  const result = new Map<string, CarrierLine>();
  const base = baseUrl();
  if (!rows.length) return result;
  if (driver === "telnyx") {
    const account = await activeSetupApi(env());
    if ("refused" in account) return result;
    for (const n of await telnyxRoutes(account, base)) {
      result.set(n.e164, { ...n, key: [driver, account.accountSid, account.texmlAppId, n.id].join("/"),
        apply: target => setTelnyxRoute(account, base, n, target) });
    }
  } else {
    const account = twilioSetupClient(env());
    if (!account) return result;
    const want = capeWebhooks(base);
    const inventory = new Map((await listTwilioNumbers(account.client)).map(n => [n.e164, n]));
    for (const row of rows) {
      const n = inventory.get(row.e164);
      if (!n) continue;
      const route = await readIdleRoute(account, n, base).catch(() => undefined);
      if (route === undefined) continue;
      const target = targetOf(n, want);
      const kind = !route ? "external" : target.kind === "cape" && n.voiceMethod?.toUpperCase() === "POST" ? "normal"
        : route.kind === "outage" ? "external" : route.kind;
      result.set(n.e164, { kind, to: route && "to" in route ? route.to : null, key: [driver, account.accountSid, n.sid].join("/"),
        voicemail: route?.kind === "outage" ? true : n.voiceFallbackUrl ? null : false,
        apply: async target => {
          if (target === "normal") {
            if ((await pointTwilioNumber(account.client, n, want, true)).status === "refused") throw new Error("route_failed");
          } else if (!await setIdleRoute(account, n, base, target === "message" ? null : target)) throw new Error("route_failed");
        } });
    }
  }
  return result;
}

async function snapshot(tenantId: string) {
  const driver = driverConfig().id;
  const rows = await db.select().from(numbers).where(eq(numbers.tenantId, tenantId)).orderBy(numbers.id);
  const [twilio, telnyx, engine, view, treatment, [selection]] = await Promise.all([
    carrierLines("twilio", rows.filter(n => n.driver === "twilio")).catch(() => new Map<string, CarrierLine>()),
    carrierLines("telnyx", rows.filter(n => n.driver === "telnyx")).catch(() => new Map<string, CarrierLine>()),
    outboundServer(), providerView(env()), db.transaction(tx => chooseTreatment(tx, tenantId)),
    db.select().from(providerSelection),
  ]);
  const running = !selection?.switchingSince && !!engine && !engine.providerUnconfigured && !view.engine.pending && !view.unreadable;
  const byId: NumberRoutes["byId"] = {};
  const handles = new Map<string, CarrierLine>();
  const voicemail = treatment.kind === "voicemail" ? treatment.reason : null;
  for (const row of rows) {
    const carrier = (row.driver === "twilio" ? twilio : telnyx).get(row.e164);
    const target = rows.find(n => n.e164 === carrier?.to && n.driver !== row.driver && n.clientId === row.clientId);
    let whenIdle: CallerDestination;
    if (!carrier) whenIdle = { kind: "unknown", reason: "unavailable" };
    else if (carrier.kind === "normal") whenIdle = carrier.voicemail === false ? { kind: "quiet" } : { kind: "outage", voicemail: carrier.voicemail };
    else if (carrier.kind === "quiet") whenIdle = { kind: "quiet" };
    else if (carrier.kind === "message") whenIdle = { kind: "message", text: "This line is no longer in use." };
    else if (carrier.kind === "forward" && target) whenIdle = { kind: "forward", to: ref(target) };
    else whenIdle = { kind: "unknown", reason: "external" };
    const current: CallerDestination = row.driver === driver && carrier?.kind === "normal"
      ? running ? { kind: "cape", treatment: voicemail ?? (row.menuTemplate === "menu" ? "menu" : "queue") }
        : { kind: "unknown", reason: "unverified" }
      : whenIdle;
    byId[row.id] = { current, whenIdle };
    if (carrier && whenIdle.kind !== "unknown") handles.set(row.id, carrier);
  }
  return { routes: { driver, byId }, handles, rows, running, voicemail };
}

export async function readNumberRoutes(tenantId: string): Promise<NumberRoutes> {
  return (await snapshot(tenantId)).routes;
}

async function forwardPrice(source: Row, destination: Row) {
  const n = normaliseDialled(destination.e164);
  if (!n.ok || !n.country) return null;
  const rates = await ratesFor(db, source.driver, n.country, n.kind, originOf(countryOf(source.e164), n.country),
    { from: source.e164, to: n.e164 });
  const price = rates.termination;
  return price && price.source !== "unrated-bound" ? price.usdPerMin : null;
}

export async function numberPage(tenantId: string) {
  const { routes, rows, running, voicemail } = await snapshot(tenantId);
  const { driver, byId } = routes;
  const live = rows.filter(n => byId[n.id].current.kind === "cape");
  const idle = await Promise.all(rows.filter(n => n.driver !== driver ||
    ["message", "forward"].includes(byId[n.id].current.kind)).map(async row => {
    const { current } = byId[row.id];
    const choices = row.driver === driver ? [] : live.filter(n => n.clientId === row.clientId);
    return { id: row.id, kind: current.kind === "unknown" && current.reason === "external" ? "external" : current.kind,
      destinationId: current.kind === "forward" ? current.to.id : null, choices: choices.map(n => n.id),
      voicemail: current.kind === "outage" ? current.voicemail : null,
      prices: Object.fromEntries(await Promise.all(choices.map(async n => [n.id, await forwardPrice(row, n)]))) };
  }));
  return { driver, running, live: live.map(n => n.id), idle, voicemail, lookback: env().CAPE_OUTAGE_LOOKBACK_HOURS,
    unconfirmed: rows.filter(n => byId[n.id].current.kind === "unknown").map(n => n.id) };
}

/** Only a person changes a carrier route. A switch leaves it untouched. */
export async function routeNumber(tenantId: string, id: string, destinationId: string | null, actor: Actor) {
  const { rows, routes, handles } = await snapshot(tenantId);
  const source = rows.find(n => n.id === id);
  const handle = handles.get(id);
  if (!source || !handle || routes.driver !== driverConfig().id) return "changed";
  const target = rows.find(n => n.id === destinationId);
  if (destinationId === "cape") {
    if (handle.kind !== "forward" && handle.kind !== "message") return "changed";
  } else {
    if (source.driver === routes.driver) return "changed";
    if (destinationId && (!target || target.clientId !== source.clientId || target.driver !== routes.driver ||
      target.e164 === source.e164 || !/^\+[1-9]\d{6,14}$/.test(target.e164) || routes.byId[target.id].current.kind !== "cape")) return "changed";
  }
  const action = destinationId === "cape" ? "normal" : target?.e164 ?? "message";
  let refused = false;
  try {
    await handle.apply(action);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    refused = source.driver === "twilio" && (status === 401 || status === 403);
  }
  const after = (await carrierLines(source.driver, [source]).catch(() => null))?.get(source.e164);
  if (after?.key !== handle.key || (target ? after.kind !== "forward" || after.to !== target.e164 : after.kind !== action))
    return refused ? "studio" : "unverified";
  await logAccess(db, { ...actor, action: "admin.number.update", subject: "number:" + id, detail: { fields: ["idleRoute"], destinationId } });
  return "ok";
}
