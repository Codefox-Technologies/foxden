import * as users from "@/app/api/admin/users/route";
import * as invite from "@/app/api/admin/users/invite/route";
import * as user from "@/app/api/admin/users/[id]/route";
import * as reissue from "@/app/api/admin/users/[id]/invite/route";
import { invitePost, userPatch } from "@/lib/admin/users";
import { PHONE } from "@/lib/place-names";
import { DESTROY, READ, WRITE, id, tool } from "./define";

const userId = { id: { arg: "userId", describe: id("user (usr_…)", "list_users") } };

/** Settings → People: who works here, in which role. */
export const peopleTools = [
  tool({ name: "list_users", title: "List users", screen: "/admin/users", route: users, method: "GET", path: "/api/admin/users", hints: READ,
    description: `Everyone with an account in ${PHONE}: role (agent, lead, admin), active or deactivated, and invitations nobody has accepted yet.` }),
  tool({ name: "invite_user", title: "Invite a user", screen: "/admin/users", route: invite, method: "POST", path: "/api/admin/users/invite", body: invitePost, hints: WRITE,
    description: "Create an account with a one-time sign-up link, returned once as `inviteUrl` (valid 7 days). Nothing is emailed: pass the link on yourself." }),
  tool({ name: "reissue_invite", title: "New invite link", screen: "/admin/users", route: reissue, method: "POST", path: "/api/admin/users/[id]/invite", params: userId,
    hints: { ...DESTROY, idempotent: false }, confirm: "userId", description: "A new one-time link for an invitation nobody accepted; every earlier link of theirs stops working." }),
  tool({ name: "update_user", title: "Change a user's role or access", screen: "/admin/users", route: user, method: "PATCH", path: "/api/admin/users/[id]", params: userId, body: userPatch,
    hints: DESTROY, confirm: "userId",
    description: "Change someone's role (agent, lead, admin) or deactivate them (`active: false` ends their sessions; their history stays). The last manager cannot be removed. Kept in the Activity log." }),
];
