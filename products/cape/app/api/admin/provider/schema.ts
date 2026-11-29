import { z } from "zod/v3";

/** Stage 6 B2: what an admin pastes from Mission Control. Shape only — Telnyx and `lib/provider/telnyx/connect.ts` decide. */
export const credentialFields = {
  // Omitted: keep (or check) the saved key, which never comes back to the browser.
  apiKey: z.string().trim().min(8).max(512).optional(),
  publicKey: z.string().trim().min(1).max(200),
  accountSid: z.string().trim().toLowerCase().max(64),
};
export const connectBody = z.object(credentialFields).strict();
// Stage 6 B4: an app or connection may be left unchosen (null) and created by Cape from the resource rows.
export const saveBody = z.object({ ...credentialFields, texmlAppId: z.string().trim().min(1).max(64).nullable(), connectionId: z.string().trim().min(1).max(64).nullable() }).strict();
