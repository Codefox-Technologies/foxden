"use client";
import {
  Bot,
  Circle,
  CircleCheck,
  CircleDashed,
  Clock,
  Hourglass,
  Inbox,
  Layers,
  MessageCircle,
  Smartphone,
  Tag,
  UserRound,
  Users,
} from "lucide-react";
import type { StaffWorkspace } from "@/lib/client/types";
import {
  FilterMenu,
  FilterPicker,
  Segmented,
  type FilterFacet,
} from "@/packages/brand/react/Filter";
import { GROUPS, SORTS, type ListView } from "./list-view";

// The keys the panel owns, in the order its facets are drawn. `change` is
// handed the whole set on every press; `readListView` is what validates a
// value, so the cast below cannot let an unknown one reach the API.
const FACETS = ["assigned", "status", "handled", "inbox", "tag", "arrived", "waited", "updated", "group"] as const;

// The list's control bar, over the suite's filter layer (packages/brand/
// react/Filter.tsx): the Needs me / All switch, one Filters button holding
// every facet as chips, and the sort as a pill that says what it is sorted by
// without being opened. Culpeo hand-rolled all three — its own popover, its
// own outside-click and Escape handling, its own pill — while `.fx-filter*`
// and `.fx-seg*` sat unused in the bundle. What narrows the list now stays in
// view beside the button as removable tokens, which is the half the old
// "Filters (3)" count could not do: a short list explains itself.
export function ListFilters({
  workspace,
  view,
  change,
  tags,
}: {
  workspace: StaffWorkspace;
  view: ListView;
  change: (patch: Partial<ListView>) => void;
  /** The tags in use where the list looks (`GET /api/tags`), most used first. */
  tags: { tag: string; conversations: number }[];
}) {
  const facets: FilterFacet[] = [
    {
      name: "assigned",
      label: "Assignee",
      anyLabel: "Anyone",
      options: [
        // The label is "Me", the face is the viewer's own: a monogram is read
        // faster than a name down a column of them.
        { value: "me", label: "Me", avatar: workspace.user.name || workspace.user.email },
        { value: "unassigned", label: "Unassigned", icon: <UserRound size={14} aria-hidden="true" /> },
        ...workspace.colleagues
          .filter((person) => person.id !== workspace.user.id)
          .map((person) => ({ value: person.id, label: person.name, avatar: true })),
      ],
    },
    {
      name: "status",
      label: "Status",
      anyLabel: "Any status",
      options: [
        { value: "unresolved", label: "Not resolved", icon: <CircleDashed size={14} aria-hidden="true" /> },
        { value: "open", label: "Open", icon: <Circle size={14} aria-hidden="true" /> },
        { value: "waiting", label: "Waiting", icon: <Clock size={14} aria-hidden="true" /> },
        { value: "resolved", label: "Resolved", icon: <CircleCheck size={14} aria-hidden="true" /> },
      ],
    },
    {
      name: "handled",
      label: "Handled by",
      anyLabel: "Agent or people",
      options: [
        { value: "agent", label: "The agent", icon: <Bot size={14} aria-hidden="true" /> },
        { value: "people", label: "People", icon: <Users size={14} aria-hidden="true" /> },
      ],
    },
    // With one channel every conversation is in it, so the facet would narrow
    // nothing.
    ...(workspace.inboxes.length > 1
      ? [
          {
            name: "inbox",
            label: "Channel",
            anyLabel: "All channels",
            options: workspace.inboxes.map((inbox) => ({
              value: inbox.id,
              label: inbox.name,
              icon: <Inbox size={14} aria-hidden="true" />,
            })),
          } satisfies FilterFacet,
        ]
      : []),
    // Only once some conversation carries a tag (or the URL names one): an
    // empty facet narrows nothing.
    ...(tags.length || view.tag
      ? [
          {
            name: "tag",
            label: "Tag",
            anyLabel: "Any tag",
            options: [
              ...tags.map((item) => ({
                value: item.tag,
                label: item.tag,
                hint: String(item.conversations),
                icon: <Tag size={14} aria-hidden="true" />,
              })),
              ...(view.tag && !tags.some((item) => item.tag === view.tag)
                ? [{ value: view.tag, label: view.tag, icon: <Tag size={14} aria-hidden="true" /> }]
                : []),
            ],
          } satisfies FilterFacet,
        ]
      : []),
    // The medium the visitor used, which is not the inbox: "Channel" above is
    // this product's word for an inbox. Web chat is the only medium unless
    // COMMUNICATIONS_CONNECTORS lists WhatsApp (off by default), and a facet
    // with one option narrows nothing, so it is offered only then, or while a
    // shared address still carries it.
    ...(workspace.connectors.includes("whatsapp") || view.arrived
      ? [
          {
            name: "arrived",
            label: "Arrived by",
            anyLabel: "Any channel",
            options: [
              { value: "web", label: "Web chat", icon: <MessageCircle size={14} aria-hidden="true" /> },
              { value: "whatsapp", label: "WhatsApp", icon: <Smartphone size={14} aria-hidden="true" /> },
            ],
          } satisfies FilterFacet,
        ]
      : []),
    {
      name: "waited",
      label: "Visitor waiting",
      anyLabel: "Any wait",
      options: [
        { value: "1h", label: "Over 1h", icon: <Clock size={14} aria-hidden="true" /> },
        { value: "4h", label: "Over 4h", icon: <Hourglass size={14} aria-hidden="true" /> },
        { value: "24h", label: "Over 24h", icon: <Hourglass size={14} aria-hidden="true" /> },
      ],
    },
    {
      name: "updated",
      label: "Last updated",
      anyLabel: "Any time",
      options: [
        { value: "24h", label: "Last 24h" },
        { value: "3d", label: "Last 3 days" },
        { value: "7d", label: "Last 7 days" },
      ],
    },
    {
      // Not a filter, but the other thing the list's shape is set by, and it
      // belongs with them rather than in a control of its own. `anyLabel:
      // null` keeps it out of the tokens: a grouping never narrows anything.
      name: "group",
      label: "Group by",
      anyLabel: null,
      options: GROUPS.map((group) => ({
        ...group,
        icon: group.value ? undefined : <Layers size={14} aria-hidden="true" />,
      })),
    },
  ];

  return (
    <div className="list-controls">
      <Segmented
        label="View"
        value={view.view}
        onValueChange={(value) => change({ view: value as ListView["view"] })}
        options={[
          { value: "me", label: "Needs me" },
          { value: "all", label: "All" },
        ]}
      />
      <FilterMenu
        label="Filters"
        size="sm"
        facets={facets}
        value={Object.fromEntries(FACETS.map((key) => [key, view[key]]))}
        onValueChange={(values) => change(values as Partial<ListView>)}
      />
      {/* A sort visible only inside the panel left two differently ordered
          lists looking identical. This pill reads "Sort  Longest waiting" at
          rest, which is the point of a filter pill over a select. */}
      <FilterPicker
        label="Sort"
        size="sm"
        anyLabel={null}
        value={view.sort}
        onValueChange={(value) => change({ sort: value as ListView["sort"] })}
        options={SORTS}
      />
    </div>
  );
}
