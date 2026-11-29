/**
 * Countries, the world regions they sit in and their main time zone, for
 * geography in reports (Bastian: "activity and results by country,
 * region, territory, and time zone", "see calls made in the UK").
 *
 * Plain data, no database, so the dashboard's filter bar can offer the list
 * too. How a record gets its country is `data-model/geo.ts`.
 *
 * `words` and `exact` read the free-text `location` people type ("Cape Town,
 * Western Cape", "UK", "Johannesburg, South Africa"): a location names the
 * country when it holds one of its words whole ("oman" is not in "Romania"),
 * or is exactly one of its codes. Countries are tried in this order, so a more
 * particular name comes before the one it contains (New South Wales before
 * Wales, Northern Ireland before Ireland, South Africa's "SA" before Saudi
 * Arabia's). Both are lower case letters and spaces only, since the location
 * is compared with its punctuation turned to spaces ("U.K." reads "u k"). `phone` is the country
 * calling code; +1 is the United States, since Canada shares it and the
 * number alone cannot tell them apart.
 *
 * One time zone per country, its main one: the United States reads as New
 * York and Australia as Sydney. Good enough for "when do we call them", and
 * said in the field's note.
 */

const WORLD_REGIONS = {
  uk_ireland: "UK and Ireland",
  europe: "Europe",
  middle_east: "Middle East",
  north_america: "North America",
  latin_america: "Latin America",
  apac: "APAC",
  africa: "Africa",
} as const;
type WorldRegion = keyof typeof WORLD_REGIONS;

interface Country {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
  region: WorldRegion;
  /** IANA zone. */
  timeZone: string;
  /** E.164 calling code, no "+", where this country is the only one on it. */
  phone?: string;
  /** Names that place a location here when it holds one whole. */
  words: string[];
  /** What a location may be exactly, besides: its codes. */
  exact: string[];
}

const c = (code: string, name: string, region: WorldRegion, timeZone: string, phone: string | undefined, words: string, exact = code.toLowerCase()): Country => ({
  code,
  name,
  region,
  timeZone,
  ...(phone ? { phone } : {}),
  words: words.split("|"),
  exact: exact ? exact.split("|") : [],
});

