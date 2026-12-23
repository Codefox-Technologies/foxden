import { z } from "zod/v3";

/** Shape only: Telnyx and `lib/provider/telnyx/connect.ts` decide. */
const credentialFields = {
  // Omitted: keep (or check) the saved key, which never comes back to the browser.
  apiKey: z.string().trim().min(8).max(512).optional(),
  publicKey: z.string().trim().min(1).max(200),
  accountSid: z.string().trim().toLowerCase().max(64).optional(),
};
export const connectBody = z.object(credentialFields).strict();
// An app or connection may be left unchosen (null) and created by Cape from the resource rows.
export const saveBody = z.object({ ...credentialFields, texmlAppId: z.string().trim().min(1).max(64).nullable().optional(), connectionId: z.string().trim().min(1).max(64).nullable().optional() }).strict();

export const switchBody = z.object({
  to: z.enum(["twilio", "telnyx"]).describe("Provider that should take calls after the switch."),
  recover: z.boolean().optional().describe("Return to the previous provider after a stalled change."),
  revision: z.string().regex(/^[a-f0-9]{64}$/).describe("Revision of the accounts and numbers shown by get_provider_switch."),
}).strict();
