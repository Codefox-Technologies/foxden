/**
 * NATIONAL statutory public holidays only; regional ones are added to a calendar as custom days.
 * A calendar version materialises these when it is created, so changing this file never moves a clock
 * already running. Later one-offs need adding here; a calendar version can add or exclude any date.
 */

export type Sub =
  /** Sat/Sun → the next weekday that is not already a holiday (UK, BG). */
  | "weekend"
  /**
   * Sun to the following Monday, only if it is not already a holiday (ZA Public Holidays Act s2(1)). A clash
   * gets no automatic extra day: the President proclaims one under s2A, so it is a one-off below.
   */
  | "sunday";

type Rule = { name: string; from?: number; until?: number; sub?: Sub } & (
  | { fixed: [month: number, day: number] }
  | { easter: number; orthodox?: boolean }
  /** n-th weekday (0 = Sunday) of a month; n = -1 is the last. */
  | { nth: [month: number, weekday: number, n: number] }
  /** The first `weekday` on or after month/day. */
  | { onOrAfter: [month: number, day: number, weekday: number] }
  | { custom: (year: number) => [month: number, day: number] | null }
);

interface Region {
  name: string;
  rules: Rule[];
  /** One-off changes by year: rule names removed, dates added. */
  oneOff?: Record<number, { remove?: string[]; add?: Array<[month: number, day: number, name: string]> }>;
}

const MON = 1, FRI = 5, SAT = 6;

const UK_ONE_OFFS: Region["oneOff"] = {
  2011: { add: [[4, 29, "Royal wedding"]] },
  2012: { remove: ["Spring bank holiday"], add: [[6, 4, "Spring bank holiday"], [6, 5, "Diamond Jubilee"]] },
  2020: { remove: ["Early May bank holiday"], add: [[5, 8, "Early May bank holiday (VE Day)"]] },
  2022: { remove: ["Spring bank holiday"], add: [[6, 2, "Spring bank holiday"], [6, 3, "Platinum Jubilee"], [9, 19, "State Funeral of Queen Elizabeth II"]] },
  2023: { add: [[5, 8, "Coronation of King Charles III"]] },
};
const SCOTLAND_ONE_OFFS: Region["oneOff"] = {
  ...UK_ONE_OFFS,
  2026: { add: [[6, 15, "World Cup bank holiday"]] },
};

const ENGLAND_WALES: Rule[] = [
  { name: "New Year's Day", fixed: [1, 1], sub: "weekend" },
  { name: "Good Friday", easter: -2 },
  { name: "Easter Monday", easter: 1 },
  { name: "Early May bank holiday", nth: [5, MON, 1] },
  { name: "Spring bank holiday", nth: [5, MON, -1] },
  { name: "Summer bank holiday", nth: [8, MON, -1] },
  { name: "Christmas Day", fixed: [12, 25], sub: "weekend" },
  { name: "Boxing Day", fixed: [12, 26], sub: "weekend" },
];

const EASTER_MON = (name = "Easter Monday"): Rule => ({ name, easter: 1 });
const GOOD_FRI: Rule = { name: "Good Friday", easter: -2 };
const EASTER: Rule = { name: "Easter Sunday", easter: 0 };
const ASCENSION: Rule = { name: "Ascension Day", easter: 39 };
const WHITSUN: Rule = { name: "Whit Sunday", easter: 49 };
const WHIT_MON: Rule = { name: "Whit Monday", easter: 50 };
const CORPUS: Rule = { name: "Corpus Christi", easter: 60 };
const f = (name: string, month: number, day: number, extra: Partial<Rule> = {}): Rule => ({ name, fixed: [month, day], ...extra }) as Rule;
const NEW_YEAR = f("New Year's Day", 1, 1);
const EPIPHANY = f("Epiphany", 1, 6);
const LABOUR = f("Labour Day", 5, 1);
const ASSUMPTION = f("Assumption Day", 8, 15);
const ALL_SAINTS = f("All Saints' Day", 11, 1);
const IMMACULATE = f("Immaculate Conception", 12, 8);
const XMAS_EVE = f("Christmas Eve", 12, 24);
const XMAS = f("Christmas Day", 12, 25);
const ST_STEPHEN = f("St Stephen's Day", 12, 26);
const NYE = f("New Year's Eve", 12, 31);
const orth = (name: string, offset: number): Rule => ({ name, easter: offset, orthodox: true });