export const COUNTRIES: readonly Country[] = [
  // South Africa first: Fennec's own book, and "SA" there means South Africa.
  c("ZA", "South Africa", "africa", "Africa/Johannesburg", "27",
    "south africa|gauteng|western cape|eastern cape|northern cape|kwazulu|natal|mpumalanga|limpopo|free state|north west province|johannesburg|cape town|pretoria|durban|sandton|soweto|centurion|midrand|gqeberha|port elizabeth|bloemfontein",
    "za|sa|rsa"),
  c("AU", "Australia", "apac", "Australia/Sydney", "61", "australia|new south wales|queensland|sydney|melbourne|brisbane|perth|adelaide"),
  c("GB", "United Kingdom", "uk_ireland", "Europe/London", "44",
    "united kingdom|u k|great britain|britain|england|scotland|wales|northern ireland|london|manchester|edinburgh|glasgow",
    "gb|uk"),
  c("IE", "Ireland", "uk_ireland", "Europe/Dublin", "353", "ireland|dublin"),
  c("FR", "France", "europe", "Europe/Paris", "33", "france|paris"),
  c("DE", "Germany", "europe", "Europe/Berlin", "49", "germany|deutschland|berlin|munich|frankfurt|hamburg"),
  c("NL", "Netherlands", "europe", "Europe/Amsterdam", "31", "netherlands|holland|amsterdam|rotterdam"),
  c("BE", "Belgium", "europe", "Europe/Brussels", "32", "belgium|brussels"),
  c("LU", "Luxembourg", "europe", "Europe/Luxembourg", "352", "luxembourg"),
  c("CH", "Switzerland", "europe", "Europe/Zurich", "41", "switzerland|zurich|geneva"),
  c("AT", "Austria", "europe", "Europe/Vienna", "43", "austria|vienna"),
  c("ES", "Spain", "europe", "Europe/Madrid", "34", "spain|madrid|barcelona"),
  c("PT", "Portugal", "europe", "Europe/Lisbon", "351", "portugal|lisbon"),
  c("IT", "Italy", "europe", "Europe/Rome", "39", "italy|rome|milan"),
  c("GR", "Greece", "europe", "Europe/Athens", "30", "greece|athens"),
  c("SE", "Sweden", "europe", "Europe/Stockholm", "46", "sweden|stockholm"),
  // "No" and "NA" alone are more often an answer than a country.
  c("NO", "Norway", "europe", "Europe/Oslo", "47", "norway|oslo", ""),
  c("DK", "Denmark", "europe", "Europe/Copenhagen", "45", "denmark|copenhagen"),
  c("FI", "Finland", "europe", "Europe/Helsinki", "358", "finland|helsinki"),
  c("PL", "Poland", "europe", "Europe/Warsaw", "48", "poland|warsaw"),
  c("CZ", "Czechia", "europe", "Europe/Prague", "420", "czechia|czech republic|prague"),
  c("HU", "Hungary", "europe", "Europe/Budapest", "36", "hungary|budapest"),
  c("RO", "Romania", "europe", "Europe/Bucharest", "40", "romania|bucharest"),
  c("HR", "Croatia", "europe", "Europe/Zagreb", "385", "croatia|zagreb"),
  c("SI", "Slovenia", "europe", "Europe/Ljubljana", "386", "slovenia|ljubljana"),
  c("UA", "Ukraine", "europe", "Europe/Kyiv", "380", "ukraine|kyiv|kiev"),
  c("RU", "Russia", "europe", "Europe/Moscow", "7", "russia|moscow"),
  c("TR", "Turkey", "middle_east", "Europe/Istanbul", "90", "turkey|türkiye|turkiye|istanbul|ankara"),
  c("AE", "United Arab Emirates", "middle_east", "Asia/Dubai", "971", "united arab emirates|u a e|dubai|abu dhabi|sharjah", "ae|uae"),
  c("SA", "Saudi Arabia", "middle_east", "Asia/Riyadh", "966", "saudi arabia|saudi|riyadh|jeddah", "ksa"),
  c("QA", "Qatar", "middle_east", "Asia/Qatar", "974", "qatar|doha"),
  c("KW", "Kuwait", "middle_east", "Asia/Kuwait", "965", "kuwait"),
  c("BH", "Bahrain", "middle_east", "Asia/Bahrain", "973", "bahrain|manama"),
  c("OM", "Oman", "middle_east", "Asia/Muscat", "968", "oman|muscat"),
  c("JO", "Jordan", "middle_east", "Asia/Amman", "962", "jordan|amman"),
  c("LB", "Lebanon", "middle_east", "Asia/Beirut", "961", "lebanon|beirut"),
  c("IL", "Israel", "middle_east", "Asia/Jerusalem", "972", "israel|tel aviv"),
  c("US", "United States", "north_america", "America/New_York", "1",
    "united states|u s|u s a|new york|california|texas|florida|chicago|san francisco|los angeles|boston|seattle",
    "us|usa"),
  c("CA", "Canada", "north_america", "America/Toronto", undefined, "canada|toronto|vancouver|montreal|ontario|quebec|british columbia|alberta"),
  c("MX", "Mexico", "latin_america", "America/Mexico_City", "52", "mexico"),
  c("BR", "Brazil", "latin_america", "America/Sao_Paulo", "55", "brazil|brasil|são paulo|sao paulo|rio de janeiro"),
  c("AR", "Argentina", "latin_america", "America/Argentina/Buenos_Aires", "54", "argentina|buenos aires"),
  c("CL", "Chile", "latin_america", "America/Santiago", "56", "chile|santiago"),
  c("CO", "Colombia", "latin_america", "America/Bogota", "57", "colombia|bogota|bogotá"),
  c("PE", "Peru", "latin_america", "America/Lima", "51", "peru|lima"),
  c("NZ", "New Zealand", "apac", "Pacific/Auckland", "64", "new zealand|auckland|wellington"),
  c("IN", "India", "apac", "Asia/Kolkata", "91", "india|mumbai|bangalore|bengaluru|delhi|chennai|hyderabad|pune"),
  c("PK", "Pakistan", "apac", "Asia/Karachi", "92", "pakistan|karachi|lahore"),
  c("SG", "Singapore", "apac", "Asia/Singapore", "65", "singapore"),
  c("HK", "Hong Kong", "apac", "Asia/Hong_Kong", "852", "hong kong"),
  c("CN", "China", "apac", "Asia/Shanghai", "86", "china|beijing|shanghai|shenzhen"),
  c("JP", "Japan", "apac", "Asia/Tokyo", "81", "japan|tokyo"),
  c("KR", "South Korea", "apac", "Asia/Seoul", "82", "south korea|korea|seoul"),
  c("MY", "Malaysia", "apac", "Asia/Kuala_Lumpur", "60", "malaysia|kuala lumpur"),
  c("ID", "Indonesia", "apac", "Asia/Jakarta", "62", "indonesia|jakarta"),
  c("PH", "Philippines", "apac", "Asia/Manila", "63", "philippines|manila"),
  c("TH", "Thailand", "apac", "Asia/Bangkok", "66", "thailand|bangkok"),
  c("VN", "Vietnam", "apac", "Asia/Ho_Chi_Minh", "84", "vietnam|viet nam"),
  c("NA", "Namibia", "africa", "Africa/Windhoek", "264", "namibia|windhoek", ""),
  c("BW", "Botswana", "africa", "Africa/Gaborone", "267", "botswana|gaborone"),
  c("ZW", "Zimbabwe", "africa", "Africa/Harare", "263", "zimbabwe|harare"),
  c("ZM", "Zambia", "africa", "Africa/Lusaka", "260", "zambia|lusaka"),
  c("MZ", "Mozambique", "africa", "Africa/Maputo", "258", "mozambique|maputo"),
  c("LS", "Lesotho", "africa", "Africa/Maseru", "266", "lesotho|maseru"),
  c("SZ", "Eswatini", "africa", "Africa/Mbabane", "268", "eswatini|swaziland"),
  c("MU", "Mauritius", "africa", "Indian/Mauritius", "230", "mauritius"),
  c("KE", "Kenya", "africa", "Africa/Nairobi", "254", "kenya|nairobi"),
  c("TZ", "Tanzania", "africa", "Africa/Dar_es_Salaam", "255", "tanzania|dar es salaam"),
  c("UG", "Uganda", "africa", "Africa/Kampala", "256", "uganda|kampala"),
  c("RW", "Rwanda", "africa", "Africa/Kigali", "250", "rwanda|kigali"),
  c("ET", "Ethiopia", "africa", "Africa/Addis_Ababa", "251", "ethiopia|addis ababa"),
  c("NG", "Nigeria", "africa", "Africa/Lagos", "234", "nigeria|lagos|abuja"),
  c("GH", "Ghana", "africa", "Africa/Accra", "233", "ghana|accra"),
  c("EG", "Egypt", "africa", "Africa/Cairo", "20", "egypt|cairo"),
  c("MA", "Morocco", "africa", "Africa/Casablanca", "212", "morocco|casablanca|rabat"),
  c("TN", "Tunisia", "africa", "Africa/Tunis", "216", "tunisia|tunis"),
  c("DZ", "Algeria", "africa", "Africa/Algiers", "213", "algeria|algiers"),
];

