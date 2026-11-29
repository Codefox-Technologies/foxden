/**
 * The keys an outsider's short secrets are kept under (design §16.3), derived from the app's secret by the
 * suite's purpose keys (`@codefox/shared/crypto/purpose-keys.ts`), one per purpose:
 *
 * - `share-code`: a verification code's keyed digest. A six-digit code has a million values, so a plain
 *   digest in a database read would be a lookup table; a keyed one is nothing without the secret.
 * - `share-mail`: what the delivery lane must send but the job queue must not hold readable: a share
 *   link's token, a code. The job carries it sealed (AES-256-GCM), and a database read yields no
 *   working link or code.
 *
 * Changing the app's secret makes a code in flight and a sealed mail not yet sent unreadable: the code
 * is asked for again, the mail is given up on and the link made again. A link's own token and a visit's
 * are plain SHA-256 digests (`sessionDigest`), as Library's sessions and frame tokens are, so they
 * survive it.
 */
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { env } from "@/lib/config/env";

type Purpose = "share-code" | "share-mail";

export const outsiderKeys = createPurposeKeys<Purpose>({ secret: () => env().APP_SECRET, servicePrefix: "codefox-library" });

/** Sealed for the job queue: only this app's secret opens it. */
export const sealForMail = (secret: string) => outsiderKeys.encryptSecret(secret, "share-mail");
export const openFromMail = (box: string) => outsiderKeys.decryptSecret(box, "share-mail");
