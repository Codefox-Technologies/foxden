/**
 * The setup file's preview in the screens' own words (Settings, Setup file; lib/setup/apply.ts). The dry run says
 * what would change: the part, the row (a type's key, a space's slug, a template's key) and, for a change, the fields
 * that differ. This says it as the settings pages do: the row by its name, each field by its label, with what it is
 * now and what the file makes it. The values are read from this install's own setup (what Download gives) and the
 * file chosen, so the dry run's answer, which a tool also reads, is unchanged.
 *
 * A row the file adds is one change: what the same run then sets on it (a new type's starting template, its
 * instructions, the older word it answers to) folds into its Added line (`foldAdded`).
 */
import { VISIBILITY_COPY } from "@codefox/shared/access";
import type { SetupChange } from "@/lib/setup/apply";
import { EMAIL_WORDS, hourWords, TOPIC_WORDS, WAITING_EVERY_WORDS } from "@/lib/notifications/words";
import type { Topic } from "@/lib/notifications/topics";

type Row = Record<string, unknown>;

/** A setup file as these words read it: each part may be missing (a file may leave any out). */
export interface SetupDoc {
  spaceTypes?: Row[];
  spaces?: Row[];
  templates?: Array<{ space?: string; page?: { title?: string; key?: string | null } }>;
  roomPresets?: Row[];
  brand?: Row | null;
  ask?: { on: boolean } | null;
  search?: { hybrid: boolean } | null;
  notices?: { topics?: Partial<Record<Topic, { inbox: boolean; email: "now" | "digest" | "off" }>> } & Row | null;
  suiteLinks?: Record<string, boolean>;
  fennec?: { defaultManager: string | null } | null;
}

export interface ChangeDiff {
  label: string;
  from: string;
  to: string;
}

/** One change as a person reads it: what it is, what differs (now, then after), and anything else the run said. */
export interface ChangeLine {
  change: SetupChange;
  what: string;
  diffs: ChangeDiff[];
  note?: string;
}

/** The changes a person counts: a field the run set on a row it also added is part of that Added line. */
export function foldAdded(changes: readonly SetupChange[]): SetupChange[] {
  const added = new Set(changes.filter((c) => c.kind === "added").map((c) => `${c.part}\u0000${c.key}`));
  return changes.filter((c) => !(c.kind === "changed" && added.has(`${c.part}\u0000${c.key}`)));
}

const ON_OFF = (v: unknown) => (v ? "On" : "Off");

/** A field's value in words: a page by its title, a choice by its label, nothing as None. */
function valueWords(v: unknown, words?: Record<string, string>): string {
  if (v === null || v === undefined || v === "") return "None";
  if (typeof v === "boolean") return ON_OFF(v);
  if (Array.isArray(v)) return v.length ? v.map((x) => valueWords(x, words)).join(", ") : "None";
  if (typeof v === "object") {
    const o = v as Row;
    if (typeof o.title === "string") return o.title;
    if (typeof o.repository === "string") return o.repository;
    return "Set";
  }
  const s = String(v);
  return words?.[s] ?? s;
}

const visibilityWords: Record<string, string> = Object.fromEntries(Object.entries(VISIBILITY_COPY).map(([v, copy]) => [v, copy.label]));

/** A field of a space type, as Settings, Space types labels it, and its values' words where they are not plain. */
const TYPE_FIELDS: Record<string, { label: string; words?: Record<string, string>; none?: string; unit?: string }> = {
  singular: { label: "One space" },
  plural: { label: "Several" },
  position: { label: "Place in the list" },
  railCap: { label: "In the sidebar, how many", none: "All of them" },
  goLetters: { label: "Shortcut letters" },
  look: { label: "Look", words: { face: "Its own face", icon: "An icon", emoji: "An emoji" } },
  icon: { label: "Icon" },
  emoji: { label: "Emoji" },
  link: { label: "Linked to", words: { "fennec:company": "Fennec company", "fennec:deal": "Fennec deal" }, none: "Nothing" },
  holdsRooms: { label: "Rooms" },
  outsideSharing: { label: "Sharing outside" },
  forOneParty: { label: "Each is for one client or company" },
  defaultVisibility: { label: "Who can open a new one", words: visibilityWords },
  graphSlot: { label: "Colour in the graph" },
  columns: { label: "Columns in its list", words: { record: "Its linked record", pages: "How many pages", members: "How many members", rooms: "How many rooms", updated: "When it last changed", visibility: "Who can open it", created: "When it was made" } },
  agents: { label: "What AI may do", words: { write: "Save at once", suggest: "Suggest", read: "Only read" } },
  staleAfterDays: { label: "A page is stale after", none: "180 days", unit: "days" },
  linkMentions: { label: "When an AI names a page without linking it", words: { on: "Link them", suggest: "Tell the AI", off: "Do nothing" }, none: "Tell the AI" },
  legacyKind: { label: "The older word it answers to" },
  startingTemplate: { label: "A new space starts with", none: "Nothing" },
  instructions: { label: "Agents read first", none: "Nothing" },
};

