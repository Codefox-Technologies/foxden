import { dailyCapFor, countryList, countryName, geoPermissionsFix } from "@/lib/outbound/rule-words";
import type { ProviderCountries } from "@/lib/outbound/provider-countries";
import { PHONE } from "@/lib/place-names";

/** Client-safe. A layer Cape can't read is said as that, never guessed. */
type Team = "agent" | "lead";
export type OutboundStatusView = {
  ready: boolean; staleFallback?: boolean;
  server: { ok: boolean | null; on: boolean | null; configured: boolean; providerUnconfigured: boolean; envLine: string };
  line: { ok: boolean | null; lines: number };
  destinations: { ok: boolean; countries: string[]; specialRateNumbers: boolean };
  purposes: { ok: boolean; purposes: Record<Team, string[]> };
  /**
   * `anyNumber`, agents may call any number, so the calls they make themselves need no hours. Absent from an older
   * server.
   */
  hours: { ok: boolean; state: "set" | "unset" | "never-open"; anyNumber?: boolean };
  /** `on`, whether the daily budget is applied at all. Absent from an older server (on). */
  budget: { ok: boolean; smallestCapUsd: number | null; tooDear: string[]; unpriced: string[]; maxCallMinutes: number; dearestTypicalUsd: number | null; on?: boolean };
  ownSales: { allowed: boolean; on: boolean; clientName: string | null };
  /** Absent from an older server. */
  provider?: ProviderCountries;
  home?: { country: string; chosen: boolean };
};
export type Layer = { key: string; tone: "on" | "off" | "warn"; label: string; words: string; href?: string };

const PURPOSE: Record<string, string> = { reply: "calling someone back", service: "calls to existing customers", sales: "sales calls" };
const usd = (n: number) => `USD ${n.toFixed(2)}`;
export { countryName };
const names = (codes: string[]) => codes.map(countryName).join(", ");

