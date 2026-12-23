import { createInviteStore } from "@codefox/shared/auth/invite-store";
import { generateToken, hashToken } from "@/common/crypto";
import { userInvites } from "@/db/schema";

/** Fennec keeps its own token format and its purpose-keyed digest, so a link already emailed keeps working. */
export const invites = createInviteStore({
  table: userInvites,
  digest: (token) => hashToken(token, "invite"),
  newToken: generateToken,
});