/** A space's own settings, as its settings pages label them. */
const SPACE_FIELDS: Record<string, { label: string; words?: Record<string, string>; none?: string; unit?: string }> = {
  visibility: { label: "Who can open it", words: visibilityWords },
  icon: { label: "Icon" },
  emoji: { label: "Emoji" },
  hue: { label: "Colour" },
  graphColour: { label: "Colour in the graph" },
  uploadQuotaMb: { label: "Upload limit", none: "The server's usual limit", unit: "MB" },
  allowOutsideSharing: { label: "Sharing outside" },
  commentsFrom: { label: "Who may comment", words: { readers: "Anyone who can read it", editors: "People who can edit it" } },
  suggestionsFrom: { label: "Who may suggest", words: { readers: "Anyone who can read it", editors: "People who can edit it" } },
  reviewAsks: { label: "A review asks", words: { watchers: "People who watch it", editors: "People who can edit it", managers: "People managing it" } },
  offerOrganisationTemplates: { label: "Offers the company's templates" },
  askReads: { label: "Ask may answer from this space" },
  aiWritesDirectly: { label: "AI edits save at once" },
  roomsMayShow: { label: "Rooms may show its pages" },
  suiteApp: { label: "Holds documents filed from" },
  mirror: { label: "Follows in git", none: "Nothing" },
  hybridSearch: { label: "Search may find its pages by meaning" },
};

/** A room type's fields, as Settings, Room types labels them. */
const ROOM_FIELDS: Record<string, { label: string; words?: Record<string, string>; none?: string; unit?: string }> = {
  name: { label: "Name" },
  description: { label: "Description" },
  verifyEveryVisit: { label: "Checks who it is at every visit" },
  downloads: { label: "Downloads" },
  watermark: { label: "Watermark" },
  print: { label: "Printing" },
  expiryDays: { label: "Closes after", none: "Never", unit: "days" },
  retentionDays: { label: "Kept for", none: "Always", unit: "days" },
  terms: { label: "NDA", none: "None" },
  usual: { label: "New rooms start from it" },
  hidden: { label: "Hidden from new rooms" },
};

const BRAND_FIELDS: Record<string, { label: string; words?: Record<string, string>; none?: string }> = {
  name: { label: "Name on PDFs", none: "Your company's name" },
  accent: { label: "Colour", none: "None" },
  paper: { label: "Paper", words: { A4: "A4", Letter: "US Letter" } },
};

const NOTICE_FIELDS: Record<string, { label: string; value: (v: unknown) => string }> = {
  digestHour: { label: "Digest goes at", value: (v) => (typeof v === "number" ? hourWords(v) : "The usual time") },
  timeZone: { label: "Time zone", value: (v) => (typeof v === "string" ? v : "The server's") },
  waitingEvery: { label: "What waits for review, summed up", value: (v) => (typeof v === "string" && v in WAITING_EVERY_WORDS ? WAITING_EVERY_WORDS[v as keyof typeof WAITING_EVERY_WORDS] : "As it starts") },
  waitingOverdueDays: { label: "Waiting long after", value: (v) => (typeof v === "number" ? `${v} days` : "As it starts") },
};

const topicWords = (t: { inbox: boolean; email: "now" | "digest" | "off" } | undefined) =>
  t ? `${t.inbox ? "In the inbox" : "Not in the inbox"}, email ${EMAIL_WORDS[t.email].toLowerCase()}` : "As it starts";

const PRODUCT_NAMES: Record<string, string> = { fennec: "Fennec", arctic: "Arctic", corsac: "Corsac", pampas: "Pampas", cape: "Cape" };

/** The fields a change names (its detail), or none: a refusal's sentence is not a field list. */
function fieldsOf(c: SetupChange, known: Record<string, unknown>): string[] {
  if (c.kind !== "changed" && c.kind !== "restored") return [];
  const fields = (c.detail ?? "").split(", ").map((f) => f.trim()).filter(Boolean);
  return fields.length && fields.every((f) => f in known) ? fields : [];
}

function diffsFor(c: SetupChange, labels: Record<string, { label: string; words?: Record<string, string>; none?: string; unit?: string }>, now: Row | undefined, then: Row | undefined): ChangeDiff[] {
  // A look and its icon or emoji go together: the look's own line says which, the icon or emoji its own.
  return fieldsOf(c, labels).map((f) => {
    const l = labels[f]!;
    const say = (v: unknown) => (v === null || v === undefined ? (l.none ?? "None") : l.unit && typeof v === "number" ? `${v} ${l.unit}` : valueWords(v, l.words));
    return { label: l.label, from: say(now?.[f]), to: say(then?.[f]) };
  });
}

