import { countryList, countryName, geoPermissionsFix } from "@/lib/outbound/rule-words";
import type { ProviderCountries } from "@/lib/outbound/provider-countries";

/**
 * 0081: every layer an outbound call passes, in an admin's words, one list for Settings → Calling's "Outbound calling"
 * card and the Setup checklist's "Outbound calling" step, so the two never disagree. Client-safe: it reads the
 * `status` `lib/admin/calling.ts` `outboundStatus` returns, and says for each layer whether it lets a call through and
 * where it is changed. A layer Cape can't read (the engine not answering) is said as that, never guessed.
 */
type Team = "agent" | "lead";
export type OutboundStatusView = {
  ready: boolean;
  server: { ok: boolean | null; on: boolean | null; configured: boolean; providerUnconfigured: boolean; envLine: string };
  line: { ok: boolean | null; lines: number };
  destinations: { ok: boolean; countries: string[]; specialRateNumbers: boolean };
  purposes: { ok: boolean; purposes: Record<Team, string[]> };
  hours: { ok: boolean; state: "set" | "unset" | "never-open" };
  budget: { ok: boolean; smallestCapUsd: number | null; tooDear: string[]; unpriced: string[]; maxCallMinutes: number; dearestTypicalUsd: number | null };
  ownSales: { allowed: boolean; on: boolean; clientName: string | null };
  /** Whether the phone provider itself lets this account call each allowed country. Absent from an older server. */
  provider?: ProviderCountries;
  /** The home country, and whether a manager has saved Settings → Calling (until then it is the default). */
  home?: { country: string; chosen: boolean };
};
export type Layer = { key: string; tone: "on" | "off" | "warn"; label: string; words: string; href?: string };

const PURPOSE: Record<string, string> = { reply: "Returning a call", service: "Service", sales: "Sales" };
const usd = (n: number) => `USD ${n.toFixed(2)}`;
/** A country's name in English ("United Kingdom"), its code where the browser has none (`rule-words.ts`, which the server's words use too). */
export { countryName };
const names = (codes: string[]) => codes.map(countryName).join(", ");

