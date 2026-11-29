/**
 * Saved views (runtime configurability; Corwin): a saved view is a name
 * for a list's own URL query. Reopening one gives back exactly what was on
 * screen, and every filter, sort and layout a list keeps in its address works
 * in a view for free. This file says which lists have views and which of their
 * params a view keeps.
 *
 * Pure and client-safe: the Views menu reads it in the browser, the service
 * and the MCP tools on the server.
 */

/**
 * Each list's own params, in the order a view writes them. `page` is never
 * kept: a view opens on page one, nor is a board's `cards`, which Show more
 * raises. `group` is the field a board groups by (Corwin), `date` the
 * one a calendar lays the list out on; its `month` and `week` are
 * not kept, so a view opens on today's month. `calc` the totals under a
 * table's columns (Corwin). `fields` a board's card fields and `total`
 * what it adds up under each column (Corwin). `keepEmpty`
 * names a param whose empty value is a choice rather than no filter: on Leads
 * `status=` is All statuses, while no `status` at all is the To work default.
 */
export const VIEW_LISTS = {
  leads: {
    path: "/leads",
    params: ["q", "status", "source", "leadSource", "owner", "region", "stageReached", "inventoryStage", "realOnly", "sort", "dir", "view", "group", "date", "calc", "fields", "total"],
    keepEmpty: ["status"],
  },
  deals: {
    path: "/deals",
    // `sort`/`dir` are the table's (Corwin): it sorts in the browser, from the address.
    params: ["q", "pipeline", "status", "stage", "owner", "source", "focus", "partner", "unconfirmed", "view", "group", "sort", "dir", "date", "calc", "fields"],
    keepEmpty: [],
  },
  contacts: {
    path: "/contacts",
    params: ["q", "people", "source", "companyId", "region", "archived", "hasOpenDeals", "sort", "dir", "view", "group", "date", "calc", "fields", "total"],
    keepEmpty: [],
  },
  companies: {
    path: "/companies",
    params: ["q", "hasOpenDeals", "noContacts", "region", "sort", "dir", "view", "group", "date", "calc", "fields", "total"],
    keepEmpty: [],
  },
  tasks: {
    path: "/tasks",
    params: ["q", "status", "due", "owner", "kind", "sla", "view", "date"],
    keepEmpty: [],
  },
  // Corwin,. Keyed by their page, so a pinned view sits under it in the sidebar.
  partnerLeads: {
    path: "/partner-leads",
    params: ["q", "status", "kind", "next", "owner", "region", "sort", "dir", "view"],
    // As on Leads: `status=` is All, no `status` the To work default.
    keepEmpty: ["status"],
  },
  partners: {
    path: "/partners",
    params: ["q", "status", "kind", "agreement", "owner", "region", "sort", "dir", "view"],
    keepEmpty: [],
  },
} as const satisfies Record<string, { path: string; params: readonly string[]; keepEmpty: readonly string[] }>;

/**
 * The lists filtered by an admin's own fields (Corwin, Opportunities,
 * Partners and Partnership leads): their `cf.<key>` params are kept
 * too, after the list's own, by key. The service checks each against the
 * record type's fields.
 */
const CUSTOM_PARAMS: ReadonlySet<string> = new Set(["leads", "contacts", "companies", "deals", "partners", "partnerLeads"]);
const isCustomParam = (list: string, key: string) => CUSTOM_PARAMS.has(list) && /^cf\.[a-z][a-z0-9_]{0,39}$/.test(key);

export type ViewList = keyof typeof VIEW_LISTS;
export const VIEW_LIST_KEYS = Object.keys(VIEW_LISTS) as ViewList[];

export function isViewList(value: unknown): value is ViewList {
  return typeof value === "string" && Object.hasOwn(VIEW_LISTS, value);
}

/** Where a list is, never what it is: the page, a board's Show more, the calendar's month and week. */
const NEVER_KEPT = ["page", "cards", "month", "week"];

/** The longest query a view keeps (the column's CHECK). */
export const MAX_VIEW_QUERY = 2000;

/**
 * A list's query as a view keeps it: only the list's own params, in the list's
 * order, without the page, and an empty value only where it is a choice.
 * `unknown` names every other param, so a caller can be told rather than
 * quietly ignored. The list's own path in front ("/leads?owner=…") is read as
 * its query; no other path is.
 */