export const REGIONS: Record<string, Region> = {
  "GB-EAW": { name: "England and Wales", rules: ENGLAND_WALES, oneOff: UK_ONE_OFFS },
  "GB-SCT": {
    name: "Scotland",
    rules: [
      { name: "New Year's Day", fixed: [1, 1], sub: "weekend" },
      { name: "2nd January", fixed: [1, 2], sub: "weekend" },
      GOOD_FRI,
      { name: "Early May bank holiday", nth: [5, MON, 1] },
      { name: "Spring bank holiday", nth: [5, MON, -1] },
      { name: "Summer bank holiday", nth: [8, MON, 1] },
      { name: "St Bastian's Day", fixed: [11, 30], sub: "weekend" },
      { name: "Christmas Day", fixed: [12, 25], sub: "weekend" },
      { name: "Boxing Day", fixed: [12, 26], sub: "weekend" },
    ],
    oneOff: SCOTLAND_ONE_OFFS,
  },
  "GB-NIR": {
    name: "Northern Ireland",
    rules: [
      ...ENGLAND_WALES,
      { name: "St Patrick's Day", fixed: [3, 17], sub: "weekend" },
      { name: "Battle of the Boyne (Orangemen's Day)", fixed: [7, 12], sub: "weekend" },
    ],
    oneOff: UK_ONE_OFFS,
  },
  ZA: {
    name: "South Africa",
    rules: [
      { name: "New Year's Day", fixed: [1, 1], sub: "sunday" },
      { name: "Human Rights Day", fixed: [3, 21], sub: "sunday" },
      GOOD_FRI,
      { name: "Family Day", easter: 1 },
      { name: "Freedom Day", fixed: [4, 27], sub: "sunday" },
      { name: "Workers' Day", fixed: [5, 1], sub: "sunday" },
      { name: "Youth Day", fixed: [6, 16], sub: "sunday" },
      { name: "National Women's Day", fixed: [8, 9], sub: "sunday" },
      { name: "Heritage Day", fixed: [9, 24], sub: "sunday" },
      { name: "Day of Reconciliation", fixed: [12, 16], sub: "sunday" },
      { name: "Christmas Day", fixed: [12, 25], sub: "sunday" },
      { name: "Day of Goodwill", fixed: [12, 26], sub: "sunday" },
    ],
    oneOff: {
      2004: { add: [[4, 14, "General elections"]] },
      2006: { add: [[3, 1, "Local government elections"]] },
      2008: { add: [[5, 2, "Public holiday (declared)"]] },
      2009: { add: [[4, 22, "General elections"]] },
      2011: { add: [[5, 18, "Local government elections"], [12, 27, "Public holiday (declared)"]] },
      2014: { add: [[5, 7, "General elections"]] },
      2016: { add: [[8, 3, "Local government elections"], [12, 27, "Public holiday (declared)"]] },
      2019: { add: [[5, 8, "General elections"]] },
      2021: { add: [[11, 1, "Local government elections"]] },
      2022: { add: [[12, 27, "Public holiday (declared)"]] },
      2023: { add: [[12, 15, "Public holiday (declared, Rugby World Cup)"]] },
      2024: { add: [[5, 29, "General elections"]] },
      2026: { add: [[11, 4, "Local government elections"]] },
    },
  },
  AT: { name: "Austria", rules: [NEW_YEAR, EPIPHANY, EASTER_MON(), LABOUR, ASCENSION, WHIT_MON, CORPUS, ASSUMPTION, f("National Day", 10, 26), ALL_SAINTS, IMMACULATE, XMAS, ST_STEPHEN] },
  BE: { name: "Belgium", rules: [NEW_YEAR, EASTER_MON(), LABOUR, ASCENSION, WHIT_MON, f("National Day", 7, 21), ASSUMPTION, ALL_SAINTS, f("Armistice Day", 11, 11), XMAS] },
  BG: {
    name: "Bulgaria",
    rules: [
      f("New Year's Day", 1, 1, { sub: "weekend" }), f("Liberation Day", 3, 3, { sub: "weekend" }),
      orth("Orthodox Good Friday", -2), orth("Orthodox Holy Saturday", -1), orth("Orthodox Easter Sunday", 0), orth("Orthodox Easter Monday", 1),
      f("Labour Day", 5, 1, { sub: "weekend" }), f("St George's Day", 5, 6, { sub: "weekend" }), f("Culture and Literacy Day", 5, 24, { sub: "weekend" }),
      f("Unification Day", 9, 6, { sub: "weekend" }), f("Independence Day", 9, 22, { sub: "weekend" }),
      f("Christmas Eve", 12, 24, { sub: "weekend" }), f("Christmas Day", 12, 25, { sub: "weekend" }), f("Second day of Christmas", 12, 26, { sub: "weekend" }),
    ],
    // Euro changeover, by decision of the Council of Ministers.
    oneOff: { 2025: { add: [[12, 31, "Euro changeover (non-working day)"]] }, 2026: { add: [[1, 2, "Euro changeover (non-working day)"]] } },
  },
  HR: {
    name: "Croatia",
    rules: [
      NEW_YEAR, EPIPHANY, EASTER, EASTER_MON(), LABOUR, f("Statehood Day", 5, 30, { from: 2020 }), f("Statehood Day", 6, 25, { until: 2019 }),
      CORPUS, f("Anti-Fascist Struggle Day", 6, 22), f("Victory Day", 8, 5), ASSUMPTION, f("Independence Day", 10, 8, { until: 2019 }),
      ALL_SAINTS, f("Remembrance Day", 11, 18, { from: 2020 }), XMAS, ST_STEPHEN,
    ],
  },
  CY: {
    name: "Cyprus",
    rules: [
      NEW_YEAR, EPIPHANY, orth("Green Monday", -48), f("Greek Independence Day", 3, 25), f("Cyprus National Day", 4, 1),
      orth("Orthodox Good Friday", -2), orth("Orthodox Easter Sunday", 0), orth("Orthodox Easter Monday", 1), LABOUR,
      orth("Kataklysmos", 50), ASSUMPTION, f("Independence Day", 10, 1), f("Ochi Day", 10, 28), XMAS_EVE, XMAS, f("Boxing Day", 12, 26),
    ],
  },
  CZ: {
    name: "Czechia",
    rules: [
      NEW_YEAR, { ...GOOD_FRI, from: 2016 }, EASTER_MON(), LABOUR, f("Liberation Day", 5, 8), f("Saints Cyril and Methodius Day", 7, 5),
      f("Jan Hus Day", 7, 6), f("Statehood Day", 9, 28), f("Independence Day", 10, 28), f("Freedom and Democracy Day", 11, 17),
      XMAS_EVE, XMAS, ST_STEPHEN,
    ],
  },
  DK: {
    name: "Denmark",
    rules: [NEW_YEAR, { name: "Maundy Thursday", easter: -3 }, GOOD_FRI, EASTER, EASTER_MON(), { name: "Great Prayer Day", easter: 26, until: 2023 }, ASCENSION, WHITSUN, WHIT_MON, XMAS, f("Second day of Christmas", 12, 26)],
  },
  EE: {
    name: "Estonia",
    rules: [NEW_YEAR, f("Independence Day", 2, 24), GOOD_FRI, EASTER, f("Spring Day", 5, 1), WHITSUN, f("Victory Day", 6, 23), f("Midsummer Day", 6, 24), f("Restoration of Independence Day", 8, 20), XMAS_EVE, XMAS, f("Second day of Christmas", 12, 26)],
  },
  FI: {
    name: "Finland",
    rules: [
      NEW_YEAR, EPIPHANY, GOOD_FRI, EASTER, EASTER_MON(), f("May Day", 5, 1), ASCENSION, WHITSUN,
      { name: "Midsummer Eve (de facto)", onOrAfter: [6, 19, FRI] }, { name: "Midsummer Day", onOrAfter: [6, 20, SAT] },
      { name: "All Saints' Day", onOrAfter: [10, 31, SAT] }, f("Independence Day", 12, 6), f("Christmas Eve (de facto)", 12, 24), XMAS, ST_STEPHEN,
    ],
  },
  FR: { name: "France", rules: [NEW_YEAR, EASTER_MON(), LABOUR, f("Victory in Europe Day", 5, 8), ASCENSION, WHIT_MON, f("Bastille Day", 7, 14), ASSUMPTION, ALL_SAINTS, f("Armistice Day", 11, 11), XMAS] },
  DE: { name: "Germany (national days only)", rules: [NEW_YEAR, GOOD_FRI, EASTER_MON(), LABOUR, ASCENSION, WHIT_MON, f("German Unity Day", 10, 3), XMAS, f("Second day of Christmas", 12, 26)] },
  GR: {
    name: "Greece",
    rules: [NEW_YEAR, EPIPHANY, orth("Clean Monday", -48), f("Independence Day", 3, 25), orth("Orthodox Good Friday", -2), orth("Orthodox Easter Sunday", 0), orth("Orthodox Easter Monday", 1), LABOUR, orth("Whit Monday", 50), ASSUMPTION, f("Ochi Day", 10, 28), XMAS, f("Synaxis of the Mother of God", 12, 26)],
  },
  HU: {
    name: "Hungary",
    rules: [NEW_YEAR, f("National Day", 3, 15), { ...GOOD_FRI, from: 2017 }, EASTER, EASTER_MON(), LABOUR, WHITSUN, WHIT_MON, f("State Foundation Day", 8, 20), f("National Day", 10, 23), ALL_SAINTS, XMAS, f("Second day of Christmas", 12, 26)],
  },
  IE: {
    name: "Ireland",
    rules: [
      // No substitute days: a weekend public holiday gives no legal right to the next working day off
      // (Organisation of Working Time Act 1997).
      f("New Year's Day", 1, 1),
      { name: "St Brigid's Day", from: 2023, custom: (y) => (new Date(Date.UTC(y, 1, 1)).getUTCDay() === FRI ? [2, 1] : firstWeekdayOnOrAfter(y, 2, 1, MON)) },
      f("St Patrick's Day", 3, 17), EASTER_MON(),
      { name: "May bank holiday", nth: [5, MON, 1] }, { name: "June bank holiday", nth: [6, MON, 1] },
      { name: "August bank holiday", nth: [8, MON, 1] }, { name: "October bank holiday", nth: [10, MON, -1] },
      f("Christmas Day", 12, 25), f("St Stephen's Day", 12, 26),
    ],
    oneOff: { 2022: { add: [[3, 18, "Day of Remembrance and Recognition"]] } },
  },
  IT: {
    name: "Italy",
    rules: [NEW_YEAR, EPIPHANY, EASTER, EASTER_MON(), f("Liberation Day", 4, 25), LABOUR, f("Republic Day", 6, 2), ASSUMPTION, f("St Francis of Assisi", 10, 4, { from: 2026 }), ALL_SAINTS, IMMACULATE, XMAS, ST_STEPHEN],
  },
  LV: {
    name: "Latvia",
    rules: [
      NEW_YEAR, GOOD_FRI, EASTER, EASTER_MON(), LABOUR, f("Restoration of Independence Day", 5, 4, { sub: "weekend" }), WHITSUN,
      f("Midsummer Eve", 6, 23), f("Midsummer Day", 6, 24), f("Proclamation Day", 11, 18, { sub: "weekend" }), XMAS_EVE, XMAS, f("Second day of Christmas", 12, 26), NYE,
    ],
  },
  LT: {
    name: "Lithuania",
    rules: [
      NEW_YEAR, f("Restoration of the State Day", 2, 16), f("Restoration of Independence Day", 3, 11), EASTER, EASTER_MON(), LABOUR,
      { name: "Mother's Day", nth: [5, 0, 1] }, { name: "Father's Day", nth: [6, 0, 1] }, f("St John's Day", 6, 24), f("Statehood Day", 7, 6),
      ASSUMPTION, ALL_SAINTS, f("All Souls' Day", 11, 2, { from: 2020 }), f("Christmas Eve", 12, 24, { from: 2020 }), XMAS, f("Second day of Christmas", 12, 26),
    ],
  },
  LU: { name: "Luxembourg", rules: [NEW_YEAR, EASTER_MON(), LABOUR, f("Europe Day", 5, 9, { from: 2019 }), ASCENSION, WHIT_MON, f("National Day", 6, 23), ASSUMPTION, ALL_SAINTS, XMAS, ST_STEPHEN] },
  MT: {
    name: "Malta",
    rules: [NEW_YEAR, f("St Paul's Shipwreck", 2, 10), f("St Joseph's Day", 3, 19), f("Freedom Day", 3, 31), GOOD_FRI, LABOUR, f("Sette Giugno", 6, 7), f("St Peter and St Paul", 6, 29), ASSUMPTION, f("Victory Day", 9, 8), f("Independence Day", 9, 21), IMMACULATE, f("Republic Day", 12, 13), XMAS],
  },
  NL: {
    name: "Netherlands",
    rules: [
      NEW_YEAR, EASTER, EASTER_MON(),
      { name: "King's Day", from: 2014, custom: (y) => (new Date(Date.UTC(y, 3, 27)).getUTCDay() === 0 ? [4, 26] : [4, 27]) },
      { name: "Queen's Day", until: 2013, custom: (y) => (new Date(Date.UTC(y, 3, 30)).getUTCDay() === 0 ? [4, 29] : [4, 30]) },
      { name: "Liberation Day (lustrum)", custom: (y) => (y % 5 === 0 ? [5, 5] : null) },
      ASCENSION, WHITSUN, WHIT_MON, XMAS, f("Second day of Christmas", 12, 26),
    ],
  },
  PL: {
    name: "Poland",
    rules: [NEW_YEAR, EPIPHANY, EASTER, EASTER_MON(), LABOUR, f("Constitution Day", 5, 3), WHITSUN, CORPUS, ASSUMPTION, ALL_SAINTS, f("Independence Day", 11, 11), f("Christmas Eve", 12, 24, { from: 2025 }), XMAS, f("Second day of Christmas", 12, 26)],
  },
  PT: {
    name: "Portugal",
    rules: [
      NEW_YEAR, GOOD_FRI, EASTER, f("Freedom Day", 4, 25), LABOUR, { ...CORPUS, until: 2012 }, { ...CORPUS, from: 2016 }, f("Portugal Day", 6, 10), ASSUMPTION,
      f("Republic Day", 10, 5, { until: 2012 }), f("Republic Day", 10, 5, { from: 2016 }), f("All Saints' Day", 11, 1, { until: 2012 }), f("All Saints' Day", 11, 1, { from: 2016 }),
      f("Restoration of Independence", 12, 1, { until: 2012 }), f("Restoration of Independence", 12, 1, { from: 2016 }), IMMACULATE, XMAS,
    ],
  },
  RO: {
    name: "Romania",
    rules: [
      NEW_YEAR, f("Day after New Year's Day", 1, 2), f("Epiphany", 1, 6, { from: 2024 }), f("St John the Baptist", 1, 7, { from: 2024 }), f("Union Day", 1, 24, { from: 2017 }),
      { ...orth("Orthodox Good Friday", -2), from: 2018 }, orth("Orthodox Easter Sunday", 0), orth("Orthodox Easter Monday", 1), LABOUR,
      f("Children's Day", 6, 1, { from: 2017 }), orth("Orthodox Whit Sunday", 49), orth("Orthodox Whit Monday", 50), ASSUMPTION,
      f("St Bastian's Day", 11, 30), f("National Day", 12, 1), XMAS, f("Second day of Christmas", 12, 26),
    ],
  },
  SK: {
    name: "Slovakia",
    rules: [
      f("Republic Day", 1, 1), EPIPHANY, GOOD_FRI, EASTER_MON(), LABOUR, f("Victory over Fascism Day", 5, 8), f("Saints Cyril and Methodius Day", 7, 5),
      f("Slovak National Uprising Day", 8, 29), f("Constitution Day", 9, 1, { until: 2023 }), f("Our Lady of Seven Sorrows", 9, 15), ALL_SAINTS,
      f("Struggle for Freedom and Democracy Day", 11, 17, { until: 2024 }), XMAS_EVE, XMAS, ST_STEPHEN,
    ],
    // Act 241/1993 as amended by 530/2023 and 261/2025; §4b makes these two working days in this year only.
    oneOff: { 2026: { remove: ["Victory over Fascism Day", "Our Lady of Seven Sorrows"] } },
  },
  SI: {
    name: "Slovenia",
    rules: [NEW_YEAR, f("New Year holiday", 1, 2), f("Prešeren Day", 2, 8), EASTER, EASTER_MON(), f("Day of Uprising Against Occupation", 4, 27), LABOUR, f("Labour Day (2nd)", 5, 2), WHITSUN, f("Statehood Day", 6, 25), ASSUMPTION, f("Reformation Day", 10, 31), f("Remembrance Day", 11, 1), XMAS, f("Independence and Unity Day", 12, 26)],
  },
  ES: { name: "Spain (national days only)", rules: [NEW_YEAR, EPIPHANY, GOOD_FRI, LABOUR, ASSUMPTION, f("National Day", 10, 12), ALL_SAINTS, f("Constitution Day", 12, 6), IMMACULATE, XMAS] },
  SE: {
    name: "Sweden",
    rules: [
      NEW_YEAR, EPIPHANY, GOOD_FRI, EASTER, EASTER_MON(), f("May Day", 5, 1), ASCENSION, WHITSUN, f("National Day", 6, 6),
      { name: "Midsummer Eve (de facto)", onOrAfter: [6, 19, FRI] }, { name: "Midsummer Day", onOrAfter: [6, 20, SAT] },
      { name: "All Saints' Day", onOrAfter: [10, 31, SAT] }, f("Christmas Eve (de facto)", 12, 24), XMAS, ST_STEPHEN, f("New Year's Eve (de facto)", 12, 31),
    ],
  },
};

