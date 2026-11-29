import "server-only";
import { isRole, MEMBERSHIP_COPY, ROLES, type Role } from "@codefox/shared/access";
import {
  INVITE_TTL_DAYS,
  inviteMember,
  listMembers,
  listPendingInvites,
  MembershipError,
  revokeInvite,
  setMemberActive,
  setMemberRole,
  type ArcticMember,
} from "./members";
import { recordActivity } from "./activity";
import { appBase } from "./deployment";
import { InvitationRefused } from "./email-domains";
import { externalDirectoryRefusal } from "./directory";
import { currentExternalDirectory } from "./directory-server";
import { peopleFromAdminRefusal, peopleManagedBy } from "./people-from-admin";
import type { McpToolset } from "./mcp-server";
import { adminRefusal, errorResult, jsonResult, type Handler } from "./mcp-kit";
import { PLAYGROUND_INVITE_REFUSAL, playgroundOn } from "./playground";

/**
 * People administration over MCP.
 *
 * It was deferred at first because "the last-admin invariant deserves its own
 * design pass before an agent can drive it". It has one, and it is not in this
 * file: `canChangeRole` / `canSetActive` in `packages/shared/src/access/` decide
 * it, and `setMemberRole` / `setMemberActive` in `./members` re-read the org
 * inside the writing transaction and throw `MembershipError` when the verdict
 * refuses. So an agent cannot reach a door the browser does not have, and
 * cannot race one either: the check and the write see the same rows by
 * construction.
 *
 * This module therefore holds no membership rules of its own. It resolves who
 * is being talked about, calls the same setter the settings page POSTs to, and
 * turns a refusal into a sentence. The four rules the settings surface holds to
 * (nothing re-implemented, admin re-read never remembered, secrets write-only,
 * images as facts) are the same four rules here — the first two literally, the
 * third in the shape noted at `invite_member`, the fourth at `memberView`.
 */

// ---- Who is asking -----------------------------------------------------------
//
// `adminRefusal` (lib/mcp-kit.ts) is the same gate the settings tools use:
// membership as the database has it RIGHT NOW, never the role snapshot baked
// into a 180-day grant.

/**
 * The refusal for a door external-directory mode closes (`lib/directory.ts`),
 * or null. Checked AFTER the admin gate, so a non-admin still gets the
 * non-admin sentence: the directory is where an admin goes, not a member.
 */
function directoryRefusal(): string | null {
  const directory = currentExternalDirectory();
  return directory ? externalDirectoryRefusal(directory) : null;
}

// While Codefox Admin manages people (`PEOPLE_MANAGED_BY=admin`,
// `lib/people-from-admin.ts`), every member write refuses with
// `peopleFromAdminRefusal`, also after the admin gate. The tools and their
// parameters stay as they are (a connected client's contract); only what a
// call answers changes. `list_members` reports `peopleManagedBy`.

/**
 * An agent has an email address; the database has an id. Every write here takes
 * `member` as either, because insisting on the id would mean every call is
 * preceded by a `list_members` the model then has to quote back correctly — and
 * a model that guesses an opaque id is a model that edits the wrong row.
 *
 * The id is matched first and exactly: an id cannot collide with an address, so
 * there is no ambiguity to resolve between the two. Email match is
 * case-insensitive — addresses are stored lowercased on the way in, but a
 * caller types them however they were written down.
 */
