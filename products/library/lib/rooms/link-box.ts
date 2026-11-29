/**
 * The secretbox a room's links are kept in so its managers can copy them again (0044; lib/rooms/links.ts):
 * the app's secret, salt `library-room-links`, as a mirror's credential is sealed. A leaf, so rooms.ts,
 * invitees.ts and links.ts can all seal without importing each other.
 */
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { env } from "@/lib/config/env";

export const roomLinkBox = createSecretbox({ secret: () => env().APP_SECRET, salt: "library-room-links" });

/** A link's token as the database keeps it, sealed. */
export const sealLink = (token: string): string => roomLinkBox.encryptSecret(token);
