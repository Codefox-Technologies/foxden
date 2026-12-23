/**
 * `share-code` is a keyed digest, since a plain digest of a six-digit code would be a lookup table.
 * `share-mail` seals what the job queue must not hold readable. Changing the app's secret makes a code in
 * flight and an unsent sealed mail unreadable.
 */
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { env } from "@/lib/config/env";

type Purpose = "share-code" | "share-mail";

export const outsiderKeys = createPurposeKeys<Purpose>({ secret: () => env().APP_SECRET, servicePrefix: "codefox-library" });

/** Sealed for the job queue: only this app's secret opens it. */
export const sealForMail = (secret: string) => outsiderKeys.encryptSecret(secret, "share-mail");
export const openFromMail = (box: string) => outsiderKeys.decryptSecret(box, "share-mail");