/** What a record no source places is grouped under, so it is counted and never dropped. */
export const UNKNOWN = "unknown";
export const UNKNOWN_LABEL = "Unknown";

/** The country keys a report or the dashboard filter takes: ISO codes and `unknown`. */
export const COUNTRY_KEYS: readonly string[] = [...COUNTRIES.map((x) => x.code), UNKNOWN];
export const COUNTRY_NAMES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(COUNTRIES.map((x) => [x.code, x.name])),
  [UNKNOWN]: UNKNOWN_LABEL,
};

export const REGION_KEYS: readonly string[] = [...Object.keys(WORLD_REGIONS), UNKNOWN];
export const REGION_NAMES: Readonly<Record<string, string>> = { ...WORLD_REGIONS, [UNKNOWN]: UNKNOWN_LABEL };

/** "Africa/Johannesburg" reads as "Johannesburg (Africa)"; the zone itself is the key. */
const zoneLabel = (zone: string) => {
  const [area, ...rest] = zone.split("/");
  return `${rest.join(" / ").replaceAll("_", " ")} (${area})`;
};
export const TIME_ZONE_KEYS: readonly string[] = [...new Set(COUNTRIES.map((x) => x.timeZone)), UNKNOWN];
export const TIME_ZONE_NAMES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(COUNTRIES.map((x) => [x.timeZone, zoneLabel(x.timeZone)])),
  [UNKNOWN]: UNKNOWN_LABEL,
};
