/**
 * Corsac is reached with the organisation service identity's key (`CORSAC_API_KEY`), never a person's.
 * That key reaches only the templates the organisation shares there and the documents it made itself. A
 * call that names no deadline takes the gate's budget, since someone is usually waiting.
 */
import { corsacClient, type CorsacConnection } from "@codefox/shared/contracts/corsac-api.ts";
import { corsac, gateSettings } from "@/lib/config/env";

export { CorsacError, type CorsacConnection, type CorsacDocument, type CorsacIdentity } from "@codefox/shared/contracts/corsac-api.ts";

/** The connection `CORSAC_ORIGIN` and `CORSAC_API_KEY` set up, or null. */
export const connection = (): CorsacConnection | null => corsac();

export const { whoAmI, templatePage, getTemplate, instantiate, send, getDocument, voidDocument, signingUrl, downloadSigned } = corsacClient("library", {
  timeoutMs: () => gateSettings().budgetMs,
  cache: "default",
});
