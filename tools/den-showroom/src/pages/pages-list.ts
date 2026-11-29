/**
 * The showroom's pages in the spec's order (identity, the frame and rail,
 * colour, one meaning per mark, then every component), with what each shows:
 * that sentence is the page's Help, written only from what the page shows.
 */
import type { IconName } from "@brand/react/icons";

/**
 * `icon` is the page's own glyph in the rail; `key` claims its `g` letter
 * (every Library page has one); `supersededBy` names the Library page that
 * replaces a canon reference page.
 */
export type PageMeta = { href: string; label: string; group: string; icon: IconName; key?: string; supersededBy?: string; about: string };

export const PAGES: PageMeta[] = [
  { href: "/identity", label: "Identity", group: "Canon", icon: "fingerprint", about: "The seven den products: each one colour from its fox's story, its head and its lockups on dark and light." },
  { href: "/frame", label: "Frame and rail", group: "Canon", icon: "panel-left", about: "The frame this showroom is drawn in: the dark rail with its Suite row, the top bar, the head band and the working surface, the rail's rows in every state, and go to: the chord each row's tooltip names and the letters G lights." },
  { href: "/colour", label: "Colour", group: "Canon", icon: "palette", about: "The worn product's v9 roles read live from the cascade with their contrast, then all seven side by side, then the suite's statuses, attention and person hues." },
  { href: "/motion", label: "Motion", group: "Canon", icon: "activity", about: "How the suite moves: a page arriving, the timing tokens with a play button each, hover and press, the rail icons, the fox's moments, what never moves and what reduced motion does." },
  { href: "/marks", label: "One meaning per mark", group: "Canon", icon: "circle-dot", about: "Ink, red, gold, selection, focus, pressed and the primary, each drawn by the real components." },
  { href: "/figures", label: "Figures band", group: "Canon reference", icon: "hash", supersededBy: "/table-kit", about: "A collection's figures band whose status figures filter the list below it, and every figure state forced." },
  { href: "/tiles", label: "Tiles", group: "Canon reference", icon: "layout-grid", supersededBy: "/instruments-kit", about: "An overview's lead box and tiles in every tone, the same tones as strip cells, and StatTile under v9." },
  { href: "/chips", label: "Chips and tags", group: "Canon reference", icon: "badge", supersededBy: "/marks-kit", about: "The chip in every tone, on white and on the panel." },
  { href: "/table", label: "Toolbar and table", group: "Canon reference", icon: "table-2", supersededBy: "/table-kit", about: "A list screen's toolbar band and table header on the panel, with selected, overdue and plain rows." },
  { href: "/machine", label: "Machine line", group: "Canon reference", icon: "bot", supersededBy: "/instruments-kit", about: "The machine line in its places (under an insight, beside a link, in a table row) and its parts." },
  { href: "/now", label: "Now and time axis", group: "Canon reference", icon: "clock", supersededBy: "/instruments-kit", about: "The now rule, an example instrument built on the time axis (Fennec's close-date runway) and the wait gauges." },
  { href: "/help", label: "Help", group: "Canon reference", icon: "circle-help", supersededBy: "/instruments-kit", about: "The Help popover with a docs site set and with none." },
  { href: "/people", label: "Person colours", group: "Canon reference", icon: "users", supersededBy: "/marks-kit", about: "Six people on one surface resolving five hues by prominence, and the five hues themselves." },
  { href: "/kit", label: "The rest of the kit", group: "Canon reference", icon: "component", supersededBy: "/actions-kit", about: "Buttons, fields, segments, filters, cards, menus, popovers, tooltips, the confirm dialog, toasts and the empty state, each in every state." },
  { href: "/forms", label: "Form controls", group: "Library", icon: "toggle-right", key: "f", about: "The form foundations: labelled inputs, choices, layouts and utilities in every state, with a working workspace settings form." },
  { href: "/icons", label: "Icons", group: "Library", icon: "shapes", key: "i", about: "Search the suite's icon catalogue by name, browse eight categories, compare 16, 14 and 12px sizes, and copy the JSX." },
  { href: "/screens", label: "Lab screens", group: "Reference", icon: "monitor", about: "The 16 reference screens of the v9 lab, by product and composition." },
  { href: "/frame-kit", label: "Page frame", group: "Library", icon: "app-window", key: "p", about: "Page bars, breadcrumbs, sync states, head bands, scope, key facts and settings rows, with a document awaiting signatures." },
  { href: "/marks-kit", label: "Marks and menus", group: "Library", icon: "tag", key: "m", about: "Category tags, urgency and age, identity tiles and people, with radio and checkbox menus in every state." },
  { href: "/feedback-kit", label: "Feedback", group: "Library", icon: "circle-alert", key: "k", about: "Notices, machine conclusions, progress, counts and measured quantities, with route recovery screens and a working meeting summary." },
  { href: "/navigation", label: "Navigation", group: "Library", icon: "compass", key: "n", about: "Tabs, keyset pagination, steps, native accordions and a long document’s contents." },
  { href: "/table-kit", label: "Tables and selection", group: "Library", icon: "table", key: "t", about: "Native tables, identity cells, sticky columns, bulk selection and server filter figures." },
  { href: "/lists-kit", label: "Lists and cards", group: "Library", icon: "layout-list", key: "l", about: "Record lists, card parts, nested pages, reordering, person previews and local times, with a working inbox." },
  { href: "/choosing-kit", label: "Choosing", group: "Library", icon: "list-checks", key: "h", about: "Record and people pickers, tags, mentions, toggles, sliders, context menus, colour data and linked view segments." },
  { href: "/overview", label: "Overview", group: "Start here", icon: "home", key: "o", about: "Adopt the den library, find a component, and copy a typed example." },
  { href: "/charts-kit", label: "Charts", group: "Library", icon: "chart-column", key: "c", about: "Trends, comparisons and parts of a whole, with keyboard readouts, data tables and a survey summary." },
  { href: "/layouts-kit", label: "Layouts", group: "Library", icon: "columns-3", key: "y", about: "Resizable panes, settings sections, record details and builder workspaces, with keyboard field insertion and signer selection." },
  { href: "/time-kit", label: "Time and records", group: "Library", icon: "history", key: "r", about: "Event feeds, transcripts, recording intervals and collision-free time axes." },
  { href: "/files-kit", label: "Files and media", group: "Library", icon: "paperclip", key: "a", about: "Drop, paste or pick files, image previews, attachments, copyable code, recording playback and editable lists." },
  { href: "/dates-kit", label: "Dates and times", group: "Library", icon: "calendar-days", key: "d", about: "Calendar days, date and time fields, inclusive ranges and URL-held reporting periods, with a meeting form." },
  { href: "/acceptance", label: "Acceptance", group: "Acceptance", icon: "square-check-big", about: "Sixteen reference screens rebuilt using the den library, with links to their lab originals and each screen's true library gaps." },
  { href: "/controls-kit", label: "More controls", group: "Library", icon: "sliders-horizontal", key: "s", about: "Attached actions, edits in place, one-time codes and remembered views, with an opportunity in progress." },
  { href: "/conversation-kit", label: "Conversation", group: "Library", icon: "messages-square", key: "v", about: "Conversation threads, grouped messages, agent replies and a composer with mentions, attachments and saved drafts." },
  { href: "/views-kit", label: "Boards and calendars", group: "Library", icon: "kanban", key: "b", about: "Movable pipeline cards, stage totals and limits, and month, week, day and agenda calendars with event details." },
  { href: "/actions-kit", label: "Actions and overlays", group: "Library", icon: "mouse-pointer-click", key: "e", about: "Buttons in every variant, size and state, icon buttons, the button look on a link, dialogs, drawers, confirmations, popovers and tooltips, with a document ready to send." },
  { href: "/instruments-kit", label: "Instruments", group: "Library", icon: "gauge", key: "w", about: "Overview tiles, stat tiles, the machine line, the now rule, wait gauges, page help and empty states, with a support inbox at a glance." },
  { href: "/long-kit", label: "Long lists", group: "Library", icon: "rows-3", key: "j", about: "Ten thousand rows drawn a window at a time: an inbox, an hour-long transcript and a long thread that keep their keyboard, focus and spoken positions." },
  { href: "/writing-kit", label: "Writing and versions", group: "Library", icon: "pen-line", key: "q", about: "A rich-text editor's toolbar, selection bubble and slash or mention list over a stand-in engine, and word-level comparisons of two versions, inline and side by side." },
  { href: "/quality", label: "Quality", group: "Start here", icon: "badge-check", about: "What done means for a product: the bar a release is scored against, the eleven gates with how each is enforced, and a live example of each pattern a gate checks." },
  { href: "/things-kit", label: "Groups of things", group: "Library", icon: "building-2", key: "z", about: "A rail group of an organisation's companies, people or spaces: faces, capped to pinned and recent rows with the current one always shown, and the collection page its All row opens." },
  { href: "/work-kit", label: "Background work", group: "Library", icon: "refresh-cw", key: "x", about: "Imports, syncs and renders in one quiet place in the top bar, each piece in its panel with its progress, and each end in the bell." },
  { href: "/pages-kit", label: "Page furniture", group: "Library", icon: "file-text", key: "u", about: "Record facts, readable prose, rail search, PDF pages and MCP connections, with a Library document." },
];
