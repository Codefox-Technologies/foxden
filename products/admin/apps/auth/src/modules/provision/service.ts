import { and, eq, isNull } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import {
  memberInvitationResultSchema,
  memberInvitationSchema,
  type MemberInvitation,
  type MemberInvitationResult,
} from "@codefox/shared/contracts/provision.ts";
import type { z } from "zod/v4";
import { memberInvite } from "@codefox/shared/suite/admin-messages.ts";
import { feedSecretFor } from "@/config/env";
import type { Db } from "@/db/client";
import { appGrants, appIdentities, identities } from "@/db/schema";
import { GrantRefused, linkAppIdentity } from "@/modules/grants/service";
import { productOrigin, type MirroredApp } from "@/modules/mirror/service";
import { askProduct } from "@/modules/suite-ask";

/**
 * Admin never writes a product's `users` table: it sends a signed `MemberInvitation`, and the product answers
 * with its own user id, recorded through `linkAppIdentity`.
 * **Best-effort, always after the grant has committed, never undoing it.** Every outcome is a value, and the
 * person still gets in on their first sign-in.
 */

const RECEIVING_APPS = [
  "fennec", "corsac", "recall", "library",
  "growth",
  "sechura",
] as const satisfies readonly MirroredApp[];
type ReceivingApp = (typeof RECEIVING_APPS)[number];

function isReceivingApp(app: AppId): app is ReceivingApp {
  return (RECEIVING_APPS as readonly string[]).includes(app);
}

/**
 * The apps that create an agent's user when asked (`kind: "agent"`). Any other would write an ordinary
 * invitation for the agent's address, which whoever signs in with it could claim. So an agent's grant
 * elsewhere answers `not_supported` with nothing sent.
 */
const AGENT_RECEIVING_APPS = [
  "fennec", "recall", "corsac", "library",
  "growth",
  "sechura",
] as const satisfies readonly ReceivingApp[];

/**
 * These take an agent's invitation and nothing else: their people are made at first sign-in, so a person's
 * grant sends nothing.
 */
const AGENT_ONLY_APPS = ["pampas", "cape", "communications"] as const satisfies readonly MirroredApp[];

type AgentOnlyApp = (typeof AGENT_ONLY_APPS)[number];

function isAgentOnlyApp(app: AppId): app is AgentOnlyApp {
  return (AGENT_ONLY_APPS as readonly string[]).includes(app);
}

function receivesAgents(app: AppId): boolean {
  return (AGENT_RECEIVING_APPS as readonly string[]).includes(app) || isAgentOnlyApp(app);
}

export const AGENT_NOT_PROVISIONED = "that product does not provision agents yet";
export const AGENT_ADDRESS_HELD = "that address already belongs to a person in the product";
const AGENT_INVITED_AS_PERSON = "the product invited the agent as a person instead of creating it";
/** Library files an agent beside its owner, and has no account for the owner yet. */
export const AGENT_OWNER_UNKNOWN = "that product has no account for the agent's owner yet";

/** The refusals a product answers with, in words. Anything not here stays a bare status: a body is never repeated. */
const PRODUCT_REFUSALS: Readonly<Record<string, string>> = {
  owner_unknown: AGENT_OWNER_UNKNOWN,
  setup_required: "nobody has set that product up yet",
  bad_signature: "the secret Admin and the product share differs on the two sides",
  bad_timestamp: "the two servers' clocks differ",
  stale_request: "the two servers' clocks differ",
  bad_body: "the product does not know that role, or is an older version",
};

const TIMEOUT_MS = 5000;

type MemberInvitationInput = z.input<typeof memberInvitationSchema>;

const CREATED_BY_PRODUCT = "created by the product";

type InvitationStatus =
  | "invited"
  | "linked"
  /** Nothing was sent. */
  | "already_linked"
  /** Or it answered 404. */
  | "not_supported"
  /** No origin or no secret for the app here. */
  | "not_configured"
  | "unreachable"
  | "failed";

export interface InvitationOutcome {
  app: AppId;
  status: InvitationStatus;
  /** Never a response body. */
  detail?: string;
}

export interface ProvisionDeps {
  fetchImpl?: typeof fetch;
}