async function resolveMember(
  orgId: string,
  member: unknown,
): Promise<{ ok: true; member: ArcticMember } | { ok: false; error: string }> {
  if (typeof member !== "string" || !member.trim()) {
    return {
      ok: false,
      error: "Send `member` as the person's email address or their id (list_members gives both).",
    };
  }
  const wanted = member.trim();
  const members = await listMembers(orgId);
  const byId = members.find((m) => m.id === wanted);
  if (byId) return { ok: true, member: byId };

  const lowered = wanted.toLowerCase();
  const byEmail = members.filter((m) => m.email.toLowerCase() === lowered);
  if (byEmail.length === 1) return { ok: true, member: byEmail[0]! };
  if (byEmail.length > 1) {
    // Not reachable through the product's own sign-in, which provisions one row
    // per address per org. A hand-written row or an import could still produce
    // it, and silently editing the first match is the worst available answer.
    return {
      ok: false,
      error: `More than one member has the address ${wanted}. Use the member's id from list_members.`,
    };
  }

  // An invitation is a fact about an address, not about a person who can sign
  // in, so it has no role to change yet. Say which of the two this is rather
  // than reporting the address as unknown.
  const invited = (await listPendingInvites(orgId)).some((i) => i.email.toLowerCase() === lowered);
  if (invited) {
    return {
      ok: false,
      error:
        `${wanted} has been invited but has not signed in yet, so there is no account ` +
        "to change. An invitation decides the role: revoke it (revoke_invitation) and invite them " +
        "again (invite_member) with the role you want.",
    };
  }
  return {
    ok: false,
    error:
      `Nobody in this organization matches ${wanted.slice(0, 120)}. list_members shows every member ` +
      "with their id and email; invite_member adds someone new.",
  };
}

/** A membership refusal as the sentence a person reads. */
function membershipRefusal(e: MembershipError, subject: string): string {
  if (e.reason === "last-admin") {
    return (
      `${MEMBERSHIP_COPY.lastAdmin} Promote another member with set_member_role (role "admin"), ` +
      "then retry this."
    );
  }
  if (e.reason === "not-found") {
    return `${subject} is no longer a member of this organization. list_members shows the current members.`;
  }
  if (e.reason === "agent-admin") {
    return `${subject} is an agent, and an agent is always a member: it cannot be made a manager. Nothing was changed.`;
  }
  return e.message;
}

/**
 * What a member IS, for a reader.
 *
 * `image` is dropped: an avatar is up to a screenful of base64 and no reader
 * needs it, the same reason `get_settings` reports a logo as "a 41 KB PNG"
 * rather than as bytes.
 */
function memberView(m: ArcticMember) {
  return {
    id: m.id,
    email: m.email,
    name: m.name,
    role: m.role,
    status: m.status,
    createdAt: m.createdAt,
    lastLogin: m.lastLogin,
  };
}

const listMembersTool: Handler = async (ctx) => {
  const refusal = await adminRefusal(ctx, "read the organization's members");
  if (refusal) return errorResult(refusal);

  const members = await listMembers(ctx.orgId);
  const activeAdmins = members.filter((m) => m.role === "admin" && m.status === "active");
  return jsonResult({
    members: members.map(memberView),
    invites: await listPendingInvites(ctx.orgId),
    you: ctx.userId,
    // The one fact every write below can be refused for, stated up front so a
    // caller can see the refusal coming instead of discovering it.
    onlyAdmin: activeAdmins.length === 1 ? activeAdmins[0]!.id : null,
    inviteTtlDays: INVITE_TTL_DAYS,
    // `admin`: Codefox Admin decides who is in and their role, and every write below refuses.
    peopleManagedBy: peopleManagedBy(),
  });
};

