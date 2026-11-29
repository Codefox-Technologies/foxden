// The inbox list's view, filters, sort and grouping as pure functions over the
// URL, so a link reproduces what the operator was looking at and the rules are
// tested without a DOM. The option lists are hardcoded here: the domain module
// that owns the server-side enums imports server code.
import type {
  ConversationSort,
  ConversationStatus,
  ConversationSummary,
  StaffWorkspace,
  ConversationChannel,
  UpdatedWithin,
} from "@/lib/client/types";

export type ListGroup = "" | "status" | "inbox" | "owner" | "mode";
export type WaitedOver = "" | "1h" | "4h" | "24h";

export type ListView = {
  view: "all" | "me";
  /** "me", "unassigned", or a colleague's id (the People page links here). */
  assigned: string;
  /** "unresolved" is open or waiting: what the People page counts as open. */
  status: "" | "open" | "waiting" | "resolved" | "unresolved";
  inbox: string;
  handled: "" | "agent" | "people";
  /** The medium it arrived by, not the inbox. */
  arrived: "" | ConversationChannel;
  updated: "" | UpdatedWithin;
  waited: WaitedOver;
  /** One tag, as stored (lower-case); the server matches it after the same normalising. */
  tag: string;
  sort: ConversationSort;
  group: ListGroup;
};

export type FilterKey = "assigned" | "status" | "inbox" | "handled" | "arrived" | "updated" | "waited" | "tag";

export const CLEARED: Record<FilterKey, ""> = {
  assigned: "",
  status: "",
  inbox: "",
  handled: "",
  arrived: "",
  updated: "",
  waited: "",
  tag: "",
};

export const SORTS: { value: ConversationSort; label: string }[] = [
  { value: "updated", label: "Last update" },
  { value: "waiting", label: "Longest waiting" },
  { value: "created", label: "Newest" },
];
export const GROUPS: { value: ListGroup; label: string }[] = [
  { value: "", label: "No grouping" },
  { value: "status", label: "Status" },
  // "Channel" is what this product calls an inbox everywhere a person reads it
  // — the rail's destination, Settings › Chat channels, the retired-channel
  // message (lib/domain/inboxes.ts). Only the URL value stays `inbox`.
  { value: "inbox", label: "Channel" },
  { value: "owner", label: "Owner" },
  { value: "mode", label: "Agent mode" },
];
export const ASSIGNED = [
  { value: "me", label: "Assigned to me" },
  { value: "unassigned", label: "Unassigned" },
] as const;
export const STATUSES = [
  { value: "unresolved", label: "Not resolved" },
  { value: "open", label: "Open" },
  { value: "waiting", label: "Waiting" },
  { value: "resolved", label: "Resolved" },
] as const;
export const HANDLED = [
  { value: "agent", label: "Handled by the agent" },
  { value: "people", label: "Handled by people" },
] as const;
export const UPDATED = [
  { value: "24h", label: "Updated in 24 hours" },
  { value: "3d", label: "Updated in 3 days" },
  { value: "7d", label: "Updated in 7 days" },
] as const;
// How the visitor reached us, which is NOT the inbox: "Channel" is this
// product's word for an inbox (see GROUPS above), so the medium gets its own
// one. The Overview says the same thing as "where it arrives from".
export const ARRIVED = [
  { value: "web", label: "Arrived by web chat" },
  { value: "whatsapp", label: "Arrived by WhatsApp" },
] as const;
export const WAITED = [
  { value: "1h", label: "Waiting over 1 hour" },
  { value: "4h", label: "Waiting over 4 hours" },
  { value: "24h", label: "Waiting over 24 hours" },
] as const;

