/**
 * The showroom's pages in the spec's order (identity, the frame and rail,
 * colour, one meaning per mark, then every component), with what each shows:
 * that sentence is the page's Help, written only from what the page shows.
 */
import type { IconName } from "@brand/react/icons";

/**
 * `icon` is the page's own glyph in the rail; `key` claims its `g` letter
 * (every Library page has one).
 */
export type PageMeta = { href: string; label: string; group: string; icon: IconName; key?: string; about: string };

export const PAGES: PageMeta[] = [
  { href: "/identity", label: "Identity", group: "Canon", icon: "fingerprint", about: "The den products: each one colour from its fox's story, its head and its lockups on dark and light." },
  { href: "/frame", label: "Frame and rail", group: "Canon", icon: "panel-left", about: "The frame this showroom is drawn in: the dark rail with its Suite row, the top bar, the head band and the working surface, the rail's rows in every state, and go to: the chord each row's tooltip names and the letters G lights." },
  { href: "/colour", label: "Colour", group: "Canon", icon: "palette", about: "The worn product's v9 roles read live from the cascade with their contrast, then every product side by side, then the suite's statuses, attention and person hues." },
  { href: "/motion", label: "Motion", group: "Canon", icon: "activity", about: "How the suite moves: a page arriving, the timing tokens with a play button each, hover and press, the rail icons, the fox's moments, what never moves and what reduced motion does." },
  { href: "/marks", label: "One meaning per mark", group: "Canon", icon: "circle-dot", about: "Ink, red, gold, selection, focus, pressed and the primary, each drawn by the real components." },
  { href: "/forms", label: "Form controls", group: "Library", icon: "toggle-right", key: "f", about: "The form foundations: labelled inputs, choices, layouts and utilities in every state, with a working workspace settings form." },
  { href: "/icons", label: "Icons", group: "Library", icon: "shapes", key: "i", about: "Search the suite's icon catalogue by name, browse eight categories, compare 16, 14 and 12px sizes, and copy the JSX." },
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
  { href: "/controls-kit", label: "More controls", group: "Library", icon: "sliders-horizontal", key: "s", about: "Attached actions, edits in place, one-time codes and remembered views, with an opportunity in progress." },
  { href: "/conversation-kit", label: "Conversation", group: "Library", icon: "messages-square", key: "v", about: "Conversation threads, grouped messages, agent replies and a composer with mentions, attachments and saved drafts." },
  { href: "/views-kit", label: "Boards and calendars", group: "Library", icon: "kanban", key: "b", about: "Movable pipeline cards, stage totals and limits, and month, week, day and agenda calendars with event details." },
  { href: "/actions-kit", label: "Actions and overlays", group: "Library", icon: "mouse-pointer-click", key: "e", about: "Buttons in every variant, size and state, icon buttons, the button look on a link, dialogs, drawers, confirmations, popovers and tooltips, with a document ready to send." },
  { href: "/instruments-kit", label: "Instruments", group: "Library", icon: "gauge", key: "w", about: "Overview tiles, stat tiles, the machine line, the now rule, wait gauges, page help and empty states, with a support inbox at a glance." },
  { href: "/long-kit", label: "Long lists", group: "Library", icon: "rows-3", key: "j", about: "Ten thousand rows drawn a window at a time: an inbox, an hour-long transcript and a long thread that keep their keyboard, focus and spoken positions." },
  { href: "/writing-kit", label: "Writing and versions", group: "Library", icon: "pen-line", key: "q", about: "A rich-text editor's toolbar, selection bubble and slash or mention list over a stand-in engine, and word-level comparisons of two versions, inline and side by side." },
  { href: "/things-kit", label: "Groups of things", group: "Library", icon: "building-2", key: "z", about: "A rail group of an organisation's companies, people or spaces: faces, capped to pinned and recent rows with the current one always shown, and the collection page its All row opens." },
  { href: "/work-kit", label: "Background work", group: "Library", icon: "refresh-cw", key: "x", about: "Imports, syncs and renders in one quiet place in the top bar, each piece in its panel with its progress, and each end in the bell." },
  { href: "/blocks-kit", label: "Blocks and previews", group: "Library", icon: "layout-template", about: "A document built from blocks a person picks, edits in place, drags or moves by keyboard, duplicates and removes, the rendered result in a sandboxed frame on a desktop, a phone and in the dark, and how a link to it unfurls and shows in search results." },
  { href: "/pages-kit", label: "Page furniture", group: "Library", icon: "file-text", key: "u", about: "Record facts, readable prose, rail search, PDF pages and MCP connections, with a Library document." },
  // Release 2 areas that add a page, each between its own two lines.
  // journeys: start
  { href: "/flow-kit", label: "Flows", group: "Library", icon: "route", about: "A path of steps that splits into two lanes and joins again: read with its figures, edited by pointer or keyboard, or drawn small." },
  // journeys: end

  // social: start
  // social: end

  // feedback: start
  { href: "/scores-kit", label: "Scores and ratings", group: "Library", icon: "gauge", about: "A score a customer gives, from 0 to 10 or 1 to 5, as one row of equal numbered tiles over native radios, folding into two even rows on a phone." },
  // feedback: end

  // design: start
  { href: "/brief-kit", label: "The morning brief", group: "Library", icon: "sun", about: "The next thing out with its live countdown, the day said as one sentence of links, and the queue of what waits for a person, each row showing the thing, with the moment one is released." },
  { href: "/moments-kit", label: "Stories and weeks", group: "Library", icon: "activity", about: "A result told as one sentence on the species' deep with a dot per person, the figures against the usual, a planner's week with a line for now, and a small live feed of who just did what." },
  // design: end
];
