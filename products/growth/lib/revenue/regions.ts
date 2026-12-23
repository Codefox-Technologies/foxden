import type { RegionId } from "@/lib/db/schema/revenue";

/**
 * Which rule asks a visitor: the region of their browser's time zone, never their IP address, which is not read
 * for this at all. Client-safe: the site's script carries the same lists.
 * - The European Union, the EEA and Switzerland include their overseas zones, the microstates inside them and
 * Gibraltar: the stricter rule is the safe side.
 * - The United Kingdom: London and the Crown Dependencies.
 * - Unknown: no zone, `UTC`, `GMT` and every `Etc/` zone (Tor and privacy browsers report UTC): the company
 * chooses (`rule_unknown`).
 * Old zone names stay beside the new ones (`Atlantic/Faeroe`, `Eire`): a browser reports the name its own copy of
 * the time zone database uses.
 */

/** The European Union, the EEA and Switzerland, with their Atlantic and overseas zones. */
export const EU_ZONES: readonly string[] = [
  // Austria, Belgium, Bulgaria, Croatia, Cyprus, Czechia
  "Europe/Vienna", "Europe/Brussels", "Europe/Sofia", "Europe/Zagreb", "Asia/Nicosia", "Asia/Famagusta", "Europe/Nicosia", "Europe/Prague",
  // Denmark, with the Faroe Islands and Greenland
  "Europe/Copenhagen", "Atlantic/Faroe", "Atlantic/Faeroe", "America/Nuuk", "America/Godthab", "America/Danmarkshavn", "America/Scoresbysund", "America/Thule",
  // Estonia, Finland (and Aland), France and its overseas zones
  "Europe/Tallinn", "Europe/Helsinki", "Europe/Mariehamn", "Europe/Paris", "America/Cayenne", "America/Guadeloupe", "America/Martinique", "America/Marigot",
  "America/St_Barthelemy", "America/Miquelon", "Indian/Reunion", "Indian/Mayotte", "Indian/Kerguelen", "Pacific/Noumea", "Pacific/Tahiti", "Pacific/Marquesas",
  "Pacific/Gambier", "Pacific/Wallis",
  // Germany, Greece, Hungary, Ireland, Italy (and the two microstates inside it)
  "Europe/Berlin", "Europe/Busingen", "Europe/Athens", "Europe/Budapest", "Europe/Dublin", "Eire", "Europe/Rome", "Europe/Vatican", "Europe/San_Marino",
  // Latvia, Lithuania, Luxembourg, Malta, the Netherlands and its Caribbean zones
  "Europe/Riga", "Europe/Vilnius", "Europe/Luxembourg", "Europe/Malta", "Europe/Amsterdam", "America/Kralendijk", "America/Curacao", "America/Aruba", "America/Lower_Princes",
  // Poland, Portugal (and the Azores and Madeira), Romania, Slovakia, Slovenia
  "Europe/Warsaw", "Poland", "Europe/Lisbon", "Portugal", "Atlantic/Azores", "Atlantic/Madeira", "Europe/Bucharest", "Europe/Bratislava", "Europe/Ljubljana",
  // Spain (and Ceuta, Melilla and the Canaries), Sweden
  "Europe/Madrid", "Africa/Ceuta", "Atlantic/Canary", "Europe/Stockholm",
  // The EEA: Iceland, Liechtenstein, Norway (and Svalbard); then Switzerland
  "Atlantic/Reykjavik", "Iceland", "Europe/Vaduz", "Europe/Oslo", "Arctic/Longyearbyen", "Atlantic/Jan_Mayen", "Europe/Zurich",
  // Inside them, asked as their neighbours are: Andorra, Monaco, Gibraltar
  "Europe/Andorra", "Europe/Monaco", "Europe/Gibraltar",
];

export const UK_ZONES: readonly string[] = ["Europe/London", "Europe/Belfast", "GB", "GB-Eire", "Europe/Guernsey", "Europe/Jersey", "Europe/Isle_of_Man"];

const EU = new Set(EU_ZONES);
const UK = new Set(UK_ZONES);
/** Names that place nobody: each a whole zone's name, or (`Etc`) the first part of one (`Etc/GMT+3`). */
export const UNKNOWN_ZONES: readonly string[] = ["Etc", "UTC", "UCT", "GMT", "GMT0", "GMT+0", "GMT-0", "Greenwich", "Universal", "Zulu", "Factory"];
const UNKNOWN = new Set(UNKNOWN_ZONES);

/** The region a time zone's name falls in: exactly one, unknown for none at all. The track module decides the same way. */
export function regionOf(zone: string | null | undefined): RegionId {
  if (!zone || UNKNOWN.has(zone.split("/")[0]!)) return "unknown";
  if (EU.has(zone)) return "eu";
  if (UK.has(zone)) return "uk";
  return "elsewhere";
}

export const RULE_REGIONS = [
  { id: "eu", label: "The European Union, the EEA and Switzerland" },
  { id: "uk", label: "The United Kingdom" },
  { id: "elsewhere", label: "Everywhere else" },
] as const satisfies ReadonlyArray<{ id: Exclude<RegionId, "unknown">; label: string }>;

export const REGION_NAMES: Readonly<Record<RegionId, string>> = {
  eu: "The European Union, the EEA and Switzerland",
  uk: "The United Kingdom",
  elsewhere: "Everywhere else",
  unknown: "Time zone unknown",
};