export function viewQuery(list: ViewList, raw: string | URLSearchParams): { query: string; unknown: string[] } {
  const spec = VIEW_LISTS[list];
  let input = raw;
  if (typeof input === "string") {
    const text = input.trim();
    input = new URLSearchParams(text.startsWith(`${spec.path}?`) ? text.slice(spec.path.length + 1) : text.replace(/^\?/, ""));
  }
  const own = spec.params as readonly string[];
  const empty = spec.keepEmpty as readonly string[];
  const keys = [...new Set(input.keys())];
  const unknown = keys.filter((key) => !NEVER_KEPT.includes(key) && !own.includes(key) && !isCustomParam(list, key));
  const out = new URLSearchParams();
  for (const key of [...own, ...keys.filter((key) => isCustomParam(list, key)).sort()]) {
    const value = input.get(key);
    if (value === null || (value === "" && !empty.includes(key))) continue;
    out.set(key, value);
  }
  return { query: out.toString(), unknown };
}

/** Where a view opens: its list with its query. */
export function viewHref(list: ViewList, query: string): string {
  return query ? `${VIEW_LISTS[list].path}?${query}` : VIEW_LISTS[list].path;
}

/** The first of `views` showing exactly what this address shows, if any. */
export function viewShowing<T extends { query: string }>(list: ViewList, search: string | URLSearchParams, views: readonly T[]): T | undefined {
  const here = viewQuery(list, search).query;
  return views.find((view) => viewQuery(list, view.query).query === here);
}

/** What each kept param is called in a view's suggested name. */
const PARAM_NAMES: Record<string, string> = {
  q: "Search", status: "Status", source: "Source", leadSource: "Lead source", owner: "Owner", region: "Region",
  stageReached: "Reached", inventoryStage: "Stage", realOnly: "Real leads only", pipeline: "Pipeline", stage: "Stage",
  focus: "Focus", partner: "Partner", unconfirmed: "Unconfirmed", companyId: "Company", archived: "Archived",
  hasOpenDeals: "Open opportunities", noContacts: "No contacts", due: "Due", kind: "Kind", sla: "SLA", next: "Next",
  agreement: "Agreement",
};
/** How a list is laid out rather than what it shows: named only when nothing is filtered. */
const LAYOUT_PARAMS = new Set(["sort", "dir", "view", "group", "date", "calc", "fields", "total"]);
const words = (text: string) => {
  const spaced = text.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/**
 * The name a new view gets from what it filters (Corwin: "Save as new
 * view" fills the name in, e.g. "Owner: Bastian · Status: Contacted"), so one
 * click saves it; it is renamed on its tab. `labels` turns a value into the
 * word the list shows for it (an owner's id into their name); any other value
 * is spelled out from its key. A view that only lays the list out is named
 * after that, and one that changes nothing is "Everything". At most 60 characters.
 */
export function viewName(list: ViewList, query: string, labels: Record<string, Record<string, string>> = {}): string {
  const params = new URLSearchParams(viewQuery(list, query).query);
  const filters: string[] = [];
  const layout: string[] = [];
  // Whose first: "Owner: Bastian · Status: Contacted" reads as Bastian's list.
  const entries = [...params].sort(([a], [b]) => Number(b === "owner") - Number(a === "owner"));
  for (const [key, value] of entries) {
    if (LAYOUT_PARAMS.has(key)) {
      if (key === "view") layout.push(words(value));
      else if (key === "sort") layout.push(`Sorted by ${words(value).toLowerCase()}`);
      else if (key === "group") layout.push(`By ${words(value).toLowerCase()}`);
      continue;
    }
    const name = PARAM_NAMES[key] ?? words(key.replace(/^cf\./, ""));
    if (key === "q") filters.push(`“${value}”`);
    else if (value === "") filters.push(`Any ${name.toLowerCase()}`);
    else if (value === "1" || value === "true") filters.push(name);
    else filters.push(`${name}: ${labels[key]?.[value] ?? words(value)}`);
  }
  const name = (filters.length ? filters : layout).join(" · ") || "Everything";
  return name.length > 60 ? `${name.slice(0, 59).trimEnd()}…` : name;
}
