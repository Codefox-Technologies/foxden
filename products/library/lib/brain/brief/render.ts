/**
 * A briefing's page (B4), made from its facts (./assemble.ts) by a fixed template, and its "what to
 * cover" points when a model wrote them (./write.ts). Pure, so its golden file is the page.
 *
 * - **Every reader's page.** It sits in the client's space, so it says only what everyone who reads the space may
 *   already open there: the meeting, how many of the client's people are invited (never who), the last calls and what
 *   changed. What was sent, what they read and what they asked are a room's activity and the sent record, kept to the
 *   space's editors and each room's owner: the page points to the live view (`/s/<slug>/briefing`) and never holds
 *   them, whatever facts it is given.
 * - **Every line cites** the page and version it comes from: a link where the page is in the briefing's own space
 *   (`/p/<id>/cited?v=<n>` for a doc, the version itself for a file), the title and version where it is not.
 * - **Outside words are data.** A call's decisions and actions are quoted on one line, never as a heading, a list of
 *   their own or a link, and the version is marked as outside text where it holds any.
 * - **An empty section says so,** so a reader knows it was looked at, not forgotten.
 */
import { formatDate, formatDateTime } from "@codefox/shared/format";
import type { Briefing, Cite } from "./assemble";

/** The folder briefings go under, by its key, whatever a person later calls it. */
export const BRIEFINGS_FOLDER_KEY = "brain/briefings";
/** The page a briefing asked for with no meeting in sight is kept on, updated on each ask. */
export const STANDING_KEY = "briefings/latest";

/** The live briefing: everything the viewer may see of the space's rooms, read when it is opened. */
export const liveBriefingHref = (slug: string): string => `/s/${slug}/briefing`;

/** What the model wrote, each point citing lines of the facts; or why there is none. */
export type Cover = { points: Array<{ text: string; cites: Cite[] }> } | { none: string };

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** Text for a link's label: no characters that would end it. */
/** Text for a citation's label: also how listen/scrub.ts finds a briefing's unlinked citation of a call. */
export const label = (s: string) => oneLine(s).replace(/[[\]]/g, " ").replace(/\s+/g, " ").trim() || "Untitled";
/** Outside text as part of one line: never a heading, list, quote, rule or link of its own; cut to `max`. Also H6's overview lines. */
export const plain = (s: string, max = 300) => {
  const t = oneLine(s.replace(/[[\]]/g, " ").replace(/`/g, "'")).replace(/^([#>|=*+-]+|\d+[.)])\s*/, "");
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
/** Outside text as a clause of our own sentence: no full stop of its own. */
/** A line of a call as a briefing copies it ("Decided: ...; ..."): also what forgetting the call purges (listen/scrub.ts). */
export const sentence = (s: string) => plain(s, 200).replace(/[.\s]+$/, "");
const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function citeHref(c: Pick<Cite, "pageId" | "kind" | "version">): string {
  return c.kind === "doc" ? `/p/${c.pageId}/cited?v=${c.version}` : `/p/${c.pageId}?v=${c.version}`;
}

/** A citation as the page writes it. */
export function citeText(c: Cite | null, fallback: string): string {
  if (!c) return label(fallback);
  const text = `${label(c.title)}, v${c.version}`;
  return c.linked ? `[${text}](${citeHref(c)})` : text;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The key of a meeting's briefing: its source's id where it fits a key, else a short hash of it. */
export function briefingKey(meetingId: string | null): string {
  if (!meetingId) return STANDING_KEY;
  const clean = meetingId.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  if (clean === meetingId && clean) return `briefings/${clean}`;
  let h = 0;
  for (const c of meetingId) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return `briefings/${clean || "meeting"}-${h.toString(36)}`;
}

export function briefingTitle(b: Pick<Briefing, "space" | "meeting">, timeZone: string): string {
  if (!b.meeting) return `Briefing for ${label(b.space.name)}`;
  return `Briefing for ${label(b.meeting.title || b.space.name).slice(0, 140)}, ${formatDate(b.meeting.start, { timeZone })}`;
}

export function renderBriefing(b: Briefing, opts: { timeZone: string; cover: Cover | null }): string {
  const tz = opts.timeZone;
  const when = (d: Date) => formatDate(d, { timeZone: tz });
  const at = (d: Date) => `${formatDateTime(d, { timeZone: tz })} (${tz})`;
  const front = b.companyId ? ["---", `company: ${quoted(`[[fennec:company/${b.companyId}|${label(b.space.name).replace(/\|/g, " ")}]]`)}`, "---", "", ""] : [];
  const body: string[] = [];

  if (b.meeting) {
    const m = b.meeting;
    body.push(`Briefing for the meeting with ${label(b.space.name)} on ${at(m.start)}${m.title ? `: ${plain(m.title, 200)}` : ""}.`);
  } else {
    body.push(`Briefing for ${label(b.space.name)}.`);
  }
  body.push(`Made on ${at(b.madeAt)} from this space's call pages and what changed in it. Each line names the page and version it comes from.`);

  if (b.meeting) {
    // Counted, never named: who they are is known from the rooms' invitations, which are not every reader's.
    const invited = new Set(b.meeting.people.map((e) => e.trim().toLowerCase())).size;
    body.push("## Who is coming", invited ? `${count(invited, "person", "people")} from ${label(b.space.name)} ${invited === 1 ? "is" : "are"} on the invite.` : `Nobody from ${label(b.space.name)} is on the invite yet.`);
  }

  if (opts.cover) {
    body.push(
      "## What to cover",
      "points" in opts.cover && opts.cover.points.length
        ? opts.cover.points.map((p) => `- ${plain(p.text, 400)}${p.cites.length ? ` (${p.cites.map((c) => citeText(c, c.title)).join("; ")})` : ""}`).join("\n")
        : "none" in opts.cover
          ? opts.cover.none
          : "Nothing stands out from the lines below.",
    );
  }

  body.push(
    "## What was sent, read and asked",
    `Shown live to the people who may see this space's rooms, as each room's Activity is: [the live briefing](${liveBriefingHref(b.space.slug)}).`,
  );

  const calls = b.calls.map((c) => {
    const parts = [`- ${citeText(c.cite, c.cite.title)}${c.at ? `, ${when(c.at)}` : ""}.`];
    if (c.decisions.length) parts.push(`Decided: ${c.decisions.map((d) => sentence(d)).join("; ")}.`);
    if (c.actions.length) parts.push(`To do: ${c.actions.map((a) => sentence(a)).join("; ")}.`);
    return parts.join(" ");
  });
  if (b.heldBack) calls.push(`- ${count(b.heldBack, "call page is", "call pages are")} left out: what it holds may not be copied (it looks like it holds a credential, or was purged).`);
  body.push("## The last calls", calls.length ? calls.join("\n") : "No call has been filed here yet.");

  body.push(
    `## What changed here since ${b.calls[0]?.at ? "the last call" : when(b.since)}`,
    b.changed.length ? b.changed.map((c) => `- ${citeText(c.cite, c.cite.title)}, ${when(c.at)}.`).join("\n") : "Nothing in this space changed since then.",
  );

  return `${front.join("\n")}${body.join("\n\n")}\n`;
}

/** Whether the page carries words written outside the organisation: a call's decisions and actions. */
export const holdsOutsideText = (b: Briefing): boolean => b.calls.some((c) => c.decisions.length + c.actions.length > 0);