const inviteMemberTool: Handler = async (ctx, args) => {
  const refusal =
    (await adminRefusal(ctx, "invite people")) ??
    // The playground (lib/playground.ts): a workspace is one person's own.
    (playgroundOn() ? PLAYGROUND_INVITE_REFUSAL : null) ??
    peopleFromAdminRefusal() ??
    directoryRefusal();
  if (refusal) return errorResult(refusal);

  const email = typeof args.email === "string" ? args.email.trim() : "";
  if (!email.includes("@")) {
    return errorResult("Send `email` as the full address to invite (it must contain @). Nothing was created.");
  }
  if (args.role !== undefined && !isRole(args.role)) {
    return errorResult(`Unknown role. Send one of: ${ROLES.join(", ")} (or omit it for member). Nothing was created.`);
  }
  const role: Role = isRole(args.role) ? args.role : "member";

  try {
    const { invite, token } = await inviteMember({
      orgId: ctx.orgId,
      email,
      role,
      invitedBy: ctx.userId,
    });
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "invite.created", subjectType: "invite", subjectId: invite.id });
    const base = appBase();
    return jsonResult({
      invite,
      // The raw token, exactly once, exactly as the People panel receives it.
      // This is not the "secrets are write-only" rule being bent: that rule is
      // about reading a value the install has STORED, and only this token's
      // digest is stored, so no later read can return it. This is the output of
      // the write the caller just authorized — and since the install sends no
      // invitation mail, the link IS the deliverable. Withholding it would
      // leave the caller holding an invitation nobody can accept.
      token,
      link: base ? `${base}/signin?invite=${token}` : null,
      note: base
        ? `Send this link to ${invite.email}. It works once and expires in ${INVITE_TTL_DAYS} days.`
        : "This install has no public URL configured (APP_URL / PUBLIC_BASE_URL), so the link " +
          "cannot be built here. Append ?invite=<token> to this install's sign-in page.",
    });
  } catch (e) {
    if (e instanceof MembershipError) return errorResult(membershipRefusal(e, email));
    if (e instanceof InvitationRefused) return errorResult(`${e.message} Nothing was created.`);
    return errorResult(e instanceof Error ? e.message : "Could not create the invitation.");
  }
};

const revokeInvitationTool: Handler = async (ctx, args) => {
  const refusal = (await adminRefusal(ctx, "revoke invitations")) ?? peopleFromAdminRefusal() ?? directoryRefusal();
  if (refusal) return errorResult(refusal);

  const wanted = typeof args.invite === "string" ? args.invite.trim() : "";
  if (!wanted) {
    return errorResult(
      "Send `invite` as the invitation id or the invited email address (list_members → invites lists both)."
    );
  }

  // Resolved against THIS org's live invitations, so an id from another org
  // finds nothing here rather than reaching `revokeInvite` at all.
  const pending = await listPendingInvites(ctx.orgId);
  const lowered = wanted.toLowerCase();
  const match =
    pending.find((i) => i.id === wanted) ?? pending.find((i) => i.email.toLowerCase() === lowered);
  if (!match) {
    return errorResult(
      `No live invitation in this organization matches ${wanted.slice(0, 120)}. It may already have ` +
        "been accepted (the person is then in list_members → members; use set_member_active for " +
        "them), revoked or expired. list_members → invites shows the live ones."
    );
  }

  await revokeInvite(ctx.orgId, match.id);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "invite.revoked", subjectType: "invite", subjectId: match.id });
  return jsonResult({ revoked: { id: match.id, email: match.email, role: match.role } });
};

const setRoleTool: Handler = async (ctx, args) => {
  const refusal = (await adminRefusal(ctx, "change a member's role")) ?? peopleFromAdminRefusal();
  if (refusal) return errorResult(refusal);

  if (!isRole(args.role)) return errorResult(`Send \`role\` as one of: ${ROLES.join(", ")}.`);
  const found = await resolveMember(ctx.orgId, args.member);
  if (!found.ok) return errorResult(found.error);

  try {
    // No self-demotion guard here on purpose: `canChangeRole` allows an admin
    // with a colleague admin to hand in their own badge, and refuses it when
    // they are the last one. A second rule in this file is exactly the
    // re-implementation this surface exists to avoid.
    const member = await setMemberRole(ctx.orgId, found.member.id, args.role);
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "member.role_changed", subjectType: "user", subjectId: member.id });
    return jsonResult({ member: memberView(member), self: member.id === ctx.userId });
  } catch (e) {
    if (e instanceof MembershipError) return errorResult(membershipRefusal(e, found.member.email));
    return errorResult(e instanceof Error ? e.message : "Could not change the role.");
  }
};

