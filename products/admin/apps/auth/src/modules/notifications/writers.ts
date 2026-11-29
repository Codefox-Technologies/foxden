import type { DbOrTx } from "@/db/client";
import * as copy from "./copy";
import { notifySafely, settle, transition, WATCH_OK } from "./service";

/**
 * The moments the bell is told about as they happen, one function per moment, each called from the single place it
 * happens. The words are `./copy.ts`'s fixed templates; what a caller hands in beyond that is only what the template
 * has a typed blank for (a person for New people, a count), so nothing a request, a product or an endpoint said can
 * reach a notice. Every one is `notifySafely`: the act it reports never fails because the notice could not be written.
 */

interface Person {
  id: string;
  email: string;
  name?: string | null;
}

/** `applyInvitation`: the invited person signed in and claimed their invitation. */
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

/** `signInWithSso` step 3: a new person got in by the organization's domain, with no invitation. */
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

/** `signInWithSso` step 5: an address on the home domain was made a workspace owner by that rule alone. */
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

/** `issueOAuthSuiteKey`: a person authorized an assistant (an OAuth client) on the foxden gateway. */
export function noteAssistantConnected(dbx: DbOrTx, input: { identityId: string }): Promise<void> {
  return notifySafely(dbx, {
    topic: "security",
    kind: "gateway.connected",
    ...copy.assistantConnected(),
    href: "/audit",
    except: [input.identityId],
  });
}

/** `createAgentSuiteKey` and `createAgentOAuthClient`: a credential was made for an agent. */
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
 * `deliverDue`: a delivery to this subscription gave up (its retries ran out, or the endpoint refused it for good).
 * Told once per subscription until a delivery to it succeeds again. The subscription's name, URL and the endpoint's
 * answer stay on Agent events.
 */
export async function noteDeliveryGaveUp(dbx: DbOrTx, subscriptionId: string, attempts: number): Promise<void> {
  try {
    const before = await transition(dbx, deliveryKey(subscriptionId), "failing");
    if (before === undefined) return;
    await notifySafely(dbx, { topic: "delivery", kind: "event_delivery.failing", ...copy.deliveryFailing(attempts), href: "/events" });
  } catch (error) {
    console.warn(`[notifications] delivery watch not written: ${String(error).slice(0, 200)}`);
  }
}

/** `deliverDue`: a delivery to this subscription succeeded, so its next failure is news again. */
export async function noteDeliveryOk(dbx: DbOrTx, subscriptionId: string): Promise<void> {
  try {
    await settle(dbx, deliveryKey(subscriptionId), WATCH_OK);
  } catch (error) {
    console.warn(`[notifications] delivery watch not settled: ${String(error).slice(0, 200)}`);
  }
}
