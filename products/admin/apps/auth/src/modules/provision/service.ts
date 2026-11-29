import { and, eq, isNull } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import {
  MEMBER_INVITATION_PATH,
  memberInvitationResultSchema,
  signMemberInvitation,
  type memberInvitationSchema,
  type MemberInvitationResult,
} from "@codefox/shared/contracts/provision.ts";
import type { z } from "zod/v4";
import { feedSecretFor } from "@/config/env";
import type { Db } from "@/db/client";
import { appGrants, appIdentities, identities } from "@/db/schema";
import { GrantRefused, linkAppIdentity } from "@/modules/grants/service";
import { productOrigin, type MirroredApp } from "@/modules/mirror/service";

/**
 * Asking a product to invite a person Admin just granted it to.
 *
 * Each product owns its own `users` table, so Admin never writes a row there:
 * it sends a signed `MemberInvitation` to the product's
 * `MEMBER_INVITATION_PATH`, and the product creates the invitation or reports
 * that the person already exists — with its own user id, which is recorded
 * in `app_identities` through `linkAppIdentity`, exactly as a first sign-in
 * would have.
 *
 * **Best-effort, always after the grant has committed, never undoing it.**
 * Every outcome is a value: a product without the endpoint yet (404) is
 * `not_supported`, a slow or down one is `unreachable`. The grant stands
 * either way, and the person still gets in on their first SSO sign-in.
 *
 * Not on any product's request path (invariant 1): this is the console
 * calling out, once, after an operator's act.
 */

/** The apps that answer `MEMBER_INVITATION_PATH`. Arctic's app id is `recall`. */
const RECEIVING_APPS = ["fennec", "corsac", "recall", "library"] as const satisfies readonly MirroredApp[];
type ReceivingApp = (typeof RECEIVING_APPS)[number];

function isReceivingApp(app: AppId): app is ReceivingApp {
  return (RECEIVING_APPS as readonly string[]).includes(app);
}

/**
 * The apps known to create an agent's user when asked (`kind: "agent"`,
 * answered `created`). Any other receiver would ignore `kind` and write an
 * ordinary invitation for the agent's address, which whoever signs in there
 * with that address could then claim. So an agent's invitation goes only here,
 * and an agent's grant elsewhere answers `not_supported` with nothing sent.
 */
const AGENT_RECEIVING_APPS = ["fennec", "recall", "corsac", "library"] as const satisfies readonly ReceivingApp[];

/**
 * Products that receive an agent's invitation and nothing else. Their people are
 * made at first sign-in and they keep no invitation, so a person's grant there
 * sends nothing (as before); an agent never signs in, so for it the product
 * creates the user and answers `created`. Their receivers answer a person
 * `invited` with nothing written, but Admin never asks.
 */
const AGENT_ONLY_APPS = ["pampas", "cape", "communications"] as const satisfies readonly MirroredApp[];

type AgentOnlyApp = (typeof AGENT_ONLY_APPS)[number];

function isAgentOnlyApp(app: AppId): app is AgentOnlyApp {
  return (AGENT_ONLY_APPS as readonly string[]).includes(app);
}

function receivesAgents(app: AppId): boolean {
  return (AGENT_RECEIVING_APPS as readonly string[]).includes(app) || isAgentOnlyApp(app);
}

/** Operator-readable details for an agent's outcomes; `describeInvitation` words them. */
export const AGENT_NOT_PROVISIONED = "that product does not provision agents yet";
export const AGENT_ADDRESS_HELD = "that address already belongs to a person in the product";
const AGENT_INVITED_AS_PERSON = "the product invited the agent as a person instead of creating it";
/** The product files an agent beside its owner (Library), and has no account for the owner yet. */
export const AGENT_OWNER_UNKNOWN = "that product has no account for the agent's owner yet";

/**
 * How long each product's invitation stays open — its own setting, mirrored
 * here only so the sync report can say when a sent invitation lapses and the
 * operator should send it again. Nothing re-sends on a timer. Library holds no
 * invitation (a person's account is made at their first sign-in), so nothing
 * of its lapses.
 */
export const INVITATION_TTL_DAYS: Partial<Record<ReceivingApp, number>> = { fennec: 14, recall: 14, corsac: 7 };

