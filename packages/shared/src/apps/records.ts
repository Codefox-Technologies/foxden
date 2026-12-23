/**
 * An address to the record it opens, and back. An address is a hint, never a permission: the reader still opens
 * the record through the product, as the person. A page behind a token (a form, a signing or a share link) must be
 * in no row, so its token never leaves the page. Dependency-free.
 */

import type { AppId } from "../contracts/events.ts";

export interface SuiteRecordType {
  /** A stable word for the kind of record ("deal", "blog-post"). */
  type: string;
  /** The same as a person says it. */
  noun: string;
  /**
   * `:id` in the path or as a query value. The first row of a type is the one links use. A page that moved keeps its
   * old row under the new one, so an old tab still says which record it shows.
   */
  path: string;
  /** The product's read-only tool that opens one (its own name, no prefix) and the argument the id goes in. */
  read?: { tool: string; arg: string; list?: true };
  /** The path holds a key or a slug a person chose, so any word passes, not only something shaped like an id. */
  slug?: true;
  /** The id inside what the path holds, where they differ. */
  id?: (part: string) => string | null;
}

/** A meeting's `/m/<title>-<suffix>` carries the id's own suffix (Arctic's `slugForMeeting`). */
const meetingId = (slug: string): string | null => {
  const suffix = /-([a-z0-9]{12})$/i.exec(slug)?.[1];
  return suffix ? `m_${suffix}` : null;
};

export const SUITE_RECORDS: Readonly<Partial<Record<AppId, readonly SuiteRecordType[]>>> = {
  fennec: [
    { type: "deal", noun: "deal", path: "/deals/:id", read: { tool: "get_deal", arg: "id" } },
    { type: "lead", noun: "lead", path: "/leads/:id", read: { tool: "get_lead", arg: "id" } },
    { type: "contact", noun: "contact", path: "/contacts/:id", read: { tool: "get_contact", arg: "id" } },
    { type: "company", noun: "company", path: "/companies/:id", read: { tool: "get_company", arg: "id" } },
    { type: "partner", noun: "partner", path: "/partners/:id", read: { tool: "get_partner", arg: "id" } },
    { type: "partner-lead", noun: "partner lead", path: "/partner-leads/:id", read: { tool: "get_partner_lead", arg: "id" } },
    { type: "task", noun: "task", path: "/tasks/:id", read: { tool: "get_task", arg: "taskId" } },
    { type: "quote", noun: "quote", path: "/quotes/:id", read: { tool: "get_quote", arg: "quoteId" } },
    { type: "dashboard", noun: "dashboard", path: "/dashboard/:id", read: { tool: "get_dashboard", arg: "dashboardId" } },
  ],
  recall: [
    { type: "meeting", noun: "meeting", path: "/?meeting=:id", read: { tool: "get_meeting", arg: "meeting_id" } },
    { type: "meeting", noun: "meeting", path: "/m/:id", read: { tool: "get_meeting", arg: "meeting_id" }, slug: true, id: meetingId },
  ],
  library: [
    { type: "page", noun: "page", path: "/p/:id", read: { tool: "read_page", arg: "page_id" } },
    { type: "room", noun: "room", path: "/rooms/:id", read: { tool: "read_room", arg: "room" } },
    { type: "space", noun: "space", path: "/s/:id", read: { tool: "list_pages", arg: "space" }, slug: true },
  ],
  corsac: [{ type: "document", noun: "document", path: "/documents/:id", read: { tool: "get_document", arg: "document_id" } }],
  pampas: [
    // `/forms/:id` has no page of its own: a link opens the builder, and any page inside the form is that form.
    { type: "form", noun: "form", path: "/forms/:id/build", read: { tool: "get_summary", arg: "formId" } },
    { type: "form", noun: "form", path: "/forms/:id", read: { tool: "get_summary", arg: "formId" } },
  ],
  cape: [
    { type: "call", noun: "call", path: "/calls/:id", read: { tool: "get_call", arg: "interactionId" } },
    { type: "contact", noun: "contact", path: "/contacts?contact=:id", read: { tool: "get_contact", arg: "contactId" } },
    { type: "contact", noun: "contact", path: "/contacts/:id", read: { tool: "get_contact", arg: "contactId" } },
  ],
  communications: [
    { type: "conversation", noun: "conversation", path: "/inbox?conversation=:id", read: { tool: "get_conversation", arg: "id" } },
  ],
  pulse: [{ type: "item", noun: "item", path: "/console/items/:id", read: { tool: "get_work_items", arg: "ids", list: true } }],
  management: [{ type: "person", noun: "person", path: "/people/:id", read: { tool: "get_person", arg: "identityId" } }],
  growth: [
    { type: "campaign", noun: "email", path: "/campaigns/:id", read: { tool: "get_campaign", arg: "campaign_id" } },
    { type: "journey", noun: "journey", path: "/journeys/:id", read: { tool: "get_journey", arg: "journey_id" } },
    { type: "post", noun: "post", path: "/posts/:id", read: { tool: "get_post", arg: "post_id" } },
    { type: "page", noun: "page", path: "/pages/:id", read: { tool: "get_page", arg: "page_id" } },
    { type: "blog-post", noun: "blog post", path: "/blog/:id", read: { tool: "get_blog_post", arg: "post_id" } },
    { type: "contact", noun: "contact", path: "/contacts/:id", read: { tool: "get_contact", arg: "contact_id" } },
    { type: "company", noun: "company", path: "/companies/:id" },
    { type: "segment", noun: "segment", path: "/segments/:id", read: { tool: "get_segment", arg: "segment_id" } },
    { type: "template", noun: "template", path: "/templates/:id" },
    { type: "sequence", noun: "outreach sequence", path: "/outreach/:id", read: { tool: "get_sequence", arg: "sequence_id" } },
    { type: "plan", noun: "campaign", path: "/plans/:id", read: { tool: "get_plan", arg: "plan_id" } },
    { type: "survey", noun: "survey", path: "/surveys/:id", read: { tool: "get_survey", arg: "survey_id" } },
    { type: "form", noun: "form", path: "/forms/:id" },
    { type: "site", noun: "site", path: "/sites/:id", read: { tool: "get_site", arg: "site_id" } },
    { type: "guide", noun: "guide", path: "/guides/:id", read: { tool: "get_guide", arg: "guide_id" } },
    { type: "inbox-item", noun: "inbox item", path: "/inbox/:id", read: { tool: "get_inbox_item", arg: "item_id" } },
    { type: "inbox-item", noun: "inbox item", path: "/inbox?open=:id", read: { tool: "get_inbox_item", arg: "item_id" } },
    { type: "report", noun: "report", path: "/results/reports/:id", read: { tool: "get_report", arg: "report_id" } },
  ],
  sechura: [
    { type: "record", noun: "record", path: "/records/:id", read: { tool: "get_record", arg: "record" } },
    { type: "board", noun: "board", path: "/b/:id", read: { tool: "find_records", arg: "board" }, slug: true },
    { type: "view", noun: "view", path: "/v/:id" },
    { type: "dashboard", noun: "dashboard", path: "/dashboards/:id" },
  ],
};