/** Call only after the grant's transaction has committed. */
export async function inviteIntoProduct(
  db: Db,
  identityId: string,
  app: AppId,
  deps: ProvisionDeps = {},
): Promise<InvitationOutcome> {
  if (!isReceivingApp(app) && !isAgentOnlyApp(app)) return { app, status: "not_supported" };

  const linked = await db
    .select({ id: appIdentities.id })
    .from(appIdentities)
    .where(and(eq(appIdentities.identityId, identityId), eq(appIdentities.app, app)))
    .limit(1);
  if (linked[0]) return { app, status: "already_linked" };

  const rows = await db
    .select({
      email: identities.email,
      name: identities.name,
      kind: identities.kind,
      ownerIdentityId: identities.ownerIdentityId,
      role: appGrants.role,
    })
    .from(identities)
    .innerJoin(appGrants, eq(appGrants.identityId, identities.id))
    .where(and(eq(identities.id, identityId), eq(appGrants.app, app), isNull(appGrants.revokedAt)))
    .limit(1);
  const person = rows[0];
  if (!person) return { app, status: "failed", detail: "no live grant to invite for" };
  if (person.kind === "agent" && !receivesAgents(app)) {
    return { app, status: "not_supported", detail: AGENT_NOT_PROVISIONED };
  }
  // They get in on first sign-in.
  if (person.kind !== "agent" && isAgentOnlyApp(app)) return { app, status: "not_supported" };

  const origin = productOrigin(app);
  const secret = feedSecretFor(app);
  if (!origin || !secret) return { app, status: "not_configured" };

  // Their own account there, if they have one. Never an address: the product resolves it by id alone.
  const owner =
    person.kind === "agent" && person.ownerIdentityId
      ? await db
          .select({ externalUserId: appIdentities.externalUserId })
          .from(appIdentities)
          .where(and(eq(appIdentities.identityId, person.ownerIdentityId), eq(appIdentities.app, app)))
          .limit(1)
      : [];
  const ownerAppUserId = owner[0]?.externalUserId;

  const sent = await sendMemberInvitation({
    origin,
    secret,
    // An agent never signs in to claim an invitation, so the product creates the user itself and answers
    // `created`.
    invitation: {
      v: 1,
      app,
      identityId,
      email: person.email,
      name: person.name,
      role: person.role,
      kind: person.kind,
      ...(ownerAppUserId ? { ownerAppUserId } : {}),
    },
    ...deps,
  });
  if (sent.status !== "answered") return { app, status: sent.status, detail: sent.detail };

  const { result } = sent;
  // Only these two answers name a user that is this identity. An agent's address held by a person comes back as
  // a refusal (`conflict`), which must never be linked: the agent's key would act as that person.
  const confirmed = result.status === "created" || result.status === "exists";
  if (person.kind === "agent" && !confirmed) {
    return {
      app,
      status: "failed",
      // Spelled without the literal so this compiles before and after the shared schema gains `conflict`.
      detail: result.status === "invited" ? AGENT_INVITED_AS_PERSON : AGENT_ADDRESS_HELD,
    };
  }
  if (result.externalUserId && (confirmed || result.status === "invited")) {
    try {
      await linkAppIdentity(db, {
        identityId,
        app,
        externalUserId: result.externalUserId,
        provisionResult: result.status,
      });
    } catch (error) {
      if (error instanceof GrantRefused) return { app, status: "failed", detail: error.message };
      throw error;
    }
  }
  if (result.status === "invited") return { app, status: "invited" };
  if (result.status === "created") return { app, status: "linked", detail: CREATED_BY_PRODUCT };
  if (result.status === "exists") {
    return {
      app,
      status: "linked",
      detail: result.deactivated ? "their account there is deactivated" : undefined,
    };
  }
  return { app, status: "failed", detail: AGENT_ADDRESS_HELD };
}

export type SendResult =
  | { status: "answered"; result: MemberInvitationResult }
  | { status: "not_supported" | "unreachable" | "failed"; detail?: string };

/** Never throws. */
export async function sendMemberInvitation(input: {
  origin: string;
  secret: string;
  invitation: MemberInvitationInput;
  fetchImpl?: typeof fetch;
}): Promise<SendResult> {
  let invitation: MemberInvitation;
  try {
    invitation = memberInvitationSchema.parse(input.invitation);
  } catch {
    // For example a role outside the app's vocabulary.
    return { status: "failed", detail: "invitation did not validate" };
  }

  let response: Response;
  try {
    response = await askProduct(
      { app: invitation.app, origin: input.origin, secret: input.secret },
      memberInvite,
      invitation,
      TIMEOUT_MS,
      { fetchImpl: input.fetchImpl },
    );
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { status: "unreachable", detail: timedOut ? `no answer within ${TIMEOUT_MS / 1000}s` : "could not connect" };
  }

  if (response.status === 404) return { status: "not_supported" };
  if (!response.ok) {
    // Anything else stays a bare status.
    const error = ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error;
    return { status: "failed", detail: (typeof error === "string" && Object.hasOwn(PRODUCT_REFUSALS, error) && PRODUCT_REFUSALS[error]) || `HTTP ${response.status}` };
  }
  const parsed = memberInvitationResultSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return { status: "failed", detail: "the product's answer did not parse" };
  return { status: "answered", result: parsed.data };
}

export function describeInvitation(outcome: InvitationOutcome): string {
  if (outcome.status === "linked" && outcome.detail === CREATED_BY_PRODUCT) {
    return "the product created its account there, now linked.";
  }
  // An agent never signs in, so "they get in on first sign-in" would be false.
  if (outcome.status === "not_supported" && outcome.detail === AGENT_NOT_PROVISIONED) {
    return "that product does not provision agents yet, so the agent cannot reach it. Nothing was sent.";
  }
  if (outcome.status === "failed" && outcome.detail === AGENT_ADDRESS_HELD) {
    return "the product refused: that address already belongs to a person there. Nothing was linked; give the agent another address.";
  }
  if (outcome.status === "failed" && outcome.detail === AGENT_OWNER_UNKNOWN) {
    return "the product files an agent beside its owner, and the owner has no account there yet. Nothing was created; once they have signed in there, send it again.";
  }
  const text: Record<InvitationStatus, string> = {
    invited: "the product sent them an invitation",
    linked: "they already had an account there, now linked",
    already_linked: "their account there was already linked",
    not_supported: "that product has no invitation endpoint yet: they get in on first sign-in",
    not_configured: "no origin or secret configured for that product: they get in on first sign-in",
    unreachable: "the product did not answer: they get in on first sign-in",
    failed: "the product refused the invitation: they get in on first sign-in",
  };
  return `${text[outcome.status]}${outcome.detail ? ` (${outcome.detail})` : ""}.`;
}
