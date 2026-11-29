import { createInviteStore } from "@codefox/shared/auth/invite-store";
import { generateToken, hashToken } from "@/common/crypto";
import { userInvites } from "@/db/schema";

/**
 * Fennec's `user_invites` over the suite's invitation store
 * (`@codefox/shared/auth/invite-store`). Fennec keeps its own token format
 * (`generateToken`) and its purpose-keyed digest (`hashToken(token, "invite")`),
 * so a link already emailed keeps working.
 */
export const invites = createInviteStore({
  table: userInvites,
  digest: (token) => hashToken(token, "invite"),
  newToken: generateToken,
});
