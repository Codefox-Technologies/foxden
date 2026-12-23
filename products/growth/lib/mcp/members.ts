import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { inviteMember, isRefused, memberRows, peopleChangeRefusalFor, setMemberLevel, withdrawInvitation } from "@/lib/access/manage";
import { openInvites } from "@/lib/auth/invite";
import { HEAD } from "@/lib/brand/head";
import { adminPeopleUrl, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { ADD, answer, CHANGE, confirmProp, DESTROY, levelOf, managersOnly, READ, refuse, roleOf, type Tool } from "./kit";

/**
 * A manager's only, and every change refused while Foxden Admin manages people. An invitation's link is a credential,
 * so no tool answers with it: `invite_member` says where a person hands the link over.
 */

const managedIn = () => {
  const admin = adminPeopleUrl();
  return admin ? { where: "Foxden Admin", url: admin } : { where: HEAD.name };
};

const LEVEL_PROP = {
  type: "string",
  enum: ["member", "manager"],
  description: "member (can use the app) or manager (can manage it: its people, company name and updates)",
};

const listMembers: Tool = {
  def: {
    name: "list_members",
    title: "List members: who uses it and who manages it",
    description:
      "List who can use the app and who manages it, as Settings, People lists them: each person and agent with their user_id, name, " +
      "email, level (manager or member), whether an agent, when they joined, and whether they are the last who can " +
      "manage, plus where people are managed (here, or Foxden Admin). For a manager. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const rows = await memberRows(getDb(), ctx.user.id);
    return answer({
      managed_in: managedIn(),
      members: rows.map((r) => ({
        user_id: r.id,
        name: r.name,
        email: r.email,
        level: levelOf(r.role),
        agent: r.agent,
        joined_at: r.joined.toISOString(),
        last_manager: r.onlyManager,
        you: r.you,
      })),
    });
  },
};

const listInvitations: Tool = {
  def: {
    name: "list_invitations",
    title: "List open invitations",
    description:
      "List the invitations not used yet, as Settings, People's Pending invitations: each with its invitation_id, the " +
      "address, the level it grants and when its link stops working, soonest first. revoke_invitation takes the id. " +
      "For a manager. Never returns a link.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const denied = managersOnly(ctx);
    if (denied) return denied;
    const open = await openInvites(getDb());
    return answer({
      managed_in: managedIn(),
      invitations: open.map((i) => ({ invitation_id: i.id, email: i.email, level: levelOf(i.role), expires_at: i.expiresAt.toISOString() })),
    });
  },
};

const inviteMemberTool: Tool = {
  def: {
    name: "invite_member",
    title: "Invite someone",
    description:
      "Invite someone by email at a level, as Settings, People's Invite someone does; an open invitation for that " +
      "address is replaced. For a manager, while members are managed here. The link is a credential and is never " +
      "returned, and nothing is emailed: a manager hands the link over from Settings, People.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string", description: "Their email address, which becomes their sign-in" },
        level: {
          type: "string",
          enum: ["member", "manager"],
          description: "member (can use the app, the default) or manager (can manage it: its people, company name and updates)",
        },
      },
      required: ["email"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    // Who may change people first, then what is asked.
    const no = peopleChangeRefusalFor(ctx.user);
    if (no) return refuse(no);
    const role = args.level === undefined ? "member" : roleOf(args.level);
    if (!role) return refuse('level must be "member" or "manager".');
    const made = await inviteMember(getDb(), ctx.user, { email: strArg(args.email), role });
    if (isRefused(made)) return refuse(made.error);
    // The token is the link's credential: it stops here, and only its id, address, level and lapse leave.
    return answer({
      invitation_id: made.id,
      email: made.email,
      level: levelOf(made.role),
      expires_at: made.expiresAt.toISOString(),
      link: {
        returned: false,
        how_they_get_in:
          `${HEAD.name} sends no email, and an invitation's link is shown only on its page. A manager makes a link to send on ` +
          "Settings, People (Invite someone, the same address: it replaces this invitation)." +
          (env().CODEFOX_AUTH_ISSUER ? " Or they sign in through Foxden Admin, and arrive at this level." : ""),
      },
    });
  },
};

const revokeInvitation: Tool = {
  def: {
    name: "revoke_invitation",
    title: "Withdraw an invitation",
    description:
      "Withdraw an open invitation, as Settings, People's Withdraw does: its link stops working. list_invitations gives " +
      "the ids. For a manager, while people are managed here. Withdrawing one already used, withdrawn or lapsed changes " +
      "nothing and says so. Returns { withdrawn }.",
    inputSchema: {
      type: "object",
      properties: {
        invitation_id: { type: "string", description: "An invitation_id from list_invitations" },
        ...confirmProp("invitation_id"),
      },
      required: ["invitation_id", "confirm"],
    },
    annotations: DESTROY,
    confirm: { arg: "invitation_id" },
  },
  handler: async (ctx, args) => {
    const id = strArg(args.invitation_id);
    // Who may change people first, then what is asked.
    const no = peopleChangeRefusalFor(ctx.user);
    if (no) return refuse(no);
    if (!id) return refuse("invitation_id is required: list_invitations gives them.");
    const done = await withdrawInvitation(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({
      invitation_id: id,
      withdrawn: done.withdrawn,
      ...(done.withdrawn ? {} : { note: "No open invitation has that id: it was used, withdrawn or lapsed already. list_invitations gives the open ones." }),
    });
  },
};

const setMemberLevelTool: Tool = {
  def: {
    name: "set_member_level",
    title: "Make someone a manager or a member",
    description:
      "Change what someone can do, as Settings, People's level menu does: member (can use the app) or manager (can " +
      "manage it). For a manager, while people are managed here. The last person who can manage cannot be moved down, " +
      "and an agent is always a member. list_members gives the user_id. Returns { user_id, level, changed }.",
    inputSchema: {
      type: "object",
      properties: {
        user_id: { type: "string", description: "A user_id from list_members" },
        level: LEVEL_PROP,
      },
      required: ["user_id", "level"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = peopleChangeRefusalFor(ctx.user);
    if (no) return refuse(no);
    const role = roleOf(args.level);
    if (!role) return refuse('level must be "member" or "manager".');
    const userId = strArg(args.user_id);
    const done = await setMemberLevel(getDb(), ctx.user, userId, role);
    if (isRefused(done)) return refuse(done.error);
    return answer({ user_id: userId, level: levelOf(done.role), changed: done.changed });
  },
};

export const memberTools: readonly Tool[] = [listMembers, listInvitations, inviteMemberTool, revokeInvitation, setMemberLevelTool];
