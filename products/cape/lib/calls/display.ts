import { parsePhoneNumberFromString } from "libphonenumber-js";

/** Formatted on the server, so no screen ships the numbering plan. Anything the library cannot place is shown as stored. */
export function displayCallerNumber(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}
