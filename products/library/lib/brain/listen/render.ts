/**
 * A call's page, made from what Arctic sent (B2). No AI: Arctic already wrote the summary and the
 * notes, and this is a fixed template over them.
 *
 * - **Typed links in the front matter** (`meeting`, `company`, `deal`), in the suite graph's link form, so the call
 *   links to its Arctic meeting, its Fennec company and its deal, and an agent can follow them. A call filed in the
 *   space for calls with no company has neither of the last two.
 * - **The body:** the summary's short version, the decisions, the action items with their owners, the topics,
 *   Arctic's written notes (their headings moved down under ours), who was there, and a link back to the call in
 *   Arctic, where its transcript stays.
 * - **Each line Arctic wrote is one unit** (`arcticUnits`): what a later push no longer carries is taken out of every
 *   version (lib/brain/listen/file.ts), and what a deletion takes is every unit a brain version holds.
 */
import { formatDate } from "@codefox/shared/format";
import type { BrainCallPayload } from "@/lib/db/schema";
import { PURGED } from "@/lib/write/purge";
import { capeCallId, isCapeCall } from "./cape";

export interface Placement {
  /** Null in the space an admin names for calls with no company (H3). */
  company: { id: string; name: string } | null;
  deal: { id: string; title: string; stage: string | null } | null;
  /** A page in the space for calls with no company that holds this call's notes and what a person did with them (./file.ts): linked. */
  earlier?: string | null;
}

/**
 * The page's title: the call's title and its day. A phone call has no title of its own, so its start (UTC) tells two
 * calls of one day apart: two pages answering to one name would make a `[[link]]` to either ambiguous.
 */
export function callTitle(call: Pick<BrainCallPayload, "title" | "startedAt" | "phone">): string {
  const at = new Date(call.startedAt);
  const day = formatDate(at, { timeZone: "UTC" });
  return `${oneLine(call.title).slice(0, 160)}, ${day}${call.phone ? `, ${at.toISOString().slice(11, 16)} UTC` : ""}`;
}

/**
 * A page key from Arctic's meeting id (0047's shape): its own characters where they fit, with a short hash where not.
 * A Cape call (`cape:<id>`, ./cape.ts) is `calls/cape-…` by the same rule, so every reader of call pages by key
 * (briefings, the client page) finds a phone call's as it finds a meeting's.
 */
export function callKey(meetingId: string): string {
  const [source, id] = isCapeCall(meetingId) ? ["cape", capeCallId(meetingId)] : ["arctic", meetingId];
  const clean = id.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  if (clean === id && clean) return `calls/${source}-${clean}`;
  let h = 0;
  for (const c of id) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return `calls/${source}-${clean || "meeting"}-${h.toString(36)}`;
}