const setActiveTool: Handler = async (ctx, args) => {
  const refusal =
    (await adminRefusal(ctx, "deactivate or reactivate a member")) ?? peopleFromAdminRefusal() ?? directoryRefusal();
  if (refusal) return errorResult(refusal);

  if (typeof args.active !== "boolean") {
    return errorResult("Send `active` as true (reactivate) or false (deactivate).");
  }
  const found = await resolveMember(ctx.orgId, args.member);
  if (!found.ok) return errorResult(found.error);

  try {
    const member = await setMemberActive(ctx.orgId, found.member.id, args.active);
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: args.active ? "member.reactivated" : "member.deactivated", subjectType: "user", subjectId: member.id });
    return jsonResult({
      member: memberView(member),
      self: member.id === ctx.userId,
      // Said plainly because it is the half of "deactivate" people get wrong:
      // it is a soft switch, and everything they made is still there.
      note: args.active
        ? undefined
        : MEMBERSHIP_COPY.deactivateConfirm,
    });
  } catch (e) {
    if (e instanceof MembershipError) return errorResult(membershipRefusal(e, found.member.email));
    return errorResult(e instanceof Error ? e.message : "Could not change the account status.");
  }
};

const MEMBER_ARG = {
  type: "string",
  description: "The member's email address, or their id from list_members.",
} as const;

export const membersToolset: McpToolset = [
  {
    def: {
      name: "list_members",
      title: "List members",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        `List who can sign in to this organization and what they can do: every member with ` +
        "their role, account status, join date and last sign-in, plus the invitations still " +
        "waiting to be accepted. Organization managers only. Also reports `onlyAdmin`: the member " +
        "who cannot be demoted or deactivated, when the organization is down to a single manager.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listMembersTool,
  },
  {
    def: {
      name: "invite_member",
      title: "Invite a member",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        `Invite an email address to this organization, as a member or as a manager. ` +
        "Organization managers only. Returns a one-time sign-in link to send them: this install " +
        "does not mail invitations, so passing the link on is the caller's job. The link works " +
        `once and expires in ${INVITE_TTL_DAYS} days. Inviting an address that already has a live ` +
        "invitation replaces it, which is how you re-send one. An invitation decides the role an " +
        "account gets on first sign-in; it does not create the account.",
      inputSchema: {
        type: "object",
        properties: {
          email: { type: "string", description: "Address to invite." },
          role: {
            type: "string",
            enum: [...ROLES],
            description: "Role they get on first sign-in. Defaults to member.",
          },
        },
        required: ["email"],
      },
    },
    handler: inviteMemberTool,
  },
  {
    def: {
      name: "revoke_invitation",
      title: "Revoke an invitation",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      confirm: { arg: "invite" },
      description:
        "Withdraw an invitation that has not been accepted yet, by its id or by the invited " +
        "address. Organization managers only. It has no effect on somebody who has already signed " +
        "in: use set_member_active for them.",
      inputSchema: {
        type: "object",
        properties: {
          invite: {
            type: "string",
            description: "Invitation id from list_members, or the invited email address.",
          },
        },
        required: ["invite"],
      },
    },
    handler: revokeInvitationTool,
  },
  {
    def: {
      name: "set_member_role",
      title: "Set a member's role",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      confirm: { arg: "member" },
      description:
        "Promote a member to manager, or demote a manager to member. Organization managers only. " +
        "Refused when it would leave the organization with no active manager: promote somebody " +
        "else first. You may demote yourself as long as another manager remains. Somebody who has " +
        "only been invited has no account yet; re-invite them to change the role they will get.",
      inputSchema: {
        type: "object",
        properties: {
          member: MEMBER_ARG,
          role: { type: "string", enum: [...ROLES], description: "The role they should have." },
        },
        required: ["member", "role"],
      },
    },
    handler: setRoleTool,
  },
  {
    def: {
      name: "set_member_active",
      title: "Deactivate or reactivate a member",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      confirm: { arg: "member" },
      description:
        "Switch a member's account off, or back on. Organization managers only. Deactivating signs " +
        "them out everywhere and stops them signing back in; it deletes nothing, and their " +
        "meetings, transcripts and calendar connection are untouched. Refused when it would " +
        "leave the organization with no active manager.",
      inputSchema: {
        type: "object",
        properties: {
          member: MEMBER_ARG,
          active: { type: "boolean", description: "true reactivates, false deactivates." },
        },
        required: ["member", "active"],
      },
    },
    handler: setActiveTool,
  },
];