/** What a dry run's change says, in the screens' words, from this install's setup (`now`) and the file's (`then`). */
export function describeChange(c: SetupChange, now: SetupDoc | null, then: SetupDoc | null, brainNames: Record<string, string> = {}): ChangeLine {
  const unsaid = (what: string, diffs: ChangeDiff[] = []): ChangeLine => ({ change: c, what, diffs, ...(c.detail && !diffs.length ? { note: c.detail } : {}) });
  switch (c.part) {
    case "spaceTypes": {
      const find = (d: SetupDoc | null) => d?.spaceTypes?.find((t) => t.key === c.key);
      const name = (find(then)?.plural ?? find(now)?.plural ?? c.key) as string;
      return unsaid(name, diffsFor(c, TYPE_FIELDS, find(now), find(then)));
    }
    case "spaces": {
      const find = (d: SetupDoc | null) => d?.spaces?.find((s) => s.slug === c.key);
      const name = (find(then)?.name ?? find(now)?.name ?? c.key) as string;
      return unsaid(name, diffsFor(c, SPACE_FIELDS, find(now), find(then)));
    }
    case "roomPresets": {
      const find = (d: SetupDoc | null) => d?.roomPresets?.find((p) => p.kind === c.key);
      const name = (find(then)?.name ?? find(now)?.name ?? c.key) as string;
      return unsaid(name, diffsFor(c, ROOM_FIELDS, find(now), find(then)));
    }
    case "templates": {
      // A template's key is its space and its page's key, else its title: the title is what a person knows it by.
      const all = [...(then?.templates ?? []), ...(now?.templates ?? [])];
      const found = all.find((t) => t.page && `${t.space}/${t.page.key ?? t.page.title}` === c.key);
      return unsaid(found?.page?.title ?? c.key);
    }
    case "brand": {
      if (c.key === "logo") return { change: c, what: "Logo", diffs: [{ label: "Logo", from: now?.brand?.logo ? "Your logo" : "None", to: then?.brand?.logo ? "The file's logo" : "None" }] };
      return unsaid("Name, colour and paper", diffsFor(c, BRAND_FIELDS, (now?.brand ?? {}) as Row, (then?.brand ?? {}) as Row));
    }
    case "ask":
      if (c.kind !== "changed") return unsaid("Ask");
      return { change: c, what: "Ask", diffs: [{ label: "People can ask questions", from: ON_OFF(c.detail !== "on"), to: ON_OFF(c.detail === "on") }] };
    case "search": {
      if (c.kind !== "changed") return unsaid("Search");
      const on = (c.detail ?? "").startsWith("on");
      return { change: c, what: "Search", diffs: [{ label: "Search by meaning as well as by words", from: ON_OFF(!on), to: ON_OFF(on) }], ...(on ? { note: "Switched on, each page's text is sent through Foxden Admin to the AI service it uses." } : {}) };
    }
    case "notices": {
      if (c.kind !== "changed") return unsaid("Notification defaults");
      const fields = (c.detail ?? "").split(", ").filter(Boolean);
      const diffs = fields.map((f): ChangeDiff => {
        if (f in NOTICE_FIELDS) return { label: NOTICE_FIELDS[f]!.label, from: NOTICE_FIELDS[f]!.value(now?.notices?.[f]), to: NOTICE_FIELDS[f]!.value(then?.notices?.[f]) };
        const topic = f as Topic;
        return { label: TOPIC_WORDS[topic]?.label ?? f, from: topicWords(now?.notices?.topics?.[topic]), to: topicWords(then?.notices?.topics?.[topic]) };
      });
      return { change: c, what: "Notification defaults", diffs };
    }
    case "suiteLinks": {
      const product = PRODUCT_NAMES[c.key] ?? c.key;
      if (c.kind !== "changed") return unsaid(`Links to ${product}`);
      return { change: c, what: `Links to ${product}`, diffs: [{ label: `A page may link to ${product} records`, from: ON_OFF(c.detail !== "on"), to: ON_OFF(c.detail === "on") }] };
    }
    case "fennec": {
      if (c.kind !== "changed") return unsaid("Who manages Fennec's new spaces");
      return { change: c, what: "Fennec", diffs: [{ label: "Who manages Fennec's new spaces", from: now?.fennec?.defaultManager ?? "The oldest active manager", to: then?.fennec?.defaultManager ?? "The oldest active manager" }] };
    }
    case "brain": {
      // A part of the brain by its name; switching it on or off said as a switch, its other fields as the run named them.
      const what = brainNames[c.key.split("/")[0]!] ?? c.key;
      if (c.kind !== "changed") return unsaid(what);
      const fields = (c.detail ?? "").split(", ").filter(Boolean);
      const switched = fields.find((f) => f === "on" || f === "off");
      const rest = fields.filter((f) => f !== "on" && f !== "off").map((f) => (f === "cap" ? "steps a run may take" : f));
      return { change: c, what, diffs: switched ? [{ label: "On for the company", from: ON_OFF(switched === "off"), to: ON_OFF(switched === "on") }] : [], ...(rest.length ? { note: `Also changes: ${rest.join(", ")}.` } : {}) };
    }
    default:
      return unsaid(c.key);
  }
}
