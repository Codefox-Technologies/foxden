import type { VerifiedDelivery } from "@/lib/driver/types";
import { env, sharedBaseUrl, twilioCredentials } from "@/lib/config/env";
import { readWebhookBody } from "@/lib/driver/request-body";
import { signedUrl, verificationEvidence, verifyTwilioSignature } from "./signature";

/**
 * Shared verification only: instruction checkpoints and asynchronous event normalization keep their own
 * persistence/disposition/control paths.
 */
export async function verifyWebhook(req: Request): Promise<(VerifiedDelivery & { credentials: ReturnType<typeof twilioCredentials> }) | null> {
  const receivedAt = new Date(), config = env(), credentials = twilioCredentials(config);
  const rawBody = await readWebhookBody(req);
  if (!rawBody) return null;
  const url = new URL(req.url), hasQuery = req.url.includes("?");
  const query = hasQuery ? req.url.slice(req.url.indexOf("?") + 1) : "";
  const verifiedUrl = signedUrl(config.BASE_URL, url.pathname, query, hasQuery);
  const contentType = req.headers.get("content-type"), form = (contentType ?? "").split(";")[0].trim() === "application/x-www-form-urlencoded";
  const text = new TextDecoder().decode(rawBody), params = form ? new URLSearchParams(text) : null;
  const result = credentials ? verifyTwilioSignature({ baseUrl: config.BASE_URL, sharedBaseUrl: sharedBaseUrl(config), path: url.pathname, query, hasQuery,
    signature: req.headers.get("x-twilio-signature"), authTokens: { current: credentials.authToken },
    params: params ?? undefined, jsonBody: form ? undefined : text }) : { valid: false as const, reason: "no_credentials" as const };
  return { receivedAt, rawBody, contentType, params, url: verifiedUrl, result, credentials, scope: credentials?.accountSid ?? null,
    evidence: verificationEvidence(result, verifiedUrl, form ? "form" : "bodySHA256", credentials ? { current: credentials.authToken } : undefined) };
}
