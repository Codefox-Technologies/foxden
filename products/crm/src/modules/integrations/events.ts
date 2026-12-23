import type { LibraryToFennecEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { libraryEventKey } from "@codefox/shared/contracts/library-fennec.ts";
import { refuse } from "@codefox/shared/suite/door.ts";
import type { EventReceipt } from "@codefox/shared/suite/fennec-messages.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { allowedEmailDomains } from "@/config/env";
import { db } from "@/db/client";
import { capeIdempotencyKey } from "@/modules/capture/cape-call";
import { recordWebhookDelivery, type WebhookSource } from "@/modules/capture/service";
import { libraryOrgId } from "@/modules/library/pair";

/** Keeps one event for the worker, once per `key` however often it is told. */
export async function keepEvent(source: WebhookSource, key: string, payload: object): Promise<EventReceipt> {
  const id = await db.transaction((tx) => recordWebhookDelivery(tx, source, key, payload as Record<string, unknown>));
  return { accepted: true, replay: id === null };
}

/** The secret proves it is our Cape; the organisation keeps one client's calls out of another's Fennec. */
export function callFromCape(told: unknown): Promise<EventReceipt> | Response {
  const event = (told ?? {}) as Record<string, unknown>;
  const domain = allowedEmailDomains()[0];
  if (!domain) {
    console.error("[cape] refused an event: ALLOWED_EMAIL_DOMAINS is empty, so this Fennec has no organisation to match Cape's events to.");
    return refuse("no_organisation", 503);
  }
  if (event.orgId !== orgIdForDomain(domain)) return refuse("wrong_organisation", 403);
  const key = capeIdempotencyKey(event);
  return key ? keepEvent("cape", key, event) : refuse("invalid_body", 400);
}

export function roomFromLibrary(event: LibraryToFennecEvent): Promise<EventReceipt> | Response {
  return event.orgId === libraryOrgId() ? keepEvent("library", libraryEventKey(event), event) : refuse("unknown_org", 403);
}