const WAITED_MS: Record<Exclude<WaitedOver, "">, number> = {
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "24h": 24 * 3_600_000,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pick = <T extends string>(value: string | null, allowed: readonly { value: T }[], fallback: T): T =>
  allowed.some((option) => option.value === value) ? (value as T) : fallback;

// Unknown values fall back to the default rather than reaching the API as a 400.
export function readListView(params: URLSearchParams): ListView {
  return {
    view: params.get("view") === "me" ? "me" : "all",
    assigned: UUID.test(params.get("assigned") ?? "") ? params.get("assigned")! : pick(params.get("assigned"), ASSIGNED, ""),
    status: pick(params.get("status"), STATUSES, ""),
    inbox: params.get("inbox") ?? "",
    handled: pick(params.get("handled"), HANDLED, ""),
    arrived: pick(params.get("arrived"), ARRIVED, ""),
    updated: pick(params.get("updated"), UPDATED, ""),
    waited: pick(params.get("waited"), WAITED, ""),
    // Free text, so only bounded: past the server's 32 characters it would answer a 400.
    tag: (params.get("tag") ?? "").trim().toLowerCase().slice(0, 32),
    sort: pick(params.get("sort"), SORTS, "updated"),
    group: pick(params.get("group"), GROUPS, ""),
  };
}

// Writes the view onto `base` (keeping unrelated params such as the open
// conversation), omitting every default so a plain inbox stays `/inbox`.
export function writeListView(view: ListView, base: URLSearchParams): URLSearchParams {
  const params = new URLSearchParams(base);
  const values: Record<string, string> = {
    view: view.view === "me" ? "me" : "",
    assigned: view.assigned,
    status: view.status,
    inbox: view.inbox,
    handled: view.handled,
    arrived: view.arrived,
    updated: view.updated,
    waited: view.waited,
    tag: view.tag,
    sort: view.sort === "updated" ? "" : view.sort,
    group: view.group,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
}

// The API path for the first page. "waited" is filtered by the server too, so
// paging stays full; `visibleRows` re-applies it as loaded rows age.
export function listPath(view: ListView, search: string): string {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (view.view === "me") params.set("needs", "me");
  if (view.assigned) params.set("assigned", view.assigned);
  if (view.status) params.set("status", view.status);
  if (view.inbox) params.set("inboxId", view.inbox);
  if (view.handled) params.set("handledBy", view.handled);
  if (view.arrived) params.set("channel", view.arrived);
  if (view.updated) params.set("updatedWithin", view.updated);
  if (view.waited) params.set("waitingOver", view.waited);
  if (view.tag) params.set("tag", view.tag);
  if (view.sort !== "updated") params.set("sort", view.sort);
  return `/conversations?${params}`;
}

export function visibleRows(items: ConversationSummary[], view: ListView, now: number): ConversationSummary[] {
  if (!view.waited) return items;
  const limit = WAITED_MS[view.waited];
  return items.filter(
    (item) =>
      item.status !== "resolved" &&
      item.waitingSince !== null &&
      now - Date.parse(item.waitingSince) >= limit,
  );
}

export function activeChips(view: ListView, workspace: Pick<StaffWorkspace, "inboxes" | "colleagues">): { key: FilterKey; label: string }[] {
  const chips: { key: FilterKey; label: string }[] = [];
  const label = (options: readonly { value: string; label: string }[], value: string) =>
    options.find((option) => option.value === value)?.label ?? value;
  if (view.assigned)
    chips.push({
      key: "assigned",
      label: workspace.colleagues.find((person) => person.id === view.assigned)?.name ?? label(ASSIGNED, view.assigned),
    });
  if (view.status) chips.push({ key: "status", label: label(STATUSES, view.status) });
  if (view.inbox)
    chips.push({
      key: "inbox",
      label: workspace.inboxes.find((inbox) => inbox.id === view.inbox)?.name ?? "Inbox",
    });
  if (view.handled) chips.push({ key: "handled", label: label(HANDLED, view.handled) });
  if (view.arrived) chips.push({ key: "arrived", label: label(ARRIVED, view.arrived) });
  if (view.updated) chips.push({ key: "updated", label: label(UPDATED, view.updated) });
  if (view.waited) chips.push({ key: "waited", label: label(WAITED, view.waited) });
  if (view.tag) chips.push({ key: "tag", label: `Tagged ${view.tag}` });
  return chips;
}

export type RowGroup = { key: string; label: string; items: ConversationSummary[] };

const STATUS_ORDER = ["open", "waiting", "resolved"];
const MODE_ORDER = ["agent", "people"];

// Groups keep the server's sort inside each group. Status and agent mode have a
// fixed order; inbox follows the workspace's order; owner follows first
// appearance with Unassigned last. Only non-empty groups are returned.
export function groupRows(
  items: ConversationSummary[],
  group: ListGroup,
  workspace: Pick<StaffWorkspace, "inboxes">,
): RowGroup[] {
  if (!group) return [{ key: "", label: "", items }];
  const groups = new Map<string, RowGroup>();
  for (const item of items) {
    const [key, label] =
      group === "status"
        ? [item.status, STATUSES.find((s) => s.value === item.status)?.label ?? item.status]
        : group === "inbox"
          ? [item.inboxId, workspace.inboxes.find((inbox) => inbox.id === item.inboxId)?.name ?? "Web"]
          : group === "owner"
            ? [item.assigneeId ?? "", item.assigneeName ?? "Unassigned"]
            : [item.handledBy, item.handledBy === "agent" ? "Agent" : "People"];
    const existing = groups.get(key);
    if (existing) existing.items.push(item);
    else groups.set(key, { key, label, items: [item] });
  }
  const rank = (key: string): number => {
    if (group === "status") return STATUS_ORDER.indexOf(key);
    if (group === "mode") return MODE_ORDER.indexOf(key);
    if (group === "inbox") {
      const index = workspace.inboxes.findIndex((inbox) => inbox.id === key);
      return index === -1 ? workspace.inboxes.length : index;
    }
    return key === "" ? 1 : 0;
  };
  // Array.prototype.sort is stable, so equal ranks keep first-appearance order.
  return [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key));
}

/**
 * The classes a status is drawn as, from the suite's chip layer (`.fx-chip*`
 * in packages/brand/css/ui.css). Three screens draw it — the row, the thread
 * head and the search menu — and each reached for five `.status-*` rules
 * Culpeo carried of its own. Here because this is already where the client
 * side's status vocabulary lives (`STATUSES`, above).
 *
 * `open` takes no tone deliberately: it is the queue's resting state, and the
 * chip the row draws for it is the accent one every other row would wear too.
 */
export function statusChip(status: ConversationStatus): string {
  const tone = status === "waiting" ? " fx-chip-warn" : status === "resolved" ? " fx-chip-good" : "";
  return `fx-chip fx-chip-dot capitalize${tone}`;
}

// "4m", "2h", "3d": how long the visitor has been waiting, for the row.
export function waitedFor(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
