/**
 * The lawful-call admission's rules in plain words (plan 03 P3: "every refusal names its rule"). One list for every
 * screen that says why a call was or was not dialled — the dial pad, the result card, a call back's row and Call
 * detail's admission log — so the agent and the lead read the same sentence for the same rule. Client-safe: no
 * server imports. Keyed by `AdmissionReason` (`lib/outbound/admission.ts`); `no_line` is the dial decision's own.
 */
export const RULE_WORDS: Record<string, string> = {
  invalid_number: "That isn’t a number we can dial. Type it with its country code, or as a number in the home country (Settings → Calling).",
  country_not_allowed: "Calls to that country aren’t allowed. A manager sets the countries in Settings → Calling.",
  // 0081: what calling the number costs by its kind.
  premium_rate: "That’s a premium-rate number. Cape never calls those.",
  special_rate: "That’s a special-rate number (shared-cost or similar). A manager can allow those in Settings → Calling.",
  own_number: "That’s one of our own numbers.",
  caller_id_not_ours: "There’s no line to call from.", no_line: "There’s no line to call from.",
  suppressed: "That number is on the do-not-call list.",
  outside_window: "The line is outside its business hours.",
  no_line_hours: "This line has no business hours set. A manager sets them in Settings → Hours.",
  no_recent_contact: "No call from this number in the last 30 days. Choose Service or Sales.",
  not_a_customer: "Not a known customer. Record them as a customer, or choose Sales.",
  // 0100: `homeRuleWords` names the home country where the screen knows it. `sales_not_za` is the same rule's name on older rows.
  sales_not_home: "Sales calls can only go to numbers in the home country (Settings → Calling).",
  sales_not_za: "Sales calls could only go to South African numbers.",
  sales_holidays_unknown: "This year’s South African public holidays aren’t loaded, so sales calls to South Africa are paused.",
  outside_sales_hours: "Sales calls to South Africa are only allowed Monday to Friday 08:00–20:00 and Saturday 09:00–13:00, never on Sundays or public holidays.",
  sales_last_minutes: "Sales calls stop 5 minutes before the calling window closes.",
  purpose_not_enabled: "Your team can’t make that kind of call. A manager sets this in Settings → Calling.",
  consent_refused: "This person said no to sales calls.",
  no_consent: "There’s no record that this person agreed to sales calls.",
  registry_not_cleared: "This existing customer’s number isn’t cleared against the national opt-out registry yet.",
  concurrency: "This client’s outbound calls are all in use (its live-call limit, in Settings → Calling). Try again in a moment.",
  daily_limit: "Today’s outbound call limit is reached.",
  // Plan 03 P4, the cost ledger: the day's budget, and a line slot (outbound and outside-number transfers together).
  budget: "Not enough of today’s call budget is left for this call. A manager can see the budget in Settings → Calling.",
  leg_slots: "Every line out is in use right now. Try again in a moment.",
  // tw-parity review I2: a country Cape has no price for, and the phone provider's price list couldn't be read.
  rate_unavailable: "Cape couldn’t find out what a call to that country costs, so it wasn’t dialled. Try again in a moment.",
  // Plan 03 P7, a campaign's own rules.
  outside_campaign_hours: "This campaign calls South African numbers only Monday to Friday 08:00–20:00 and Saturday 09:00–13:00, never on Sundays or public holidays.",
  campaign_holidays_unknown: "This year’s public holidays aren’t loaded, so this campaign’s calls are paused.",
  campaign_not_active: "This campaign isn’t running (it is paused, a draft or archived).",
  lead_closed: "This lead is finished on this campaign.",
  lead_held: "Cape won’t call this lead again until someone checks its last call and releases it.",
  not_yet_eligible: "This lead isn’t due to be called again yet (the campaign’s retry rules).",
  in_progress: "Another call to this person may still be in progress.",
  lifetime_cap: "This lead has had all the calls the campaign allows.",
  daily_cap: "This person has had all the calls the campaign allows today.",
  rolling_cap: "This person has had all the calls the campaign allows in 24 hours.",
  // 8b-1 review fixes: an answer that found nobody waits 72 hours; a campaign never borrows another client's line.
  abandon_lockout: "This person answered a call in the last 72 hours and found nobody there, so Cape won’t call them again yet.",
  no_caller_id: "This campaign has no caller ID for this client. A manager needs to set a caller ID on the campaign.",
  // Review F4 C1: Fennec's do-not-call is checked before every dial of a linked client.
  outside_callee_hours: "It’s outside calling hours where this person is (Monday to Friday 08:00–20:00, Saturday 09:00–13:00, their time).",
  fennec_unchecked: "Cape couldn’t check this number against Fennec’s do-not-call list, so it wasn’t dialled. Try again in a moment.",
  provider_country_blocked: "The phone provider doesn’t let this account call that country yet. A manager switches it on in the provider’s own settings.",
};