/** The folder call pages go under, by its key, whatever a person later calls it. */
export const CALLS_FOLDER_KEY = "brain/calls";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** Text for a link's label: no characters that would end the link. */
const label = (s: string) => oneLine(s).replace(/[[\]|]/g, " ").replace(/\s+/g, " ").trim() || "Untitled";
/** A YAML double-quoted value. */
const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** A line of outside text as one list item or paragraph: never a heading, a rule, a quote or front matter. */
const plain = (s: string) => oneLine(s).replace(/^([#>|=-]+|\d+[.)])\s*/, "");

/** Arctic's notes under our headings: theirs moved two levels down, at most level six. */
function notesBody(notes: string): string {
  return notes
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^(#{1,6})(\s)/, (_, hashes: string, sp: string) => `${"#".repeat(Math.min(6, hashes.length + 2))}${sp}`))
    .join("\n")
    .replace(/^---$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function renderCall(meetingId: string, call: BrainCallPayload, place: Placement): string {
  if (call.phone) return renderPhoneCall(call, call.phone, place);
  const front = [
    "---",
    `meeting: ${quoted(`[[arctic:meeting/${meetingId}|${label(call.title)}]]`)}`,
    ...(place.company ? [`company: ${quoted(`[[fennec:company/${place.company.id}|${label(place.company.name)}]]`)}`] : []),
    ...(place.deal ? [`deal: ${quoted(`[[fennec:deal/${place.deal.id}|${label(place.deal.title)}]]`)}`] : []),
    "---",
  ];
  const s = call.summary;
  const body: string[] = [];
  const minutes = Math.round(call.durationSec / 60);
  body.push(`Call on ${formatDate(new Date(call.startedAt), { timeZone: "UTC" })}${minutes > 0 ? `, ${minutes} min` : ""}${place.deal ? `, for ${label(place.deal.title)}` : ""}.`);
  if (s?.tldr.trim()) body.push(plain(s.tldr));
  if (s?.decisions.length) body.push("## Decisions", s.decisions.map((d) => `- ${plain(d)}`).join("\n"));
  if (s?.actionItems.length) body.push("## Action items", s.actionItems.map((a) => `- ${plain(a.text)}${a.owner ? ` (${label(a.owner)})` : ""}`).join("\n"));
  if (s?.topics.length) body.push("## Topics", s.topics.map((t) => `- ${plain(t)}`).join("\n"));
  if (call.notes?.trim()) body.push("## Notes", notesBody(call.notes));
  if (call.attendees.length) {
    body.push(
      "## Who was there",
      call.attendees.map((a) => `- ${label(a.name || a.email)}${a.external ? ", outside" : ""}`).join("\n"),
    );
  }
  if (call.sourceUrl) body.push(`[Open the call in Arctic](${call.sourceUrl.replace(/[()\s]/g, encodeURIComponent)}), where its transcript stays.`);
  if (place.earlier) body.push(`An earlier page of these notes, with what people added to it, [is kept here](/p/${place.earlier}).`);
  return `${front.join("\n")}\n\n${body.join("\n\n")}\n`;
}

/**
 * A phone call's page (H14), from what Cape answered (./cape.ts): the same typed links to its company and deal (Cape is
 * no record type of the suite graph, so the call itself is a plain link back), then Cape's summary, the follow-up as
 * the action item a briefing reads, the agent's note and the outcome. Never the transcript: it stays in Cape, with the
 * recording, where the link goes.
 */
function renderPhoneCall(call: BrainCallPayload, phone: NonNullable<BrainCallPayload["phone"]>, place: Placement): string {
  const front = [
    "---",
    ...(place.company ? [`company: ${quoted(`[[fennec:company/${place.company.id}|${label(place.company.name)}]]`)}`] : []),
    ...(place.deal ? [`deal: ${quoted(`[[fennec:deal/${place.deal.id}|${label(place.deal.title)}]]`)}`] : []),
    "---",
  ];
  const body: string[] = [];
  const minutes = Math.round(call.durationSec / 60);
  body.push(`Phone call on ${formatDate(new Date(call.startedAt), { timeZone: "UTC" })}${minutes > 0 ? `, ${minutes} min` : ""}, ${phone.direction}${place.deal ? `, for ${label(place.deal.title)}` : ""}.`);
  const summary = phone.summary.map(plain).filter(Boolean);
  if (summary.length) body.push("## Summary", summary.map((l) => `- ${l}`).join("\n"));
  if (phone.followUp?.trim()) body.push("## Action items", `- ${plain(phone.followUp)}`);
  const note = (phone.note ?? "").replace(/\r\n?/g, "\n").split("\n").map(plain).filter(Boolean);
  if (note.length) body.push("## The agent's note", note.join("\n\n"));
  if (phone.outcome?.trim()) body.push("## Outcome", plain(phone.outcome));
  if (call.sourceUrl) body.push(`[Open the call in Cape](${call.sourceUrl.replace(/[()\s]/g, encodeURIComponent)}), where its recording and transcript stay.`);
  return `${front.join("\n")}\n\n${body.join("\n\n")}\n`;
}

/** Our own lines on a call page: never Arctic's or Cape's words, so never purged. */
const OWN_LINE = /^(Call on .+\.|An earlier page of these notes, with what people added to it, \[is kept here\]\(\/p\/[A-Za-z0-9_]+\)\.|Phone call on .+\.|\[Open the call in Arctic\]\(.*\), where its transcript stays\.|\[Open the call in Cape\]\(.*\), where its recording and transcript stay\.)$/;

/**
 * Each line Arctic wrote on a call page, as the page holds it: the summary, each decision, action item and topic,
 * each line of the notes. Not our own lines (the headings, the "Call on" line, the link back) and not who was there,
 * which is the calendar's. Read from the page's text, so a version made from an older push is read the same way as
 * the newest, and a redaction is the units an older version has that the new one does not.
 */
export function arcticUnits(markdown: string): string[] {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
  const units: string[] = [];
  let section = "";
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading && !/^###/.test(line)) {
      section = heading[1]!.trim();
      continue;
    }
    if (section === "Who was there" || OWN_LINE.test(line)) continue;
    const text = line.replace(/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "").trim();
    // A line already purged holds nothing of Arctic's to take out again.
    if (text.length >= 3 && !text.includes(PURGED)) units.push(text);
  }
  return [...new Set(units)];
}
