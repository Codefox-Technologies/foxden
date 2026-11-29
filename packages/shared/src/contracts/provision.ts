/**
 * The message Admin sends a product to invite one person, and the product's answer.
 *
 * Admin is where a customer's people are imported (Microsoft 365, Google Workspace);
 * each product still owns its own `users` table, so Admin never writes a row there —
 * it asks. The product creates the invitation (or reports the person already exists)
 * and answers with its own user id, which Admin records in `app_identities`.
 *
 * Signed with the per-app secret the access feed already uses, over
 * `signedGatewayPayload(timestamp, app, MEMBER_INVITATION_PATH, body)`: that secret
 * also signs `/api/apps/link` and the LLM gateway, and binding app and path is what
 * stops a signature captured on one of those routes replaying against this one.
 *
 * One person per email: the address is trimmed and lowercased by the schema, so a
 * receiver that looks it up case-insensitively can never create a second row for
 * `Ada@Example.com`.
 */

import { z } from "zod/v4";
import { isRoleValid } from "../auth/grants.ts";
import { appIdSchema, appRoleSchema, codeShapedId, type AppId } from "./events.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./feed-client.ts";
import { SIGNATURE_HEADER, signBody, signedGatewayPayload, verifySignature } from "./hmac.ts";

/** Where every product receives the invitation. Bound into the signature. */
export const MEMBER_INVITATION_PATH = "/api/admin/members";

export const memberInvitationSchema = z
  .object({
    v: z.literal(1),
    app: appIdSchema,
    /** Admin's `idn_*`. Code-shaped, so an email pasted here is refused rather than logged. */
    identityId: codeShapedId(120),
    email: z.string().trim().toLowerCase().email().max(320),
    name: z.string().trim().min(1).max(200).nullable(),
    /** In the target app's own vocabulary (`APP_ROLE_VOCABULARY`), never mapped. */
    role: appRoleSchema,
    /**
     * What kind of principal this is. A `person` is invited and claims the
     * invitation on first sign-in, as always. An `agent` never signs in, so the
     * product creates its user directly, named for the agent, and answers
     * `created`. Absent on the wire from older Admins: a person.
     */
    kind: z.enum(["person", "agent"]).default("person"),
    /**
     * An agent's accountable person (the owner Admin records), as the
     * receiving product knows them: their user id there, which Admin holds in `app_identities`. The
     * product resolves it by that id, never by an address. Sent only for an agent whose owner is
     * linked in the receiving product; absent from older Admins, and stripped by older receivers.
     */
    ownerAppUserId: codeShapedId(200).optional(),
  })
  .superRefine((body, ctx) => {
    if (!isRoleValid(body.app, body.role)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["role"], message: "role_not_in_app_vocabulary" });
    }
    if (body.ownerAppUserId !== undefined && body.kind !== "agent") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["ownerAppUserId"], message: "owner_only_for_agents" });
    }
  });

export type MemberInvitation = z.infer<typeof memberInvitationSchema>;

export const memberInvitationResultSchema = z.object({
  /**
   * `exists`: a user with this email was already there; nothing was created.
   * For an agent invitation, only ever answered when that user is itself an agent.
   * `created`: the product made the user row itself (agents only) and gives its id.
   * `conflict`: an agent invitation hit an existing person at that address;
   * nothing was created or linked. Always `externalUserId: null`.
   */
  status: z.enum(["invited", "exists", "created", "conflict"]),
  /** The product's own user id, when it has one to give. */
  externalUserId: codeShapedId(200).nullable(),
  /** Set on `exists` when that user is deactivated — Admin shows it, never reactivates. */
  deactivated: z.boolean().optional(),
}).refine((r) => r.status !== "conflict" || r.externalUserId === null, {
  // A conflict naming an id is the one answer that could still get linked.
  path: ["externalUserId"],
  message: "conflict_carries_no_user",
});

export type MemberInvitationResult = z.infer<typeof memberInvitationResultSchema>;

export interface SignedMemberInvitation {
  /** Send exactly these bytes: the signature covers them, not a re-serialisation. */
  body: string;
  headers: Record<string, string>;
}

/**
 * Parse (the schema is the clamp — a mixed-case email leaves normalised), serialise, sign.
 * Takes the schema's input, so a sender that omits `kind` sends a person.
 */
export function signMemberInvitation(
  body: z.input<typeof memberInvitationSchema>,
  secret: string,
  nowSec: number,
): SignedMemberInvitation {
  const invitation = memberInvitationSchema.parse(body);
  const raw = JSON.stringify(invitation);
  const timestamp = String(Math.floor(nowSec));
  return {
    body: raw,
    headers: {
      "content-type": "application/json",
      [TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_HEADER]: signBody(
        signedGatewayPayload(timestamp, invitation.app, MEMBER_INVITATION_PATH, raw),
        secret,
      ),
    },
  };
}

/** Closed set: these reach the sender's logs and the product's response body. */
export const MEMBER_INVITATION_ERRORS = [
  "bad_body",
  "bad_timestamp",
  "stale_request",
  "bad_signature",
  "wrong_app",
  /**
   * An agent invitation the product cannot place without its owner, who is absent or not one of its
   * people (Library files an agent in its owner's organisation). Nothing was created; once the owner
   * has an account there, sending it again works.
   */
  "owner_unknown",
] as const;

export type MemberInvitationError = (typeof MEMBER_INVITATION_ERRORS)[number];

/** The HTTP status every receiving product answers each refusal with. */
export const MEMBER_INVITATION_ERROR_STATUS: Record<MemberInvitationError, 400 | 401 | 403 | 409> = {
  bad_body: 400,
  bad_timestamp: 401,
  stale_request: 401,
  bad_signature: 401,
  wrong_app: 403,
  owner_unknown: 409,
};

export interface VerifyMemberInvitationInput {
  /** The request body exactly as it arrived. */
  raw: string;
  headers: { get(name: string): string | null };
  secret: string;
  /** The receiving product: an invitation addressed to another app is refused. */
  app: AppId;
  nowSec: number;
}

export type VerifyMemberInvitationResult =
  | { ok: true; invitation: MemberInvitation }
  | { ok: false; error: MemberInvitationError };

/**
 * Authenticate, then parse. The signature is checked over the raw bytes and the
 * receiver's own app id before the body is trusted for anything, so a body
 * claiming another app fails the signature rather than reaching `wrong_app`
 * unless it really was signed for that app with this secret.
 */
export function verifyMemberInvitation(input: VerifyMemberInvitationInput): VerifyMemberInvitationResult {
  const { raw, headers, secret, app, nowSec } = input;

  const timestamp = headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return { ok: false, error: "bad_timestamp" };
  if (Math.abs(Math.floor(nowSec) - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return { ok: false, error: "stale_request" };
  }

  const signature = headers.get(SIGNATURE_HEADER);
  if (!verifySignature(signedGatewayPayload(timestamp, app, MEMBER_INVITATION_PATH, raw), secret, signature)) {
    return { ok: false, error: "bad_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "bad_body" };
  }
  const result = memberInvitationSchema.safeParse(parsed);
  if (!result.success) return { ok: false, error: "bad_body" };
  if (result.data.app !== app) return { ok: false, error: "wrong_app" };
  return { ok: true, invitation: result.data };
}
