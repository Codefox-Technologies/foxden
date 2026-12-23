/** Client-safe: no server imports. */
import { PHONE } from "@/lib/place-names";

export const RULE_WORDS: Record<string, string> = {
  invalid_number: "That isn’t a phone number that can be called. Check the digits, or type it with its country code (+44…).",
  country_not_allowed: "Calls to that country are switched off. Ask a manager to allow it in Settings → Calling rules.",
  premium_rate: `That’s a premium-rate number, and ${PHONE} never calls those. Ask the person for another number.`,
  special_rate: "That’s a special-rate number (shared cost or similar). Ask a manager to allow those in Settings → Calling rules.",
  own_number: "That’s one of your own team’s numbers. Check the number you typed.",
  caller_id_not_ours: "There’s no number to call from. Ask a manager to add one in Settings → Numbers.",
  no_line: "There’s no number to call from. Ask a manager to add one in Settings → Numbers.",
  suppressed: "This number is on the do-not-call list. If they asked to be called again, a manager can take it off in Settings → Calling rules, Do not call.",
  outside_window: "It’s outside your opening hours, and this call only goes out inside them. Try again when you’re open.",
  no_line_hours: "No opening hours are saved, so this call can’t go out yet. Ask a manager to save them in Settings → Opening hours.",
  no_recent_contact: "They haven’t called you in the last 30 days, so you can’t be returning their call. Choose another reason for the call.",
  not_a_customer: "This number isn’t a known customer. Choose another reason for the call, or ask a manager to record them as a customer.",
  // `sales_not_za` is the same rule's name on older rows.
  sales_not_home: "Sales calls only go to numbers in your home country. If this isn’t a sales call, choose another reason for the call.",
  sales_not_za: "Sales calls could only go to South African numbers.",
  sales_holidays_unknown: "This year’s South African public holidays aren’t loaded, so sales calls to South Africa are paused. Ask a manager to load them.",
  outside_sales_hours: "Sales calls to South Africa are allowed only Monday to Friday 08:00 to 20:00 and Saturday 09:00 to 13:00, never on Sundays or public holidays. Try again then.",
  sales_last_minutes: "Sales calls stop 5 minutes before the sales hours end. Try again in the next sales hours.",
  purpose_not_enabled: "Your team can’t make this kind of call. Choose another reason for the call, or ask a manager to allow it in Settings → Calling rules.",
  consent_refused: "This person said no to sales calls. You can still call them for another reason.",
  no_consent: "There’s no record that this person agreed to sales calls. Ask them on a call first, and save their answer.",
  registry_not_cleared: "This customer’s number hasn’t been checked against the national opt-out register yet. Call them for another reason, or wait until it’s checked.",
  concurrency: "All your outgoing calls are in use right now. Try again in a moment.",
  daily_limit: "Today’s limit on outgoing calls is reached. Ask a manager to raise it in Settings → Calling rules.",
  budget: "Not enough of today’s call budget is left for this call. Ask a manager to raise it in Settings → Calling rules.",
  budget_unpriced: "What a call to this number costs isn’t known, so the price of the longest possible call is set aside, and that is more than the whole daily limit. Ask a manager to raise the daily limit, or to turn off the daily budget, in Settings → Calling rules.",
  budget_over_cap: "This one call could cost more than the whole daily limit at its longest, so it won’t be placed. Ask a manager to raise the daily limit, or to turn off the daily budget, in Settings → Calling rules.",
  leg_slots: "Every outgoing line is in use right now. Try again in a moment.",
  rate_unavailable: "The price of a call to that country isn’t known yet. Try again in a minute.",
  outside_campaign_hours: "This campaign calls South African numbers only Monday to Friday 08:00 to 20:00 and Saturday 09:00 to 13:00, never on Sundays or public holidays. Try again then.",
  campaign_holidays_unknown: "This year’s public holidays aren’t loaded, so this campaign is paused. Ask a manager to load them.",
  campaign_not_active: "This campaign isn’t running (it’s paused, a draft or archived). Ask a manager to start it.",
  lead_closed: "This person is finished on this campaign. Move on to the next person.",
  lead_held: "This person won’t be called again until someone checks their last call. Ask your team lead to release them.",
  not_yet_eligible: "This person isn’t due another call yet. Try them again later.",
  in_progress: "Another call to this person may still be going on. Wait a moment and try again.",
  lifetime_cap: "This person has had every call this campaign allows. Move on to the next person.",
  daily_cap: "This person has had every call this campaign allows today. Try them again tomorrow.",
  rolling_cap: "This person has had every call this campaign allows in 24 hours. Try them again later.",
  abandon_lockout: "This person answered a call in the last 72 hours and nobody was there, so the wait before the next call is 72 hours. Try them after that.",
  no_caller_id: "This list has no number to call from. Ask a manager to set one on the list, under Call lists.",
  outside_callee_hours: "It’s outside calling hours where this person is (Monday to Friday 08:00 to 20:00, Saturday 09:00 to 13:00, their time). Try again then.",
  // Fennec's do-not-call is checked before every dial of a linked client.
  fennec_unchecked: "This number couldn’t be checked against the do-not-call list in Customers. Try again in a moment.",
  // 0107: a row Growth's outreach fed, asked about just before every dial.
  growth_unchecked: "It couldn’t be checked with Outreach that this person is still in their sequence. Try again in a moment.",
  growth_stopped: "This person stopped in outreach (they replied, asked to stop, or were taken out), so they aren’t called. Move on to the next person.",
  provider_country_blocked: "Your phone provider doesn’t allow calls to that country yet. Ask a manager to switch it on in the provider’s own settings.",
};

