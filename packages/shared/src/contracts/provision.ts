/**
 * Admin asks a product to invite one person; each product owns its `users` table, so Admin never writes a row
 * there.
 * The schema trims and lower-cases the address, so no second row for `Ada@Example.com`.
 */

import { z } from "zod/v4";
import { isRoleValid } from "../auth/grants.ts";
import { appIdSchema, appRoleSchema, codeShapedId } from "./events.ts";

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
     * A `person` is invited and claims it at first sign-in. An `agent` never signs in, so the product creates its user
     * directly and answers `created`. Absent from older Admins: a person.
     */
    kind: z.enum(["person", "agent"]).default("person"),
    /**
     * An agent's accountable person, by their user id in the receiving product, never by an address. Only when that
     * owner is linked there.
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
   * `exists`: already there; for an agent, only when that user is itself an agent. `created`: the product made the
   * row (agents only). `conflict`: an agent invitation hit a person at that address; nothing was created or linked,
   * and `externalUserId` is always null.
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

/** Closed set: these reach the sender's logs and the product's response body. */
export const MEMBER_INVITATION_ERRORS = [
  "bad_body",
  /**
   * An agent's owner is absent or not one of the product's people. Nothing was created; send it again once the owner
   * has an account there.
   */
  "owner_unknown",
] as const;

export type MemberInvitationError = (typeof MEMBER_INVITATION_ERRORS)[number];

/** The HTTP status every receiving product answers each refusal with. */
export const MEMBER_INVITATION_ERROR_STATUS: Record<MemberInvitationError, 400 | 409> = {
  bad_body: 400,
  owner_unknown: 409,
};

/** What a product's receiver answers: the result, a refusal from the contract's closed list, or a response of its own. */
export type MemberInvitationReply = MemberInvitationResult | { error: MemberInvitationError } | Response;

/** The product's own step, once the invitation is authentic and addressed to it. */
export type ReceiveMemberInvitation = (invitation: MemberInvitation) => Promise<MemberInvitationReply>;

/** A product's reply to an invitation as it goes out: the contract's status for a refusal, its own response untouched. */
export function memberInvitationResponse(reply: MemberInvitationReply): Response {
  if (reply instanceof Response) return reply;
  const status = "error" in reply ? MEMBER_INVITATION_ERROR_STATUS[reply.error] : 200;
  return Response.json(reply, { status, headers: { "cache-control": "no-store" } });
}
