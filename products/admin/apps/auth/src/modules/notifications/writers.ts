import type { DbOrTx } from "@/db/client";
import * as copy from "./copy";
import { notifySafely, settle, transition, WATCH_OK } from "./service";

/**
 * A caller hands in only what the template has a typed blank for, so nothing a request, a product or an
 * endpoint said can reach a notice. Every one is `notifySafely`.
 */

interface Person {
  id: string;
  email: string;
  name?: string | null;
}

export function noteInvitationAccepted(dbx: DbOrTx, person: Person): Promise<void> {
  return notifySafely(dbx, {
    topic: "access",
    kind: "invitation.accepted",
    ...copy.invitationAccepted(person),
    href: `/people/${person.id}`,
    actorName: copy.personLabel(person),
    except: [person.id],
  });
}

/** With no invitation. */
export function noteJoinedByDomain(dbx: DbOrTx, person: Person): Promise<void> {
  return notifySafely(dbx, {
    topic: "access",
    kind: "identity.joined_by_domain",
    ...copy.joinedByDomain(person),
    href: `/people/${person.id}`,
    actorName: copy.personLabel(person),
    except: [person.id],
  });
}

export function noteAutoOwner(dbx: DbOrTx, person: Person): Promise<void> {
  return notifySafely(dbx, {
    topic: "access",
    kind: "identity.auto_owner",
    ...copy.madeOwnerByDomain(person),
    href: `/people/${person.id}`,
    actorName: copy.personLabel(person),
    except: [person.id],
  });
}

export function noteAssistantConnected(dbx: DbOrTx, input: { identityId: string }): Promise<void> {
  return notifySafely(dbx, {
    topic: "security",
    kind: "gateway.connected",
    ...copy.assistantConnected(),
    href: "/audit",
    except: [input.identityId],
  });
}

export function noteAgentCredential(dbx: DbOrTx, input: { agentId: string; actorId: string; what: "key" | "client" }): Promise<void> {
  return notifySafely(dbx, {
    topic: "security",
    kind: input.what === "key" ? "agent.key_created" : "agent.client_created",
    ...(input.what === "key" ? copy.agentKeyCreated() : copy.agentClientCreated()),
    href: `/people/${input.agentId}`,
    except: [input.actorId],
  });
}

const deliveryKey = (subscriptionId: string) => `delivery:${subscriptionId}`;

/**
 * Told once per subscription until a delivery to it succeeds again. The subscription's name, URL and the
 * endpoint's answer stay on Assistants.
 */
export async function noteDeliveryGaveUp(dbx: DbOrTx, subscriptionId: string, attempts: number): Promise<void> {
  try {
    const before = await transition(dbx, deliveryKey(subscriptionId), "failing");
    if (before === undefined) return;
    await notifySafely(dbx, { topic: "delivery", kind: "event_delivery.failing", ...copy.deliveryFailing(attempts), href: "/assistants#events" });
  } catch (error) {
    console.warn(`[notifications] delivery watch not written: ${String(error).slice(0, 200)}`);
  }
}

export async function noteDeliveryOk(dbx: DbOrTx, subscriptionId: string): Promise<void> {
  try {
    await settle(dbx, deliveryKey(subscriptionId), WATCH_OK);
  } catch (error) {
    console.warn(`[notifications] delivery watch not settled: ${String(error).slice(0, 200)}`);
  }
}