export function invitationExpiry(app: AppId, sentAt: Date): Date | null {
  const days = isReceivingApp(app) ? INVITATION_TTL_DAYS[app] : undefined;
  return days === undefined ? null : new Date(sentAt.getTime() + days * 86_400_000);
}

const TIMEOUT_MS = 5000;

type MemberInvitationInput = z.input<typeof memberInvitationSchema>;

/** The `linked` detail when the product made the user itself (an agent's). */
const CREATED_BY_PRODUCT = "created by the product";

export type InvitationStatus =
  /** The product created an invitation. */
  | "invited"
  /** The product already had the person; their account is now linked. */
  | "linked"
  /** Linked in `app_identities` already — nothing was sent. */
  | "already_linked"
  /** The app has no receiving endpoint (or answered 404). */
  | "not_supported"
  /** This deployment names no origin or holds no secret for the app. */
  | "not_configured"
  /** Timed out or could not connect. */
  | "unreachable"
  /** Anything else: a refusal, a malformed answer, a link conflict. */
  | "failed";

export interface InvitationOutcome {
  app: AppId;
  status: InvitationStatus;
  /** A short operator-readable reason, never a response body. */
  detail?: string;
}

export interface ProvisionDeps {
  fetchImpl?: typeof fetch;
  nowSec?: () => number;
}

/**
 * Invite the identity into `app` at the role of their live grant there.
 * Call only after the grant's transaction has committed.
 */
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
  // A product that takes only agents has no invitation for a person: they get in on first sign-in.
  if (person.kind !== "agent" && isAgentOnlyApp(app)) return { app, status: "not_supported" };

  const origin = productOrigin(app);
  const secret = feedSecretFor(app);
  if (!origin || !secret) return { app, status: "not_configured" };

  // An agent's owner as the product knows them: their own account there, if
  // they have one. Never an address: the product resolves it by id alone.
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
    // `kind` tells the product an agent will never sign in to claim an
    // invitation, so it creates the user itself and answers `created`.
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
  // Only these two answers name a user that is this identity: one the product
  // just made, or one it already had at the address. For an agent the product
  // answers `exists` only when that row is itself an agent; an address held by
  // a person comes back as a refusal (`conflict`), which must never be linked —
  // the agent's key would act as that human, with their role.
  const confirmed = result.status === "created" || result.status === "exists";
  if (person.kind === "agent" && !confirmed) {
    return {
      app,
      status: "failed",
      // Spelled without the literal so this compiles before and after the
      // shared schema gains `conflict`.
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
  // `created` (an agent's user, made by the product) links exactly as `exists`
  // does: the id is recorded above and the live grant re-emitted with it.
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

/** The HTTP half: sign, POST, classify. Never throws. */
export async function sendMemberInvitation(input: {
  origin: string;
  secret: string;
  invitation: MemberInvitationInput;
  fetchImpl?: typeof fetch;
  nowSec?: () => number;
}): Promise<SendResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.nowSec ?? (() => Date.now() / 1000);
  let signed;
  try {
    signed = signMemberInvitation(input.invitation, input.secret, now());
  } catch {
    // The schema refused the body (a role outside the app's vocabulary, say).
    return { status: "failed", detail: "invitation did not validate" };
  }

  let response: Response;
  try {
    response = await fetchImpl(`${input.origin.replace(/\/+$/, "")}${MEMBER_INVITATION_PATH}`, {
      method: "POST",
      headers: signed.headers,
      body: signed.body,
      cache: "no-store",
      // A redirect here is a session middleware bouncing a signed path to a
      // login page; following it would turn that into a 200 of HTML.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { status: "unreachable", detail: timedOut ? `no answer within ${TIMEOUT_MS / 1000}s` : "could not connect" };
  }

  if (response.status === 404) return { status: "not_supported" };
  if (!response.ok) {
    // The one refusal worth naming: anything else stays a bare status.
    const error = ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error;
    return { status: "failed", detail: error === "owner_unknown" ? AGENT_OWNER_UNKNOWN : `HTTP ${response.status}` };
  }
  const parsed = memberInvitationResultSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return { status: "failed", detail: "the product's answer did not parse" };
  return { status: "answered", result: parsed.data };
}

/** One line for a console notice or a tool result. */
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