export const REGION_CODES = Object.keys(REGIONS).sort();
export const isRegion = (code: string): boolean => Object.prototype.hasOwnProperty.call(REGIONS, code);

/** [month 1-12, day]. Anonymous Gregorian algorithm. */
export function westernEaster(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 19 * l) / 433);
  const month = Math.floor((h + l - 7 * m + 90) / 25);
  const day = (h + l - 7 * m + 33 * month + 19) % 32;
  return [month, day];
}

/** In the Gregorian calendar: Meeus' Julian algorithm plus the Julian to Gregorian gap. */
export function orthodoxEaster(y: number): [number, number] {
  const a = y % 4, b = y % 7, c = y % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31);
  const day = ((d + e + 114) % 31) + 1;
  const gap = Math.floor(y / 100) - Math.floor(y / 400) - 2; // 13 days for 1900–2099
  const t = new Date(Date.UTC(y, month - 1, day + gap));
  return [t.getUTCMonth() + 1, t.getUTCDate()];
}

const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.toISOString().slice(0, 10);
};
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

function firstWeekdayOnOrAfter(y: number, m: number, d: number, wd: number): [number, number] {
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + ((wd - t.getUTCDay() + 7) % 7));
  return [t.getUTCMonth() + 1, t.getUTCDate()];
}

