import twilio from "twilio";
import type { DeviceCredentials } from "@/lib/driver/types";

/** PO-4 / SP-2: an outgoing grant for our TwiML App only, no incoming grant,
 * identity = the agent session, so the join decision can bind a join token to
 * the Device it was minted for. M0 holds ONE standard key for the executor and
 * this service; the restricted executor key is M1. */
export const DEVICE_TOKEN_TTL_SECONDS = 3600;
/** A pre-flight token reaches only the Echo App, and only for the test's length. */
export const PREFLIGHT_TOKEN_TTL_SECONDS = 120;

export interface TokenConfig { accountSid: string; apiKeySid: string; apiKeySecret: string; twimlAppSid: string; preflightAppSid: string | null; edge: string | null;
  /** The account's region (`CAPE_TWILIO_REGION`). A token for any other than US1 names it (the JWT header's `twr`): "If your
   * application doesn't specify a target Region when generating an Access Token, then the Access Token will target the
   * default US1 Region" (Twilio docs, Use the Voice JavaScript SDK with a non-US Twilio Region). */
  region?: string }

export function twilioDeviceCredentials(config: TokenConfig): DeviceCredentials {
  return {
    // Stage 5e (Twilio parity): a lead's `monitor` credential reaches the console's own TwiML App, like a `call` one —
    // its identity is her monitor session, which the supervisor join binds to her join token.
    canMint: purpose => purpose === "call" || purpose === "monitor" || (purpose === "preflight" && !!config.preflightAppSid),
    mint({ agentSessionId, purpose }) {
      const preflight = purpose === "preflight";
      const { AccessToken } = twilio.jwt;
      const ttl = preflight ? PREFLIGHT_TOKEN_TTL_SECONDS : DEVICE_TOKEN_TTL_SECONDS;
      const token = new AccessToken(config.accountSid, config.apiKeySid, config.apiKeySecret, { identity: agentSessionId, ttl,
        ...(config.region && config.region !== "us1" ? { region: config.region } : {}) });
      token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: preflight ? config.preflightAppSid! : config.twimlAppSid, incomingAllow: false }));
      const jwt = token.toJwt();
      const exp = (JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()) as { exp: number }).exp;
      return { driver: "twilio", token: jwt, expiresAt: new Date(exp * 1000).toISOString(), identity: agentSessionId, ttlSeconds: ttl, edge: config.edge };
    },
  };
}
