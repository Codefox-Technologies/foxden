import { sql } from "drizzle-orm";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { EVENT_ID_HEADER, SUITE_EVENT_TYPES, SUITE_EVENT_VERSION, validateSuiteEvent, verifyEventDelivery, type SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { readSignedJson } from "@codefox/shared/http/body.ts";
import type { SuiteOrigin } from "@/lib/automations/contract";
import { env, type Env } from "@/lib/config/env";
import type { Id } from "@/lib/core/types";
import { getDb } from "@/lib/db/client";
import { one, withReadSnapshot } from "@/lib/db/tx";
import { fennecDeal } from "@/lib/fennec/peer";
import { accepted, failed } from "@/lib/inbound/http";
import { receiveInbound } from "@/lib/inbound/receive";
import { staffPrincipalByEmail } from "@/lib/principals/by-email";
import { momentOfType } from "./moments";
import { originOf, sourceLink } from "./source";
import { adminPeer, subscriptionUnwanted, workspaceFor } from "./subscribe";

/**
 * Off (503) until Sechura is connected to Admin. The signature is checked over the raw body before
 * anything is parsed. The event is kept once by the producer's id, with its dispatch, in one transaction,
 * in the workspace Admin is connected to. A type no automation wants, or one with no moment here, is
 * answered and ignored, so Admin neither retries it nor counts the door as failing. Admin's router retries
 * a 5xx and gives up on any other 4xx.
 */

/** An event is ids and a few facts: a body far past this is not one. */
const MAX_BODY_CHARS = 64 * 1024;

/** It means something only to the app that wrote it, so no run reads it. */
const HELD = new Set(["ref", "leadRef"]);

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const refuse = (error: string, status: number) => answer({ error }, status);
const ignored = () => answer({ ignored: true });

export interface SuiteInbound {
  /** `<source>.<event>`: what a `suite.event` trigger matches. */
  channel: string;
  /** The producer's id for the event, under its product. */
  externalId: string;
  /** Read as `{{trigger.<key>}}`, each key in snake_case (lib/inbound/events.ts). */
  body: Record<string, unknown>;
  origin?: SuiteOrigin;
}

/**
 * Null for a type Sechura has no moment for. The body is the event's ids and facts and nothing else, plus
 * `url` where this server knows the record's address.
 */
export function inboundOf(event: SuiteEvent, e: Record<string, string | undefined> = process.env): SuiteInbound | null {
  const moment = momentOfType(event.type);
  if (!moment) return null;
  const about = event.subject[moment.about];
  const body: Record<string, unknown> = { id: about ?? null, ...event.subject };
  for (const [key, value] of Object.entries(event.data)) {
    if (!HELD.has(key) && (value === null || typeof value !== "object")) body[key] = value;
  }
  // Its key and category ride flat, as every other fact does.
  const outcome = event.data.outcome as { key?: unknown; category?: unknown } | undefined;
  if (outcome && typeof outcome === "object") Object.assign(body, { outcomeKey: outcome.key ?? null, outcomeCategory: outcome.category ?? null });
  body.occurredAt = event.occurredAt;
  const origin = originOf(moment, about);
  const link = origin ? sourceLink(origin, e) : null;
  if (link) body.url = link.href;
  return { channel: `${moment.source}.${moment.event}`, externalId: `${event.product}:${event.id}`, body, ...(origin ? { origin } : {}) };
}

/**
 * Asked of Fennec, since the event never says whose deal it is. `amount` (minor units) only when the value
 * is in this workspace's currency: another's figure is never relabelled. `owner` is the member here with
 * that address. Null when the deal is not won any more, so nothing starts. A Fennec that is down throws,
 * and Admin delivers the event again.
 */
async function dealFacts(event: SuiteEvent, workspaceId: Id): Promise<Record<string, unknown> | null> {
  if (event.type !== "fennec.deal.won") return {};
  const deal = await fennecDeal(event.subject.dealId as string);
  if (!deal) return {};
  if (deal.state !== "won") return null;
  const { ownerEmail, company } = deal;
  const { owner, currency } = await withReadSnapshot(async (tx) => ({
    owner: ownerEmail ? await staffPrincipalByEmail(tx, workspaceId, ownerEmail) : undefined,
    currency: (await one<{ currency: string }>(tx, sql`SELECT currency FROM workspace WHERE id = ${workspaceId}`))?.currency,
  }));
  return {
    title: deal.title, companyId: company?.id ?? null, companyName: company?.name ?? null, companyUrl: company?.url ?? null,
    worth: deal.value === null ? null : `${(deal.value / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 })} ${deal.currency}`, amount: deal.currency === currency ? deal.value : null,
    owner: owner?.kind === "member" && !owner.deactivatedAt ? owner.id : null,
  };
}

export async function handleSuiteDelivery(request: Request, deps: { env?: Env } = {}): Promise<Response> {
  const peer = adminPeer(deps.env ?? env());
  if (!peer) return refuse("not_configured", 503);
  const read = await readSignedJson(request, MAX_BODY_CHARS, (raw) => {
    const checked = verifyEventDelivery({
      rawBody: raw,
      secret: subscriberDeliverySecret(peer.secret),
      headers: { timestamp: request.headers.get(TIMESTAMP_HEADER), signature: request.headers.get(SIGNATURE_HEADER) },
    });
    return checked.ok ? checked : { ok: false, code: checked.reason };
  });
  // A rotated feed secret is mended by the hourly ask.
  if (!read.ok) return refuse(read.error, read.status);
  const event = validateSuiteEvent(read.body);
  // A type this build does not know yet is no failure.
  if (!event.ok && !(SUITE_EVENT_TYPES as readonly string[]).includes(String((read.body as { type?: unknown } | null)?.type))) return ignored();
  if (!event.ok) return refuse("invalid_body", 400);
  // The id header is outside the signature: it must say what the signed body says, or it is not this
  // delivery.
  if (request.headers.get(EVENT_ID_HEADER) !== event.event.id) return refuse("invalid_body", 400);
  const moment = momentOfType(event.event.type);
  const inbound = inboundOf(event.event);
  if (!moment || !inbound) return ignored();
  try {
    const workspaceId = await withReadSnapshot((tx) => workspaceFor(tx, moment));
    if (!workspaceId) {
      await subscriptionUnwanted(getDb());
      return ignored();
    }
    const facts = await dealFacts(event.event, workspaceId);
    if (!facts) return ignored();
    const kept = await receiveInbound({
      workspaceId, endpointId: null, source: "suite", channel: inbound.channel, externalId: inbound.externalId, correlation: [],
      payload: { v: SUITE_EVENT_VERSION, type: event.event.type, body: { ...inbound.body, ...facts }, receivedAt: new Date().toISOString() },
      contractVersion: SUITE_EVENT_VERSION, origin: inbound.origin,
    });
    return accepted(kept.status === "duplicate");
  } catch (e) {
    return failed(e);
  }
}