/** A country's name in English ("United Kingdom"), its code where there is none. */
export function countryName(code: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code; } catch { return code; }
}

/** A country's name as a sentence says it after "in": "South Africa", "the United Kingdom", "the Netherlands". */
export function inCountry(code: string): string {
  const name = countryName(code);
  return /^(United |Netherlands$|Philippines$|Bahamas$|Gambia$|Maldives$)|(Republic|Islands|Emirates)$/.test(name) ? `the ${name}` : name;
}

/** 0100: the rules whose words name the home country, where the screen knows it (`/api/agent/lines`' `homeCountry`). */
export function homeRuleWords(reason: string, home: string | null | undefined): string | undefined {
  if (!home) return RULE_WORDS[reason];
  if (reason === "sales_not_home") return `Sales calls can only go to numbers in ${inCountry(home)}.`;
  if (reason === "invalid_number") return `That isn’t a number we can dial. Type it with its country code, or as a number in ${inCountry(home)}.`;
  return RULE_WORDS[reason];
}
/** 0100: the hint under a field a number is typed in, naming the country a number without its country code is read in. */
export const typedNumberHint = (home: string | null | undefined) =>
  `As you’d dial it in ${home ? inCountry(home) : "the home country"}, or with its country code.`;
/** 0100: the one sentence that says Cape knows no marketing-hours law but South Africa's. */
export const NO_LOCAL_SALES_HOURS = "Cape applies no country-specific marketing-hours rules outside South Africa: a sales call there keeps to the line’s hours and to 08:00–20:00 on weekdays and 09:00–13:00 on Saturdays where the person is.";
/** "South Africa", "South Africa and United Kingdom", "Kenya, South Africa and United Kingdom". */
export function countryList(codes: string[]): string {
  const names = codes.map(countryName);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * A Twilio account calls only the countries its Voice geo permissions allow; any other is refused by Twilio
 * itself (error 21215), whatever Settings → Calling allows. This is Twilio's own link to Voice → Settings → Geo permissions
 * (its docs' "Legacy Console" link, which opens the page on whichever console the account uses).
 */
export const TWILIO_GEO_PERMISSIONS_URL = "https://www.twilio.com/console/voice/settings/geo-permissions";
/** The fix for countries Twilio's geo permissions block, in the same words on every screen that says it. */
export function geoPermissionsFix(codes: string[]): string {
  return `In the Twilio Console, open Voice → Settings → Geo permissions (${TWILIO_GEO_PERMISSIONS_URL}), tick ${codes.length ? countryList(codes) : "the country"} and save. Only ordinary (“low-risk”) numbers need to be on.`;
}
/**
 * A call the phone provider refused for its country (`lib/executor/cleanup.ts`): the attempt's detail is
 * `provider_country_blocked:<ISO>` (the country is blank when the number has none). Undefined: not that refusal.
 */
export function blockedCountryOf(detail: string | null | undefined): string | null | undefined {
  const m = detail ? /^provider_country_blocked(?::([A-Z]{2})?)?$/.exec(detail) : null;
  return m ? m[1] ?? null : undefined;
}
/** The agent's line for that refusal, naming the country where it is known. */
export function countryBlockedWords(country: string | null): string {
  return country ? `The phone provider doesn’t let this account call ${countryName(country)} yet. A manager switches it on in the provider’s own settings.`
    : RULE_WORDS.provider_country_blocked;
}

/** The short name of each rule, for a log line ("Calling hours", "Do not call"). */
export const RULE_NAMES: Record<string, string> = {
  invalid_number: "Number", country_not_allowed: "Country", premium_rate: "Premium rate", special_rate: "Special rate", own_number: "Our own number", caller_id_not_ours: "Caller ID", no_line: "Caller ID",
  suppressed: "Do not call", outside_window: "Line hours", no_line_hours: "Line hours", no_recent_contact: "Returning a call",
  not_a_customer: "Service", sales_not_home: "Sales: home country only", sales_not_za: "Sales: SA only", sales_holidays_unknown: "Sales hours",
  outside_sales_hours: "Sales hours", sales_last_minutes: "Sales hours", purpose_not_enabled: "Kind of call", consent_refused: "Consent",
  no_consent: "Consent", registry_not_cleared: "Registry", concurrency: "Calls at once", daily_limit: "Daily limit",
  budget: "Call budget", leg_slots: "Lines out", rate_unavailable: "Call price",
  outside_campaign_hours: "Campaign hours", campaign_holidays_unknown: "Campaign hours", campaign_not_active: "Campaign", lead_closed: "Lead",
  lead_held: "Lead held", not_yet_eligible: "Retry rules", in_progress: "Calls at once", lifetime_cap: "Lifetime cap", daily_cap: "Daily cap",
  rolling_cap: "24-hour cap", abandon_lockout: "72-hour wait", no_caller_id: "Caller ID", fennec_unchecked: "Fennec do not call", outside_callee_hours: "Their hours",
  provider_country_blocked: "Provider’s countries",
};

/**
 * 0081: for an admin, what to change and where when a call was not dialled — keyed like `RULE_WORDS`, plus the dial's own
 * codes (`outbound_off`, `no_line`). The agent reads `RULE_WORDS`' plain line; an admin reads this beside it (the dial
 * routes add it to the refusal for an admin, `adminFix`). A rule no setting changes (the law's sales hours, a recorded
 * "no", a premium-rate number) has none.
 */
export const RULE_FIXES: Record<string, string> = {
  outbound_off: "Outbound calling is off for this whole install. Whoever runs the server can switch it on from the server’s settings. Settings → Calling shows the switch.",
  country_not_allowed: "Allow the country in Settings → Calling, under Where calls may go.",
  special_rate: "Allow special-rate numbers in Settings → Calling, under Where calls may go.",
  caller_id_not_ours: "Add a line for this client in Settings → Numbers, on this install’s phone provider.",
  no_line: "Add a line for this client in Settings → Numbers, on this install’s phone provider.",
  purpose_not_enabled: "Tick this kind of call for the team in Settings → Calling, under Who may make which calls.",
  no_line_hours: "Save the line’s weekly hours in Settings → Hours: no outbound call goes out without them.",
  outside_window: "The line’s hours in Settings → Hours decide when any outbound call may go out.",
  not_a_customer: "Record them as an existing customer in Settings → Calling, or choose another kind of call.",
  no_consent: "Record their agreement on a call, or, on Codefox’s own install, where it is allowed, switch on Codefox’s own B2B sales calls in Settings → Calling for its own client.",
  concurrency: "Raise this client’s live calls at once in Settings → Calling, under Outbound limits.",
  daily_limit: "Raise this client’s dials a day in Settings → Calling, under Outbound limits.",
  budget: "In Settings → Calling: raise this client’s call budget or the phone provider account’s daily cap, or shorten the longest call, each call sets aside its longest length at its price. The budget card shows what a call to each country sets aside.",
  leg_slots: "Every line out is in use. A client’s live calls at once are set in Settings → Calling, under Outbound limits; on Telnyx the outbound profile itself carries a number of calls at once too (Settings → Calling, under Telnyx outbound profile).",
  rate_unavailable: "Cape reads each allowed country’s prices from the phone provider within a minute of it being allowed. If this keeps happening, the engine’s log says why (“termination rate look-up … failed”).",
  no_caller_id: "Set a caller ID on the campaign in Settings → Campaigns.",
};
/**
 * The admin's line for a dial refusal (`code` and, for `admission_refused` / `bounds`, the rule in `detail`), or null. A
 * call the provider refused for its country (`provider_country_blocked:<ISO>`, only Twilio's geo permissions say so)
 * gets Twilio's exact fix, naming the country.
 */
export function adminFix(code: string, detail?: string | null): string | null {
  const inDetail = blockedCountryOf(detail), blocked = inDetail !== undefined ? inDetail : blockedCountryOf(code);
  if (blocked !== undefined) return geoPermissionsFix(blocked ? [blocked] : []);
  return (detail && RULE_FIXES[detail]) || RULE_FIXES[code] || null;
}

/** What each kind of call is called on screen. */
export const PURPOSE_WORDS: Record<string, string> = { reply: "Returning a call", service: "Service", sales: "Sales", "consent-request": "Consent request" };
