/**
 * ISO 3166-1 alpha-2 codes; the point is approximate, for a pin, never a boundary. Names are written here
 * rather than read from Intl.DisplayNames, so the server and every browser draw the same words.
 * Client-safe.
 */

/** code, name, latitude, longitude. */
const TABLE: ReadonlyArray<readonly [string, string, number, number]> = [
  ["AD", "Andorra", 42.5, 1.6], ["AE", "United Arab Emirates", 23.4, 53.8], ["AF", "Afghanistan", 33.9, 67.7],
  ["AG", "Antigua and Barbuda", 17.1, -61.8], ["AI", "Anguilla", 18.2, -63.1], ["AL", "Albania", 41.2, 20.2],
  ["AM", "Armenia", 40.1, 45.0], ["AO", "Angola", -11.2, 17.9], ["AQ", "Antarctica", -75.0, 0.0],
  ["AR", "Argentina", -38.4, -63.6], ["AS", "American Samoa", -14.3, -170.7], ["AT", "Austria", 47.5, 14.6],
  ["AU", "Australia", -25.3, 133.8], ["AW", "Aruba", 12.5, -70.0], ["AX", "Åland Islands", 60.2, 20.0],
  ["AZ", "Azerbaijan", 40.1, 47.6], ["BA", "Bosnia and Herzegovina", 43.9, 17.7], ["BB", "Barbados", 13.2, -59.5],
  ["BD", "Bangladesh", 23.7, 90.4], ["BE", "Belgium", 50.5, 4.5], ["BF", "Burkina Faso", 12.2, -1.6],
  ["BG", "Bulgaria", 42.7, 25.5], ["BH", "Bahrain", 26.0, 50.6], ["BI", "Burundi", -3.4, 29.9],
  ["BJ", "Benin", 9.3, 2.3], ["BL", "St Barthélemy", 17.9, -62.8], ["BM", "Bermuda", 32.3, -64.8],
  ["BN", "Brunei", 4.5, 114.7], ["BO", "Bolivia", -16.3, -63.6], ["BQ", "Caribbean Netherlands", 12.2, -68.3],
  ["BR", "Brazil", -14.2, -51.9], ["BS", "Bahamas", 25.0, -77.4], ["BT", "Bhutan", 27.5, 90.4],
  ["BV", "Bouvet Island", -54.4, 3.4], ["BW", "Botswana", -22.3, 24.7], ["BY", "Belarus", 53.7, 28.0],
  ["BZ", "Belize", 17.2, -88.5], ["CA", "Canada", 56.1, -106.3], ["CC", "Cocos (Keeling) Islands", -12.2, 96.9],
  ["CD", "Congo (DRC)", -4.0, 21.8], ["CF", "Central African Republic", 6.6, 20.9], ["CG", "Congo", -0.2, 15.8],
  ["CH", "Switzerland", 46.8, 8.2], ["CI", "Côte d’Ivoire", 7.5, -5.5], ["CK", "Cook Islands", -21.2, -159.8],
  ["CL", "Chile", -35.7, -71.5], ["CM", "Cameroon", 7.4, 12.4], ["CN", "China", 35.9, 104.2],
  ["CO", "Colombia", 4.6, -74.3], ["CR", "Costa Rica", 9.7, -83.8], ["CU", "Cuba", 21.5, -77.8],
  ["CV", "Cape Verde", 16.0, -24.0], ["CW", "Curaçao", 12.2, -69.0], ["CX", "Christmas Island", -10.4, 105.7],
  ["CY", "Cyprus", 35.1, 33.4], ["CZ", "Czechia", 49.8, 15.5], ["DE", "Germany", 51.2, 10.5],
  ["DJ", "Djibouti", 11.8, 42.6], ["DK", "Denmark", 56.3, 9.5], ["DM", "Dominica", 15.4, -61.4],
  ["DO", "Dominican Republic", 18.7, -70.2], ["DZ", "Algeria", 28.0, 1.7], ["EC", "Ecuador", -1.8, -78.2],
  ["EE", "Estonia", 58.6, 25.0], ["EG", "Egypt", 26.8, 30.8], ["EH", "Western Sahara", 24.2, -12.9],
  ["ER", "Eritrea", 15.2, 39.8], ["ES", "Spain", 40.5, -3.7], ["ET", "Ethiopia", 9.1, 40.5],
  ["FI", "Finland", 61.9, 25.7], ["FJ", "Fiji", -17.7, 178.1], ["FK", "Falkland Islands", -51.8, -59.5],
  ["FM", "Micronesia", 7.4, 150.6], ["FO", "Faroe Islands", 61.9, -6.9], ["FR", "France", 46.2, 2.2],
  ["GA", "Gabon", -0.8, 11.6], ["GB", "United Kingdom", 54.0, -2.5], ["GD", "Grenada", 12.1, -61.7],
  ["GE", "Georgia", 42.3, 43.4], ["GF", "French Guiana", 3.9, -53.1], ["GG", "Guernsey", 49.5, -2.6],
  ["GH", "Ghana", 7.9, -1.0], ["GI", "Gibraltar", 36.1, -5.4], ["GL", "Greenland", 71.7, -42.6],
  ["GM", "Gambia", 13.4, -15.3], ["GN", "Guinea", 9.9, -9.7], ["GP", "Guadeloupe", 16.3, -61.6],
  ["GQ", "Equatorial Guinea", 1.7, 10.3], ["GR", "Greece", 39.1, 21.8], ["GS", "South Georgia and South Sandwich Islands", -54.4, -36.6],
  ["GT", "Guatemala", 15.8, -90.2], ["GU", "Guam", 13.4, 144.8], ["GW", "Guinea-Bissau", 11.8, -15.2],
  ["GY", "Guyana", 4.9, -58.9], ["HK", "Hong Kong", 22.4, 114.1], ["HM", "Heard and McDonald Islands", -53.1, 73.5],
  ["HN", "Honduras", 15.2, -86.2], ["HR", "Croatia", 45.1, 15.2], ["HT", "Haiti", 19.0, -72.3],
  ["HU", "Hungary", 47.2, 19.5], ["ID", "Indonesia", -0.8, 113.9], ["IE", "Ireland", 53.4, -8.2],
  ["IL", "Israel", 31.0, 34.9], ["IM", "Isle of Man", 54.2, -4.5], ["IN", "India", 20.6, 79.0],
  ["IO", "British Indian Ocean Territory", -6.3, 71.9], ["IQ", "Iraq", 33.2, 43.7], ["IR", "Iran", 32.4, 53.7],
  ["IS", "Iceland", 64.9, -19.0], ["IT", "Italy", 41.9, 12.6], ["JE", "Jersey", 49.2, -2.1],
  ["JM", "Jamaica", 18.1, -77.3], ["JO", "Jordan", 30.6, 36.2], ["JP", "Japan", 36.2, 138.3],
  ["KE", "Kenya", 0.0, 37.9], ["KG", "Kyrgyzstan", 41.2, 74.8], ["KH", "Cambodia", 12.6, 105.0],
  ["KI", "Kiribati", 1.4, 173.0], ["KM", "Comoros", -11.9, 43.9], ["KN", "St Kitts and Nevis", 17.4, -62.8],
  ["KP", "North Korea", 40.3, 127.5], ["KR", "South Korea", 35.9, 127.8], ["KW", "Kuwait", 29.3, 47.5],
  ["KY", "Cayman Islands", 19.3, -81.3], ["KZ", "Kazakhstan", 48.0, 66.9], ["LA", "Laos", 19.9, 102.5],
  ["LB", "Lebanon", 33.9, 35.9], ["LC", "St Lucia", 13.9, -61.0], ["LI", "Liechtenstein", 47.2, 9.6],
  ["LK", "Sri Lanka", 7.9, 80.8], ["LR", "Liberia", 6.4, -9.4], ["LS", "Lesotho", -29.6, 28.2],
  ["LT", "Lithuania", 55.2, 23.9], ["LU", "Luxembourg", 49.8, 6.1], ["LV", "Latvia", 56.9, 24.6],
  ["LY", "Libya", 26.3, 17.2], ["MA", "Morocco", 31.8, -7.1], ["MC", "Monaco", 43.7, 7.4],
  ["MD", "Moldova", 47.4, 28.4], ["ME", "Montenegro", 42.7, 19.4], ["MF", "St Martin", 18.1, -63.1],
  ["MG", "Madagascar", -18.8, 46.9], ["MH", "Marshall Islands", 7.1, 171.2], ["MK", "North Macedonia", 41.6, 21.7],
  ["ML", "Mali", 17.6, -4.0], ["MM", "Myanmar (Burma)", 21.9, 96.0], ["MN", "Mongolia", 46.9, 103.8],
  ["MO", "Macao", 22.2, 113.5], ["MP", "Northern Mariana Islands", 15.1, 145.7], ["MQ", "Martinique", 14.6, -61.0],
  ["MR", "Mauritania", 21.0, -10.9], ["MS", "Montserrat", 16.7, -62.2], ["MT", "Malta", 35.9, 14.4],
  ["MU", "Mauritius", -20.3, 57.6], ["MV", "Maldives", 3.2, 73.2], ["MW", "Malawi", -13.3, 34.3],
  ["MX", "Mexico", 23.6, -102.6], ["MY", "Malaysia", 4.2, 102.0], ["MZ", "Mozambique", -18.7, 35.5],
  ["NA", "Namibia", -23.0, 18.5], ["NC", "New Caledonia", -20.9, 165.6], ["NE", "Niger", 17.6, 8.1],
  ["NF", "Norfolk Island", -29.0, 168.0], ["NG", "Nigeria", 9.1, 8.7], ["NI", "Nicaragua", 12.9, -85.2],
  ["NL", "Netherlands", 52.1, 5.3], ["NO", "Norway", 60.5, 8.5], ["NP", "Nepal", 28.4, 84.1],
  ["NR", "Nauru", -0.5, 166.9], ["NU", "Niue", -19.1, -169.9], ["NZ", "New Zealand", -40.9, 174.9],
  ["OM", "Oman", 21.5, 55.9], ["PA", "Panama", 8.5, -80.8], ["PE", "Peru", -9.2, -75.0],
  ["PF", "French Polynesia", -17.7, -149.4], ["PG", "Papua New Guinea", -6.3, 143.9], ["PH", "Philippines", 12.9, 121.8],
  ["PK", "Pakistan", 30.4, 69.3], ["PL", "Poland", 51.9, 19.1], ["PM", "St Pierre and Miquelon", 46.9, -56.3],
  ["PN", "Pitcairn Islands", -24.7, -127.4], ["PR", "Puerto Rico", 18.2, -66.6], ["PS", "Palestinian Territories", 31.9, 35.2],
  ["PT", "Portugal", 39.4, -8.2], ["PW", "Palau", 7.5, 134.6], ["PY", "Paraguay", -23.4, -58.4],
  ["QA", "Qatar", 25.4, 51.2], ["RE", "Réunion", -21.1, 55.5], ["RO", "Romania", 45.9, 25.0],
  ["RS", "Serbia", 44.0, 21.0], ["RU", "Russia", 61.5, 105.3], ["RW", "Rwanda", -1.9, 29.9],
  ["SA", "Saudi Arabia", 23.9, 45.1], ["SB", "Solomon Islands", -9.6, 160.2], ["SC", "Seychelles", -4.7, 55.5],
  ["SD", "Sudan", 12.9, 30.2], ["SE", "Sweden", 60.1, 18.6], ["SG", "Singapore", 1.4, 103.8],
  ["SH", "St Helena", -15.9, -5.7], ["SI", "Slovenia", 46.2, 15.0], ["SJ", "Svalbard and Jan Mayen", 77.6, 23.7],
  ["SK", "Slovakia", 48.7, 19.7], ["SL", "Sierra Leone", 8.5, -11.8], ["SM", "San Marino", 43.9, 12.5],
  ["SN", "Senegal", 14.5, -14.5], ["SO", "Somalia", 5.2, 46.2], ["SR", "Suriname", 3.9, -56.0],
  ["SS", "South Sudan", 6.9, 31.3], ["ST", "São Tomé and Príncipe", 0.2, 6.6], ["SV", "El Salvador", 13.8, -88.9],
  ["SX", "Sint Maarten", 18.0, -63.1], ["SY", "Syria", 34.8, 39.0], ["SZ", "Eswatini", -26.5, 31.5],
  ["TC", "Turks and Caicos Islands", 21.7, -71.8], ["TD", "Chad", 15.5, 18.7], ["TF", "French Southern Territories", -49.3, 69.3],
  ["TG", "Togo", 8.6, 0.8], ["TH", "Thailand", 15.9, 101.0], ["TJ", "Tajikistan", 38.9, 71.3],
  ["TK", "Tokelau", -9.2, -171.8], ["TL", "Timor-Leste", -8.9, 125.7], ["TM", "Turkmenistan", 39.0, 59.6],
  ["TN", "Tunisia", 33.9, 9.5], ["TO", "Tonga", -21.2, -175.2], ["TR", "Türkiye", 39.0, 35.2],
  ["TT", "Trinidad and Tobago", 10.7, -61.2], ["TV", "Tuvalu", -7.1, 177.6], ["TW", "Taiwan", 23.7, 121.0],
  ["TZ", "Tanzania", -6.4, 34.9], ["UA", "Ukraine", 48.4, 31.2], ["UG", "Uganda", 1.4, 32.3],
  ["UM", "US Outlying Islands", 19.3, 166.6], ["US", "United States", 39.8, -98.6], ["UY", "Uruguay", -32.5, -55.8],
  ["UZ", "Uzbekistan", 41.4, 64.6], ["VA", "Vatican City", 41.9, 12.5], ["VC", "St Vincent and the Grenadines", 13.3, -61.2],
  ["VE", "Venezuela", 6.4, -66.6], ["VG", "British Virgin Islands", 18.4, -64.6], ["VI", "US Virgin Islands", 18.3, -64.9],
  ["VN", "Vietnam", 14.1, 108.3], ["VU", "Vanuatu", -15.4, 167.0], ["WF", "Wallis and Futuna", -13.8, -177.2],
  ["WS", "Samoa", -13.8, -172.1], ["XK", "Kosovo", 42.6, 20.9], ["YE", "Yemen", 15.6, 48.5],
  ["YT", "Mayotte", -12.8, 45.2], ["ZA", "South Africa", -30.6, 22.9], ["ZM", "Zambia", -13.1, 27.8],
  ["ZW", "Zimbabwe", -19.0, 29.2],
];

