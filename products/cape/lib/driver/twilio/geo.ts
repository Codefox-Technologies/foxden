import type twilio from "twilio";
import type { CountryPermissionRead } from "@/lib/driver/types";

/**
 * Twilio refuses any country the account's Voice geo permissions do not allow, whatever Settings → Calling says.
 * `low_risk_numbers_enabled` is the country's ordinary numbers, the only ones Cape needs. The read never throws: one
 * Twilio refuses or does not answer is `unknown`, with why. Refusal codes: 21215 a call placed through the API, 13227
 * a `<Dial>`, 32205 an Elastic SIP Trunking termination.
 */
type Client = ReturnType<typeof twilio>;

const GEO_PERMISSION_CODES: ReadonlySet<number> = new Set([21215, 13227, 32205]);
export function isGeoRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && GEO_PERMISSION_CODES.has(Number((error as { code?: unknown }).code));
}

const statusOf = (error: unknown) => typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
function readFailure(error: unknown): string {
  const status = statusOf(error);
  if (status === 401 || status === 403) return "Twilio refused the server’s API key for them";
  if (status === 404) return "Twilio lists no geo permission for it";
  if (typeof status === "number" && status < 500) return `Twilio answered ${status}`;
  return "Twilio did not answer";
}

export function twilioCountryPermission(client: Client): CountryPermissionRead {
  return async country => {
    try {
      const c = await client.voice.v1.dialingPermissions.countries(country).fetch();
      return c.lowRiskNumbersEnabled ? { state: "allowed", why: null } : { state: "blocked", why: null };
    } catch (error) { return { state: "unknown", why: readFailure(error) }; }
  };
}