export function outboundLayers(s: OutboundStatusView): Layer[] {
  const layers: Layer[] = [];
  const server = s.server;
  const label = "Calling out on this server";
  layers.push(server.providerUnconfigured ? { key: "server", tone: "off", label, words: "No phone provider is connected yet, so no call can go out.", href: "/admin/provider" }
    : server.on === null ? { key: "server", tone: "warn", label, words: `${PHONE} can’t check this right now. Reload the page in a minute.` }
    : server.on ? { key: "server", tone: "on", label, words: "Switched on." }
    : { key: "server", tone: "off", label, words: "Switched off for this whole server. Whoever runs the server can switch it on." });
  const line = "A number to call from";
  layers.push(s.staleFallback ? { key: "line", tone: "off", label: line, words: "Your fallback number is on the other provider.", href: "/admin/calling#where" }
    : s.line.lines === 0 ? { key: "line", tone: "off", label: line, words: `You have no number in ${PHONE} yet.`, href: "/admin/provider" }
    : s.line.ok === null ? { key: "line", tone: "warn", label: line, words: `${PHONE} can’t check this right now. Reload the page in a minute.` }
    : s.line.ok ? { key: "line", tone: "on", label: line, words: `${s.line.lines} ${s.line.lines === 1 ? "number" : "numbers"} ready.` }
    : { key: "line", tone: "off", label: line, words: "Your phone provider isn’t set up to make calls out yet.", href: "/admin/provider" });
  layers.push(s.destinations.ok ? { key: "destinations", tone: "on", label: "Countries you can call",
      words: `${names(s.destinations.countries)}${s.destinations.specialRateNumbers ? ", and special-rate numbers" : ""}.`, href: "/admin/calling#where" }
    : { key: "destinations", tone: "off", label: "Countries you can call", words: "No country is chosen yet.", href: "/admin/calling#where" });
  if (s.provider && s.destinations.countries.length) layers.push(providerLayer(s.provider, s.destinations.countries));
  const teams = ([["agent", "Agents"], ["lead", "Leads and managers"]] as const).filter(([t]) => s.purposes.purposes[t]?.length)
    .map(([t, words]) => `${words}: ${s.purposes.purposes[t].map(p => PURPOSE[p] ?? p).join(", ")}`);
  layers.push(s.purposes.ok ? { key: "purposes", tone: "on", label: "Who can call", words: `${teams.join(". ")}.`, href: "/admin/calling#who" }
    : { key: "purposes", tone: "off", label: "Who can call", words: "Nobody may make any kind of call out yet.", href: "/admin/calling#who" });
  layers.push(s.hours.anyNumber ? { key: "hours", tone: "on", label: "Opening hours", href: "/admin/hours",
      words: s.hours.state === "set" ? "Calls agents make themselves go out at any time. Call lists and sales calls keep to your opening hours."
        : "Calls agents make themselves go out at any time. Call lists and sales calls wait until your opening hours are set." }
    : s.hours.state === "set" ? { key: "hours", tone: "on", label: "Opening hours", words: "Set. Calls go out while you are open.", href: "/admin/hours" }
    : s.hours.state === "never-open" ? { key: "hours", tone: "off", label: "Opening hours", words: "Set, but never open, so no call can go out.", href: "/admin/hours" }
    : { key: "hours", tone: "off", label: "Opening hours", words: "Not set yet. No call goes out until they are.", href: "/admin/hours" });
  const b = s.budget;
  layers.push(b.tooDear.length ? { key: "budget", tone: "off", label: "Daily budget",
      words: `A call to ${names(b.tooDear)} could cost more than ${b.smallestCapUsd !== null ? usd(b.smallestCapUsd) : "a whole day’s budget"}, so ${PHONE} won’t place it. Raise the daily budget, or make the longest call shorter (now ${b.maxCallMinutes} minutes).`,
      href: "/admin/calling#spending" }
    : b.unpriced.length ? { key: "budget", tone: "warn", label: "Daily budget",
      words: `No price yet for ${names(b.unpriced)}. ${PHONE} asks your provider within a minute of a country being chosen.`, href: "/admin/calling#spending" }
    : b.on === false ? { key: "budget", tone: "on", label: "Daily budget",
      words: `Off. ${PHONE} never stops a call for what today’s calls cost. Spending is still counted.`, href: "/admin/calling#spending" }
    : { key: "budget", tone: "on", label: "Daily budget",
      words: `A call fits${b.dearestTypicalUsd !== null ? `: ${PHONE} sets aside up to ${usd(dailyCapFor(b.dearestTypicalUsd))} for a ${b.maxCallMinutes}-minute call` : ""}.`,
      href: "/admin/calling#spending" });
  if (s.ownSales.allowed) layers.push(s.ownSales.on ? { key: "ownSales", tone: "on", label: "Sales calls to businesses", words: `On${s.ownSales.clientName ? ` for ${s.ownSales.clientName}` : ""}: they don’t need recorded agreement.`, href: "/admin/calling#sales" }
    : { key: "ownSales", tone: "off", label: "Sales calls to businesses", words: "Off: every sales call needs recorded agreement.", href: "/admin/calling#sales" });
  return layers;
}

/** A country Cape couldn't read is said as that, never guessed. */
function providerLayer(p: ProviderCountries, allowed: string[]): Layer {
  const them = (codes: string[]) => codes.length === 1 ? "it" : "them";
  if (p.driver === "telnyx") return p.blocked.length ? { key: "provider", tone: "off", label: "Countries Telnyx allows",
      words: `Telnyx refuses calls to ${countryList(p.blocked)}: it is set up for ${countryList(p.carried ?? [])} only. Use the button here to add ${them(p.blocked)}, or untick ${them(p.blocked)} under Who can your team call.`,
      href: "/admin/calling#can-call" }
    : { key: "provider", tone: "on", label: "Countries Telnyx allows", words: "Every country you chose." };
  const label = "Countries Twilio allows";
  if (p.blocked.length) return { key: "provider", tone: "off", label,
    words: `Twilio blocks calls to ${countryList(p.blocked)} from your account, so ${PHONE} can’t call there. ${geoPermissionsFix(p.blocked)}` };
  if (p.unchecked.length) return { key: "provider", tone: "warn", label, words: p.why
    ? `${PHONE} couldn’t check ${countryList(p.unchecked)} with Twilio: ${p.why}. Calls there still go out, and Twilio refuses them if the country is off on your account. To be sure: ${geoPermissionsFix(p.unchecked)}`
    : `Not checked yet for ${countryList(p.unchecked)}. ${PHONE} asks Twilio within a minute of a country being chosen.` };
  return { key: "provider", tone: "on", label, words: `Twilio lets your account call ${countryList(allowed)}.` };
}
