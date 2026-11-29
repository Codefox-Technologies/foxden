import type twilio from "twilio";
import type { CountryPermissionRead } from "@/lib/driver/types";

/**
 * A Twilio account's Voice geo permissions. Twilio calls only the countries they allow and refuses any other
 * itself, whatever Settings → Calling allows: production's first +27 dial was refused 21215 ("Account not authorized to
 * call +27…") while South Africa's ordinary numbers were off on the account, and nothing in Cape said so.
 *
 *  - **Read**: `GET https://voice.twilio.com/v1/DialingPermissions/Countries/{ISO}`, its `low_risk_numbers_enabled` — the
 *    country's ordinary numbers, the only ones Cape needs (premium-rate numbers are never called, `premium_rate`). With
 *    the instance's own key pair; it never throws: a read Twilio refuses or does not answer is `unknown`, with why.
 *  - **Refusal**: the codes Twilio's geo-permissions page lists for a call they block [Voice Dialing Geographic
 *    Permissions, "Debugging"]: 21215 a call placed through the API (every leg Cape places: `participants.create`),
 *    13227 a `<Dial>`, 32205 an Elastic SIP Trunking termination. Cape names the refusal `provider_country_blocked`.
 */
type Client = ReturnType<typeof twilio>;

export const GEO_PERMISSION_CODES: ReadonlySet<number> = new Set([21215, 13227, 32205]);
/** Whether Twilio refused a request for its geo permissions (a RestException's `code`). */
export function isGeoRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && GEO_PERMISSION_CODES.has(Number((error as { code?: unknown }).code));
}

const statusOf = (error: unknown) => typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
/** Why a read failed, as a clause the screens put after "Cape couldn't check them for <country>:". */
function readFailure(error: unknown): string {
  const status = statusOf(error);
  if (status === 401 || status === 403) return "Twilio refused the server’s API key for them";
  if (status === 404) return "Twilio lists no geo permission for it";
  if (typeof status === "number" && status < 500) return `Twilio answered ${status}`;
  return "Twilio did not answer";
}

/** The account's word on one country's ordinary numbers. */
export function twilioCountryPermission(client: Client): CountryPermissionRead {
  return async country => {
    try {
      const c = await client.voice.v1.dialingPermissions.countries(country).fetch();
      return c.lowRiskNumbersEnabled ? { state: "allowed", why: null } : { state: "blocked", why: null };
    } catch (error) { return { state: "unknown", why: readFailure(error) }; }
  };
}
