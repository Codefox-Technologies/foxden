import { parsePhoneNumberFromString } from "libphonenumber-js";

/**
 * A caller's E.164 as people read it: "+27 82 555 0137", "+1 412 555 0123".
 * Formatted on the server, so no screen ships the numbering plan. Anything the
 * library cannot place is shown as stored, never guessed at.
 */
export function displayCallerNumber(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}