function nthWeekday(y: number, m: number, wd: number, n: number): [number, number] {
  if (n > 0) {
    const [mm, dd] = firstWeekdayOnOrAfter(y, m, 1, wd);
    return [mm, dd + 7 * (n - 1)];
  }
  const last = new Date(Date.UTC(y, m, 0)); // last day of month m
  last.setUTCDate(last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7));
  return [m, last.getUTCDate()];
}

export interface HolidayDay { date: string; name: string }

export function regionHolidays(code: string, year: number): HolidayDay[] {
  const region = REGIONS[code];
  if (!region) throw new Error(`unknown holiday region ${code}`);
  const removed = new Set(region.oneOff?.[year]?.remove ?? []);
  const base: Array<HolidayDay & { sub?: Sub }> = [];
  for (const r of region.rules) {
    if ((r.from !== undefined && year < r.from) || (r.until !== undefined && year > r.until) || removed.has(r.name)) continue;
    let md: [number, number] | null;
    if ("fixed" in r) md = r.fixed;
    else if ("easter" in r) {
      const [em, ed] = r.orthodox ? orthodoxEaster(year) : westernEaster(year);
      const t = new Date(Date.UTC(year, em - 1, ed + r.easter));
      md = [t.getUTCMonth() + 1, t.getUTCDate()];
    } else if ("nth" in r) md = nthWeekday(year, r.nth[0], r.nth[1], r.nth[2]);
    else if ("onOrAfter" in r) md = firstWeekdayOnOrAfter(year, r.onOrAfter[0], r.onOrAfter[1], r.onOrAfter[2]);
    else md = r.custom(year);
    if (md) base.push({ date: iso(year, md[0], md[1]), name: r.name, sub: r.sub });
  }
  for (const [m, d, name] of region.oneOff?.[year]?.add ?? []) base.push({ date: iso(year, m, d), name });
  base.sort((a, b) => a.date.localeCompare(b.date));

  // Substitute days, in date order, each onto the next free day.
  const taken = new Set(base.map((h) => h.date));
  const out: HolidayDay[] = base.map(({ date, name }) => ({ date, name }));
  for (const h of base) {
    const wd = weekday(h.date);
    const moves = h.sub === "weekend" ? wd === 0 || wd === 6 : h.sub === "sunday" ? wd === 0 : false;
    if (!moves) continue;
    let d = nextDay(h.date);
    if (h.sub === "sunday" && taken.has(d)) continue;
    while (taken.has(d) || (h.sub === "weekend" && (weekday(d) === 0 || weekday(d) === 6))) d = nextDay(d);
    taken.add(d);
    out.push({ date: d, name: `${h.name} (substitute day)` });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}
