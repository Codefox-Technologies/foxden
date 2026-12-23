import { signInDoors } from "@/lib/auth/codefox";
import { profileUrl } from "./workspace";

/**
 * Whether a person's account is Foxden Admin's to show: connected, and with no Library password of theirs to change.
 * The one thing on Library's own account page that Admin cannot hold is that password.
 */
export function accountInAdmin(user: { passwordHash: string | null }): boolean {
  return profileUrl() !== null && user.passwordHash === null && signInDoors().codefox;
}