export function countryName(code: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code; } catch { return code; }
}

export function inCountry(code: string): string {
  const name = countryName(code);
  return /^(United |Netherlands$|Philippines$|Bahamas$|Gambia$|Maldives$)|(Republic|Islands|Emirates)$/.test(name) ? `the ${name}` : name;
}

export function homeRuleWords(reason: string, home: string | null | undefined): string | undefined {
  if (!home) return RULE_WORDS[reason];
  if (reason === "sales_not_home") return `Sales calls only go to numbers in ${inCountry(home)}. If this isn’t a sales call, choose another reason for the call.`;
  if (reason === "invalid_number") return `That isn’t a phone number that can be called. Type it as you’d dial it in ${inCountry(home)}, or with its country code.`;
  return RULE_WORDS[reason];
}
export const typedNumberHint = (home: string | null | undefined) =>
  `As you’d dial it in ${home ? inCountry(home) : "the home country"}, or with its country code.`;
/** The one sentence that says Cape knows no marketing-hours law but South Africa's. */
export const NO_LOCAL_SALES_HOURS = `${PHONE} knows no other country’s rules on sales hours: a sales call there keeps to your opening hours, and to 08:00 to 20:00 on weekdays and 09:00 to 13:00 on Saturdays where the person is.`;
export function countryList(codes: string[]): string {
  const names = codes.map(countryName);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Twilio refuses a country its Voice geo permissions do not allow (error 21215), whatever Settings → Calling allows.
 * This is the link from Twilio's docs, which opens on whichever console the account uses.
 */
export const TWILIO_GEO_PERMISSIONS_URL = "https://www.twilio.com/console/voice/settings/geo-permissions";
export function geoPermissionsFix(codes: string[]): string {
  return `In the Twilio Console, open Voice → Settings → Geo permissions (${TWILIO_GEO_PERMISSIONS_URL}), tick ${codes.length ? countryList(codes) : "the country"} and save. Only ordinary (“low-risk”) numbers need to be on.`;
}
/** The country is blank when the number has none. Undefined: not that refusal. */
export function blockedCountryOf(detail: string | null | undefined): string | null | undefined {
  const m = detail ? /^provider_country_blocked(?::([A-Z]{2})?)?$/.exec(detail) : null;
  return m ? m[1] ?? null : undefined;
}
export function countryBlockedWords(country: string | null): string {
  return country ? `Your phone provider doesn’t allow calls to ${countryName(country)} yet. Ask a manager to switch it on in the provider’s own settings.`
    : RULE_WORDS.provider_country_blocked;
}

export const RULE_FIXES: Record<string, string> = {
  outbound_off: "Outgoing calls are switched off for this whole install. Whoever runs the server switches them on in the server’s settings; Settings → Calling rules shows how.",
  country_not_allowed: "Tick the country in Settings → Calling rules, under Who can your team call?",
  special_rate: "Switch on special-rate numbers in Settings → Calling rules, under Who can your team call?",
  caller_id_not_ours: "Add a number for this client in Settings → Numbers.",
  no_line: "Add a number for this client in Settings → Numbers.",
  purpose_not_enabled: "Allow this reason for the call for the role in Settings → Calling rules, under What kinds of call may each role make?, or switch on Agents can call any number there.",
  no_line_hours: "Save the opening hours in Settings → Opening hours, or switch on Agents can call any number in Settings → Calling rules: calls agents make themselves then need no hours.",
  outside_window: "This call goes out only inside the opening hours (Settings → Opening hours). Switch on Agents can call any number in Settings → Calling rules to let agents call at any time.",
  no_recent_contact: "Switch on Agents can call any number in Settings → Calling rules, so agents can call without proving a reason.",
  not_a_customer: "Add them as an existing customer in Settings → Calling rules, under Customers and consent, or switch on Agents can call any number there.",
  no_consent: "Record their agreement on a call, or, on Codefox’s own install where it is allowed, switch on Sales calls to other businesses in Settings → Calling rules, under Sales calls, for its own client.",
  concurrency: "Raise this client’s calls at once in Settings → Calling rules, under Spending limits.",
  daily_limit: "Raise this client’s calls a day in Settings → Calling rules, under Spending limits.",
  budget: "In Settings → Calling rules, under Spending limits, raise this client’s daily budget or the limit for all calls together, or shorten the longest call: each call sets aside its longest length at its price. Spending limits shows what a call sets aside.",
  budget_unpriced: `This call alone sets aside more than the whole daily limit: ${PHONE} has no price for the number, so it takes the dearest rate for the longest call. In Settings → Calling rules, under Spending limits, raise this client’s daily budget or the limit for all calls together, shorten the longest call, or turn off Daily budget so no call is refused for what it costs.`,
  budget_over_cap: "This call alone sets aside more than the whole daily limit: its longest length at its price. In Settings → Calling rules, under Spending limits, raise this client’s daily budget or the limit for all calls together, shorten the longest call, or turn off Daily budget so no call is refused for what it costs.",
  leg_slots: "Every outgoing line is in use. A client’s calls at once are set in Settings → Calling rules; on Telnyx the provider has its own number of calls at once too (on the same page, under Telnyx limits).",
  rate_unavailable: `${PHONE} reads each allowed country’s prices from your provider within a minute of it being allowed. If this keeps happening, the engine’s log says why (“termination rate look-up … failed”).`,
  no_caller_id: "Set a number to call from on the list, under Call lists.",
};
export function adminFix(code: string, detail?: string | null): string | null {
  const inDetail = blockedCountryOf(detail), blocked = inDetail !== undefined ? inDetail : blockedCountryOf(code);
  if (blocked !== undefined) return geoPermissionsFix(blocked ? [blocked] : []);
  return (detail && RULE_FIXES[detail]) || RULE_FIXES[code] || null;
}

export const PURPOSE_WORDS: Record<string, string> = { reply: "Calling someone back", service: "Call to an existing customer", sales: "Sales call", "consent-request": "Asking permission to call" };

/** Quotes have six decimal places, daily limits have two. Never suggest a
 * whole-cent limit below the amount Cape needs to reserve. */
export function dailyCapFor(quote: number): number {
  return Math.ceil(Math.round(quote * 1_000_000) / 10_000) / 100;
}