export interface Country { code: string; name: string; lat: number; lng: number }
export const COUNTRIES: readonly Country[] = TABLE.map(([code, name, lat, lng]) => ({ code, name, lat, lng }));
const BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));
/** Names and everyday short forms, lower case. */
const BY_NAME = new Map<string, string>([
  ...COUNTRIES.map((c) => [c.name.toLowerCase(), c.code] as [string, string]),
  ["uk", "GB"], ["great britain", "GB"], ["britain", "GB"], ["england", "GB"], ["scotland", "GB"], ["wales", "GB"], ["northern ireland", "GB"],
  ["usa", "US"], ["united states of america", "US"], ["america", "US"], ["uae", "AE"], ["turkey", "TR"], ["czech republic", "CZ"],
  ["holland", "NL"], ["the netherlands", "NL"], ["russian federation", "RU"], ["korea", "KR"], ["republic of korea", "KR"],
  ["ivory coast", "CI"], ["cote d'ivoire", "CI"], ["côte d'ivoire", "CI"], ["myanmar", "MM"], ["burma", "MM"], ["swaziland", "SZ"],
  ["macedonia", "MK"], ["democratic republic of the congo", "CD"], ["drc", "CD"], ["vatican", "VA"], ["palestine", "PS"],
]);

export const countryName = (code: string): string => BY_CODE.get(code)?.name ?? code;

/** "GB", "gb", "United Kingdom" and "UK" all give "GB"; null when it isn't a country. */
export function parseCountry(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  const up = s.toUpperCase();
  if (BY_CODE.has(up)) return up;
  return BY_NAME.get(s.toLowerCase().replace(/\s+/g, " ")) ?? null;
}

export function flagOf(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