export interface SuiteRecord {
  app: AppId;
  type: string;
  noun: string;
  id: string;
}

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
/** An id carries a digit or an underscore in every product; `new`, `import` and `archive` beside it carry neither. */
const ID = /[0-9_]/;

const split = (path: string): { segments: string[]; query: URLSearchParams } => {
  const [before, after = ""] = path.split("#", 1)[0]!.split("?", 2) as [string, string?];
  return { segments: before.split("/").filter(Boolean), query: new URLSearchParams(after) };
};

/** Null for a list, a settings page or an unknown page. */
function match(app: AppId, path: string): { row: SuiteRecordType; record: SuiteRecord } | null {
  if (!path.startsWith("/") || path.startsWith("//") || path.length > 2_000) return null;
  const at = split(path);
  for (const row of SUITE_RECORDS[app] ?? []) {
    const want = split(row.path);
    if (want.segments.some((segment, i) => segment !== ":id" && segment !== at.segments[i])) continue;
    const param = [...want.query].find(([, value]) => value === ":id")?.[0];
    if (param && want.segments.length !== at.segments.length) continue;
    const part = param ? at.query.get(param) : at.segments[want.segments.indexOf(":id")];
    if (!part || !SAFE.test(part) || !(row.slug || ID.test(part))) continue;
    const id = row.id ? row.id(part) : part;
    if (id) return { row, record: { app, type: row.type, noun: row.noun, id } };
  }
  return null;
}

/** Null when none. A page inside a record (`/campaigns/:id/write`) is that record. */
export const recordAt = (app: AppId, path: string): SuiteRecord | null => match(app, path)?.record ?? null;

const rowOf = (app: AppId, type: string): SuiteRecordType | undefined => SUITE_RECORDS[app]?.find((row) => row.type === type);

/** Null for a kind or an id this does not know. */
export function recordPath(app: AppId, type: string, id: string): string | null {
  const row = rowOf(app, type);
  return row && SAFE.test(id) ? row.path.replace(":id", id) : null;
}

export function recordRead(record: SuiteRecord): { tool: string; args: Record<string, unknown> } | null {
  const read = rowOf(record.app, record.type)?.read;
  return read ? { tool: read.tool, args: { [read.arg]: read.list ? [record.id] : record.id } } : null;
}

/** `recordRead` the other way. */
export function recordOfRead(app: AppId, tool: string, args: Record<string, unknown>): SuiteRecord | null {
  for (const row of SUITE_RECORDS[app] ?? []) {
    if (row.read?.tool !== tool) continue;
    const value = args[row.read.arg];
    const id = Array.isArray(value) ? (value.length === 1 ? value[0] : null) : value;
    if (typeof id === "string" && SAFE.test(id)) return { app, type: row.type, noun: row.noun, id };
  }
  return null;
}

/**
 * The path and the one query value that names the record. Every other query value (a search, a sign-in token) must
 * stay in the browser.
 */
export function sharedPath(app: AppId, path: string): string {
  const { segments } = split(path);
  const bare = `/${segments.join("/")}`.slice(0, 300);
  const found = match(app, path);
  return found?.row.path.includes("?") ? found.row.path.replace(":id", found.record.id) : bare;
}