export function outboundLayers(s: OutboundStatusView): Layer[] {
  const layers: Layer[] = [];
  const server = s.server;
  layers.push(server.providerUnconfigured ? { key: "server", tone: "off", label: "Server switch", words: "No phone provider is connected yet, so nothing can be dialled.", href: "/admin/provider" }
    : server.on === null ? { key: "server", tone: "warn", label: "Server switch",
      words: `Cape can’t tell: the engine isn’t answering. Check that the server’s outbound switch is on.` }
    : server.on ? { key: "server", tone: "on", label: "Server switch", words: "On for this server." }
    : { key: "server", tone: "off", label: "Server switch", words: "Off for this whole server. Whoever runs the server can switch it on from the server’s settings." });
  layers.push(s.line.lines === 0 ? { key: "line", tone: "off", label: "Lines", words: "No line on this install’s phone provider to call from.", href: "/admin/numbers" }
    : s.line.ok === null ? { key: "line", tone: "warn", label: "Lines", words: "Cape can’t tell whether the line places calls: the engine isn’t answering." }
    : s.line.ok ? { key: "line", tone: "on", label: "Lines", words: `${s.line.lines} ${s.line.lines === 1 ? "line" : "lines"} to call from.` }
    : { key: "line", tone: "off", label: "Lines", words: "This phone line hasn’t proven yet that it can place outbound calls." });
  layers.push(s.destinations.ok ? { key: "destinations", tone: "on", label: "Where calls may go",
      words: `${names(s.destinations.countries)}${s.destinations.specialRateNumbers ? " · special-rate numbers allowed" : ""}.`, href: "/admin/calling#where" }
    : { key: "destinations", tone: "off", label: "Where calls may go", words: "No country is allowed.", href: "/admin/calling#where" });
  if (s.provider && s.destinations.countries.length) layers.push(providerLayer(s.provider, s.destinations.countries));
  const teams = ([["agent", "Agents"], ["lead", "Leads and managers"]] as const).filter(([t]) => s.purposes.purposes[t]?.length)
    .map(([t, words]) => `${words}: ${s.purposes.purposes[t].map(p => PURPOSE[p] ?? p).join(", ")}`);
  layers.push(s.purposes.ok ? { key: "purposes", tone: "on", label: "Who may call", words: `${teams.join(" · ")}.`, href: "/admin/calling#who" }
    : { key: "purposes", tone: "off", label: "Who may call", words: "No team may make any kind of outbound call.", href: "/admin/calling#who" });
  layers.push(s.hours.state === "set" ? { key: "hours", tone: "on", label: "Line hours", words: "Saved: outbound calls go out inside them.", href: "/admin/hours" }
    : s.hours.state === "never-open" ? { key: "hours", tone: "off", label: "Line hours", words: "Saved, but never open: no outbound call can go out.", href: "/admin/hours" }
    : { key: "hours", tone: "off", label: "Line hours", words: "Not saved: no outbound call goes out until they are.", href: "/admin/hours" });
  const b = s.budget;
  layers.push(b.tooDear.length ? { key: "budget", tone: "off", label: "Budget",
      words: `A typical call to ${names(b.tooDear)} sets aside more than ${b.smallestCapUsd !== null ? usd(b.smallestCapUsd) : "the smallest budget"}, so it would be refused. Raise the budget or the provider account’s cap, or shorten the longest call (now ${b.maxCallMinutes} min).`,
      href: "/admin/calling#budget-title" }
    : b.unpriced.length ? { key: "budget", tone: "warn", label: "Budget",
      words: `No price yet for ${names(b.unpriced)}: Cape reads it from the phone provider within a minute of a country being allowed.`, href: "/admin/calling#budget-title" }
    : { key: "budget", tone: "on", label: "Budget",
      words: `A typical call fits${b.dearestTypicalUsd !== null ? ` (it sets aside up to ${usd(b.dearestTypicalUsd)} for a ${b.maxCallMinutes}-minute call)` : ""}.`,
      href: "/admin/calling#budget-title" });
  if (s.ownSales.allowed) layers.push(s.ownSales.on ? { key: "ownSales", tone: "on", label: "Own B2B sales", words: `On${s.ownSales.clientName ? ` for ${s.ownSales.clientName}` : ""}: no consent needed for its sales calls.`, href: "/admin/calling#own-sales-title" }
    : { key: "ownSales", tone: "off", label: "Own B2B sales", words: "Off: every sales call needs recorded consent.", href: "/admin/calling#own-sales-title" });
  return layers;
}

/**
 * The provider's own word on each allowed country. Twilio: its geo permissions, with Twilio's exact fix (the
 * link is in the words); one Cape couldn't read is said as that and never guessed. Telnyx: the countries Cape's outbound
 * profile carries.
 */
function providerLayer(p: ProviderCountries, allowed: string[]): Layer {
  const them = (codes: string[]) => codes.length === 1 ? "it" : "them";
  if (p.driver === "telnyx") return p.blocked.length ? { key: "provider", tone: "off", label: "Telnyx’s countries",
      words: `Telnyx refuses calls to ${countryList(p.blocked)}: the outbound profile Cape sets up carries ${countryList(p.carried ?? [])} only. Untick ${them(p.blocked)} under Where calls may go.`,
      href: "/admin/calling#where" }
    : { key: "provider", tone: "on", label: "Telnyx’s countries", words: "Cape’s Telnyx outbound profile carries every allowed country." };
  const label = "Twilio’s geo permissions";
  if (p.blocked.length) return { key: "provider", tone: "off", label,
    words: `Twilio blocks calls to ${countryList(p.blocked)} from this account, so every call there is refused. ${geoPermissionsFix(p.blocked)}` };
  if (p.unchecked.length) return { key: "provider", tone: "warn", label, words: p.why
    ? `Cape couldn’t check them for ${countryList(p.unchecked)}: ${p.why}. Calls there are still dialled, and Twilio refuses them while ${p.unchecked.length === 1 ? "it is" : "they are"} off. To be sure: ${geoPermissionsFix(p.unchecked)}`
    : `Not checked yet for ${countryList(p.unchecked)}: Cape reads them within a minute of a country being allowed.` };
  return { key: "provider", tone: "on", label, words: `Twilio lets this account call ${countryList(allowed)}.` };
}
