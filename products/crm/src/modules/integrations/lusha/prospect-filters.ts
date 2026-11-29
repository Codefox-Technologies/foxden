/**
 * Lusha prospecting filter reference values — probed live 2026-08-12 from
 * `GET /prospecting/filters/*`. Client-safe (no server imports) so the filter
 * form can import them. Stable enums; if Lusha ever changes them, re-pull from the
 * discovery endpoints. Seniority is sent as numeric ids; the rest as their labels.
 */

export const SENIORITY_LEVELS: { id: number; label: string }[] = [
  { id: 10, label: "Founder" },
  { id: 9, label: "C-Suite" },
  { id: 8, label: "VP" },
  { id: 7, label: "Partner" },
  { id: 6, label: "Director" },
  { id: 5, label: "Manager" },
  { id: 4, label: "Senior" },
  { id: 3, label: "Entry" },
  { id: 2, label: "Intern" },
  { id: 1, label: "Other" },
];

export const DEPARTMENTS: string[] = [
  "Business Development",
  "Consulting",
  "Customer Service",
  "Engineering & Technical",
  "Finance",
  "General Management",
  "Health Care & Medical",
  "Human Resources",
  "Information Technology",
  "Legal",
  "Marketing",
  "Operations",
  "Other",
  "Product",
  "Research & Analytics",
  "Sales",
];

/** Lusha `industriesLabels` main-industry values (search key is `industriesLabels`). */
export const MAIN_INDUSTRIES: string[] = [
  "Hospitality",
  "Construction",
  "Community & Nonprofit Organizations",
  "Education",
  "Entertainment",
  "Farming, Ranching, Forestry",
  "Finance",
  "Government",
  "Healthcare",
  "Manufacturing",
  "Oil, Gas & Mining",
  "Business Services",
  "Real Estate",
  "Retail & Wholesale Trade",
  "Technology, Information & Media",
  "Transportation & Logistics",
  "Utilities",
];

/** Headcount buckets — the exact ranges Lusha's search accepts. The `value` encodes
 * `min-max` for the form; the open-ended top bucket is capped so the wire filter
 * stays `{min,max}`. */
export const COMPANY_SIZE_BUCKETS: { value: string; label: string; min: number; max: number }[] = [
  { value: "1-10", label: "1–10", min: 1, max: 10 },
  { value: "11-50", label: "11–50", min: 11, max: 50 },
  { value: "51-200", label: "51–200", min: 51, max: 200 },
  { value: "201-500", label: "201–500", min: 201, max: 500 },
  { value: "501-1000", label: "501–1,000", min: 501, max: 1000 },
  { value: "1001-5000", label: "1,001–5,000", min: 1001, max: 5000 },
  { value: "5001-10000", label: "5,001–10,000", min: 5001, max: 10000 },
  { value: "10001-100000", label: "10,001–100,000", min: 10001, max: 100000 },
  { value: "100001-100000000", label: "100,001+", min: 100001, max: 100000000 },
];
