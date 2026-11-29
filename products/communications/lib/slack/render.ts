import { formatDateTime } from "@codefox/shared/format";
import { reasonLabel } from "@/lib/ai/reasons";
import { LIMITS, type Block, type SlackMessage } from "./block-kit";

// Every Slack message Culpeo posts is rendered here, from current rows, at send time (spec §5.1, §6). Pure: the
// outbox loads the view and this turns it into Block Kit plus the fallback `text` a phone notification reads.
// Slice 1 rendered the webhook notice and the test notice; slice 2 adds the thread layouts of §6.1 to §6.6 and the
// channel notice Check posts. Refusals (§6.7) arrive with replies in slice 3, the card's buttons in slice 4.

import type { CardButton, ClickRefusalCode, RelayNoticeCode } from "./plan";

/**
 * What leaves for Slack (§6.8). Between the two ends sits `summary`: the visitor's name and the agent's internal
 * summary of the conversation, with nothing the visitor wrote and no message mirrored.
 */
export type SlackContent = "full" | "summary" | "metadata";
// One of four, and at most one target: `@here`, a workspace user group, or one person. A person was added after
// a walk found that Slack answers ok to a mention of a group that does not exist and notifies nobody — a user
// can be confirmed before it is stored, and a group cannot.
export type SlackMention = { kind: "none" | "here" | "group" | "person"; groupId: string | null; userId: string | null };
export type NoticeEvent = "new" | "handoff" | "reopened";

export type NoticeView = {
  deliveryId: string;
  event: NoticeEvent;
  content: SlackContent;
  mention: SlackMention;
  inboxName: string;
  /** Only at `full`; the outbox does not even read these at `metadata`. */
  visitorName: string | null;
  quote: string | null;
  reason: string | null;
  at: Date;
  conversationId: string;
  baseUrl: string;
};

export type TestView = { deliveryId: string; mention: SlackMention; inboxName: string; at: Date; baseUrl: string };

// A section holds at most 3,000 characters (Appendix A §8); the quote is cut at 2,800, or shorter when the name line,
// the mention and the "continues in Culpeo" link need the room.
const QUOTE_BUDGET = 2_800;
const NAME_BUDGET = 200;
const TEXT_BUDGET = 300;

// Slack's three control characters. Escaping them is what stops visitor text pinging anyone (`<!here>`), forging a
// link (`<https://…|Open in Culpeo>`) or naming a user group: everything else Slack shows as typed.
function escapeChar(ch: string): string {
  return ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch;
}

export function escapeSlack(text: string): string {
  return text.replace(/[&<>]/g, escapeChar);
}

// Escapes and cuts in one pass, so the cut never lands inside an entity and the budget counts escaped characters.
// In quote mode every line starts with Slack's quote marker, which counts against the budget too.
function escapedWithin(raw: string, budget: number, quote = false): { text: string; cut: boolean } {
  let out = quote ? ">" : "";
  for (const ch of raw.replace(/\r\n?/g, "\n")) {
    const next = ch === "\n" ? (quote ? "\n>" : " ") : escapeChar(ch);
    if (out.length + next.length > budget) return { text: out.trimEnd(), cut: true };
    out += next;
  }
  return { text: out, cut: false };
}

export function conversationLink(baseUrl: string, conversationId: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/inbox?conversation=${encodeURIComponent(conversationId)}`;
}

/** The short reference staff can say aloud ("#4F2A"); the link is what finds the conversation. */
export function shortReference(conversationId: string): string {
  return `#${conversationId.replace(/-/g, "").slice(0, 4).toUpperCase()}`;
}

export function mentionToken(mention: SlackMention): string {
  if (mention.kind === "here") return "<!here>";
  if (mention.kind === "group" && mention.groupId) return `<!subteam^${mention.groupId}>`;
  if (mention.kind === "person" && mention.userId) return `<@${mention.userId}>`;
  return "";
}

// Slack's reader-local date token is not yet proved (Appendix B), so times are UTC text until slice 2 pins it.
function when(at: Date): string {
  return `${formatDateTime(at, { timeZone: "UTC" })} UTC`;
}

const EVENT_WORDS: Record<NoticeEvent, { verb: string; line: (reason: string | null) => string }> = {
  new: { verb: "needs a person", line: () => "new conversation" },
  handoff: { verb: "needs a person", line: (reason) => reasonLabel(reason) },
  reopened: { verb: "wrote again", line: () => "reopened" },
};

function blockId(deliveryId: string): string {
  return `cf:${deliveryId}`;
}

/**
 * One flat top-level message (webhooks return no `ts`, so they cannot thread; Appendix A §6): the card's first
 * section with its mention, and a context line with the inbox, the reason, the time, the reference and a plain
 * Open in Culpeo link. No buttons: a webhook app has no interactivity URL (Appendix B).
 */
export function renderWebhookNotice(view: NoticeView): SlackMessage {
  const full = view.content === "full";
  const mention = mentionToken(view.mention);
  const link = conversationLink(view.baseUrl, view.conversationId);
  const name = full && view.visitorName?.trim() ? escapedWithin(view.visitorName.trim(), NAME_BUDGET).text : "A visitor";
  const words = EVENT_WORDS[view.event];
  const inbox = escapedWithin(view.inboxName, NAME_BUDGET).text;
  let section = `${mention ? `${mention} ` : ""}*${name}* ${words.verb}`;
  let preview = "";
  if (full && view.quote?.trim()) {
    const more = `… <${link}|continues in Culpeo>`;
    // Whatever the name line and the link leave of the section, up to the quote's own budget.
    const budget = Math.min(QUOTE_BUDGET, LIMITS.sectionText - section.length - 1 - more.length);
    const quoted = escapedWithin(view.quote.trim(), budget, true);
    section += `\n${quoted.text}${quoted.cut ? more : ""}`;
    preview = `: ${escapedWithin(view.quote.trim(), TEXT_BUDGET).text}`;
  }
  const context = [inbox, words.line(view.reason), when(view.at), shortReference(view.conversationId), `<${link}|Open in Culpeo>`].join(" · ");
  const blocks: Block[] = [
    { type: "section", block_id: blockId(view.deliveryId), text: { type: "mrkdwn", text: section } },
    { type: "context", elements: [{ type: "mrkdwn", text: context }] },
  ];
  return {
    text: `${mention ? `${mention} ` : ""}${name} ${words.verb} · ${inbox}${preview}`,
    blocks,
    unfurl_links: false,
    unfurl_media: false,
  };
}

/** Send test: a sample notice, mention included, so the operator sees exactly what the channel will get. */
export function renderTestNotice(view: TestView): SlackMessage {
  const mention = mentionToken(view.mention);
  const inbox = escapedWithin(view.inboxName, NAME_BUDGET).text;
  const settings = `${view.baseUrl.replace(/\/+$/, "")}/settings?tab=slack`;
  return {
    text: `${mention ? `${mention} ` : ""}Test notice from Culpeo · ${inbox}`,
    blocks: [
      {
        type: "section",
        block_id: blockId(view.deliveryId),
        text: { type: "mrkdwn", text: `${mention ? `${mention} ` : ""}*Test notice* from Culpeo\nWhen a conversation in the ${inbox} inbox needs people, a notice like this appears here.` },
      },
      { type: "context", elements: [{ type: "mrkdwn", text: `${inbox} · ${when(view.at)} · <${settings}|Slack settings>` }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The thread (slice 2): a live card as the parent, then the conversation mirrored under it (spec §6.1 to §6.6).
// Every message is the app's own, with the author as a bold name line (no custom usernames or icons, §8).

/**
 * Slack's date token (Appendix A §8): each reader sees the time in their own time zone and clock, and a client that
 * cannot read the token shows the UTC text after the bar. Webhook notices keep the plain UTC text until a recorded
 * walk shows the token renders there as well.
 */
export function slackTime(at: Date): string {
  return `<!date^${Math.floor(at.getTime() / 1_000)}^{date_short_pretty} {time}|${when(at)}>`;
}

/** A name line and a body in one section, the body cut inside Slack's limit with the rest linked in Culpeo. */
function bodySection(header: string, body: string, link: string): string {
  const more = `… <${link}|continues in Culpeo>`;
  const budget = Math.min(QUOTE_BUDGET, LIMITS.sectionText - header.length - 1 - more.length);
  const escaped = escapedLines(body.trim(), budget);
  return `${header}\n${escaped.text}${escaped.cut ? more : ""}`;
}

// As escapedWithin, but keeping the message's own line breaks.
function escapedLines(raw: string, budget: number): { text: string; cut: boolean } {
  let out = "";
  for (const ch of raw.replace(/\r\n?/g, "\n")) {
    const next = escapeChar(ch);
    if (out.length + next.length > budget) return { text: out.trimEnd(), cut: true };
    out += next;
  }
  return { text: out, cut: false };
}

function preview(text: string): string {
  return escapedWithin(text.trim(), TEXT_BUDGET).text;
}

// The visitor's name is withheld at `metadata` and shown at the other two: at `summary` the card names who is
// waiting and summarises what they asked, which is the whole difference between that level and metadata.
function nameOf(content: SlackContent, visitorName: string | null, fallback: string): string {
  return content !== "metadata" && visitorName?.trim() ? escapedWithin(visitorName.trim(), NAME_BUDGET).text : fallback;
}

/** What the card says about its summary (§6.8). `unavailable` draws no line: the card is the metadata shape. */
export type CardSummaryState =
  | { state: "ready"; at: Date; newer: number }
  | { state: "pending" }
  | { state: "unavailable" };

function summaryWords(summary: CardSummaryState | null): string {
  if (!summary || summary.state === "unavailable") return "";
  // A conversation that moved after the summary was written says so, rather than reading as current.
  if (summary.state === "ready") {
    const newer = summary.newer > 0 ? ` · ${summary.newer} newer ${summary.newer === 1 ? "message" : "messages"}` : "";
    return `Summary as of ${slackTime(summary.at)}${newer}`;
  }
  return "Summary on its way";
}

export type CardHolder =
  | { kind: "agent" }
  | { kind: "waiting"; since: Date | null }
  | { kind: "assigned"; name: string }
  | { kind: "resolved"; by: string | null };

/**
 * The card's buttons, in the order §6.1 draws them, with the `action_id` each one sends back. One table: the
 * renderer reads it to draw a card and the accept path reads it to recognise a click, so a label and the id behind
 * it cannot drift apart.
 */
export const CARD_BUTTONS: { action: CardButton; actionId: string; label: string }[] = [
  { action: "take_over", actionId: "culpeo.take_over", label: "Take over" },
  { action: "assign_me", actionId: "culpeo.assign_me", label: "Assign to me" },
  { action: "return_to_agent", actionId: "culpeo.return_to_agent", label: "Return to agent" },
  { action: "resolve", actionId: "culpeo.resolve", label: "Resolve" },
  { action: "open", actionId: "culpeo.open", label: "Open in Culpeo" },
];

export type CardButtonState = {
  resolved: boolean;
  /** Who answers now. A resolved conversation still has one, and the status line shows Resolved over it. */
  agentHolds: boolean;
  /** The inbox is in auto mode with its gate active, so there is an agent to hand the conversation back to. */
  canReturnToAgent: boolean;
};

/**
 * Which buttons a card in this state carries (spec §5.4's table).
 *
 * DEPARTURE from that table's "people hold it and it is not mine", deliberate: a card is one message read by a
 * whole channel, so it has no "mine" to draw per person. Assign to me is shown whenever people hold the
 * conversation, and a click by whoever already holds it is refused on the click instead (lib/slack/click.ts).
 *
 * Return to agent also needs an unresolved conversation, which the table does not say: a resolved conversation
 * needs nobody, and the visitor's next message reopens it with the agent holding it anyway (§6.6).
 */
export function cardButtons(state: CardButtonState): CardButton[] {
  return [
    state.agentHolds ? "take_over" : "assign_me",
    ...(!state.agentHolds && !state.resolved && state.canReturnToAgent ? (["return_to_agent"] as const) : []),
    ...(state.resolved ? [] : (["resolve"] as const)),
    "open",
  ];
}

function actionsBlock(buttons: CardButton[], conversationId: string, link: string): Block {
  return {
    type: "actions",
    elements: CARD_BUTTONS.filter((button) => buttons.includes(button.action)).map((button) => ({
      type: "button",
      action_id: button.actionId,
      text: { type: "plain_text", text: button.label },
      // The conversation id travels in `value`, and the worker still checks it against the thread the card is in:
      // a payload is only trusted for the conversation its own message maps to (§5.4).
      ...(button.action === "open" ? { url: link } : { value: conversationId }),
    })),
  };
}

export type CardView = {
  deliveryId: string;
  content: SlackContent;
  /** The first post only: an update never notifies anyone again (spec §6.1). */
  mention: SlackMention | null;
  inboxName: string;
  /** Only at `full`; the outbox does not read them at `metadata`. */
  visitorName: string | null;
  quote: string | null;
  /** The thread opened because people were needed: "needs a person". Opened for every conversation: "started a conversation". */
  needsPeople: boolean;
  holder: CardHolder;
  /** The latest handoff reason code, if any. */
  reason: string | null;
  /** Below `full` no message is mirrored, so the card says how much there is and when the visitor last wrote. */
  activity: { messages: number; lastVisitorAt: Date | null } | null;
  /** At `summary` only: how the agent's summary stands. `quote` carries its text once it is ready. */
  summary: CardSummaryState | null;
  /** The two facts `holder` does not carry, for the buttons; see `cardButtons`. */
  agentHolds: boolean;
  canReturnToAgent: boolean;
  conversationId: string;
  baseUrl: string;
};

function holderWords(holder: CardHolder): string {
  if (holder.kind === "agent") return "*Agent handling*";
  if (holder.kind === "waiting") return holder.since ? `*Waiting for people* since ${slackTime(holder.since)}` : "*Waiting for people*";
  if (holder.kind === "assigned") return `*${escapedWithin(holder.name, NAME_BUDGET).text} is handling this*`;
  return holder.by ? `*Resolved by ${escapedWithin(holder.by, NAME_BUDGET).text}*` : "*Resolved*";
}

/**
 * The thread's parent, updated in place for the conversation's whole life. Since slice 4 it carries the actions
 * block of §6.1, and "Open in Culpeo" is one of its buttons rather than a link in the status line: one place to
 * press, and the line stays short enough to read on a phone.
 */
export function renderCard(view: CardView): SlackMessage {
  const full = view.content === "full";
  const mention = view.mention ? mentionToken(view.mention) : "";
  const link = conversationLink(view.baseUrl, view.conversationId);
  const name = nameOf(view.content, view.visitorName, "A visitor");
  const verb = view.needsPeople ? "needs a person" : "started a conversation";
  const inbox = escapedWithin(view.inboxName, NAME_BUDGET).text;
  let section = `${mention ? `${mention} ` : ""}*${name}* ${verb}`;
  let quoted = "";
  // `quote` is the visitor's message at full text and the agent's summary at `summary`; both are quoted under the
  // name line, cut inside Slack's limit with the rest linked in Culpeo. At metadata there is nothing to quote.
  if ((full || view.summary?.state === "ready") && view.quote?.trim()) {
    const more = `… <${link}|continues in Culpeo>`;
    const budget = Math.min(QUOTE_BUDGET, LIMITS.sectionText - section.length - 1 - more.length);
    const quote = escapedWithin(view.quote.trim(), budget, true);
    section += `\n${quote.text}${quote.cut ? more : ""}`;
    quoted = `: ${preview(view.quote)}`;
  }
  const status = [holderWords(view.holder), inbox, ...(view.reason ? [reasonLabel(view.reason)] : []), shortReference(view.conversationId)].join(" · ");
  const blocks: Block[] = [
    { type: "section", block_id: blockId(view.deliveryId), text: { type: "mrkdwn", text: section } },
    { type: "context", elements: [{ type: "mrkdwn", text: status }] },
  ];
  let activity = "";
  if (view.activity) {
    const count = `${view.activity.messages} ${view.activity.messages === 1 ? "message" : "messages"}`;
    const wrote = view.activity.lastVisitorAt ? `${view.content === "metadata" ? "The visitor" : name} wrote ${slackTime(view.activity.lastVisitorAt)} · ` : "";
    activity = `${wrote}${count}`;
  }
  // One line for both, so a card stays short enough to read on a phone: how the summary stands, then the activity.
  const second = [summaryWords(view.summary), activity].filter(Boolean).join(" · ");
  if (second) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: second }] });
  blocks.push(actionsBlock(cardButtons({ resolved: view.holder.kind === "resolved", agentHolds: view.agentHolds, canReturnToAgent: view.canReturnToAgent }), view.conversationId, link));
  return { text: `${mention ? `${mention} ` : ""}${name} ${verb} · ${inbox}${quoted}`, blocks, unfurl_links: false, unfurl_media: false };
}

export type TranscriptLine = { role: "visitor" | "agent" | "staff" | "note"; authorName: string; body: string; at: Date };
export type TranscriptView = { deliveryId: string; lines: TranscriptLine[]; earlier: number; conversationId: string; baseUrl: string };

/** The ten most recent messages before the thread opened, one section each, and how many older ones Culpeo holds. */
export const TRANSCRIPT_LINES = 10;

function lineHeader(role: TranscriptLine["role"], authorName: string): string {
  const author = escapedWithin(authorName.trim() || "Someone", NAME_BUDGET).text;
  if (role === "agent") return `*${author}* (agent)`;
  if (role === "note") return `*Note* · ${author}`;
  return `*${author}*`;
}

export function renderTranscript(view: TranscriptView): SlackMessage {
  const link = conversationLink(view.baseUrl, view.conversationId);
  const blocks: Block[] = [{ type: "section", block_id: blockId(view.deliveryId), text: { type: "mrkdwn", text: "*Conversation so far*" } }];
  for (const line of view.lines.slice(-TRANSCRIPT_LINES)) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: bodySection(`${lineHeader(line.role, line.authorName)} · ${slackTime(line.at)}`, line.body, link) } });
  }
  if (view.earlier > 0) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `${view.earlier} earlier ${view.earlier === 1 ? "message" : "messages"} in Culpeo · <${link}|Open in Culpeo>` }] });
  }
  const shown = Math.min(view.lines.length, TRANSCRIPT_LINES);
  return { text: `Conversation so far: ${shown} ${shown === 1 ? "message" : "messages"}`, blocks, unfurl_links: false, unfurl_media: false };
}

export type MirrorLayout =
  | { role: "visitor"; authorName: string; body: string; at: Date; attachments: number }
  | { role: "agent"; authorName: string; body: string; at: Date; citations: { title: string; versionNumber: number }[] }
  | { role: "staff"; authorName: string; body: string; at: Date }
  | { role: "note"; authorName: string; body: string; at: Date }
  | { role: "still_waiting"; agentName: string; visitorName: string | null; reason: string | null; at: Date };
export type MirrorView = MirrorLayout & { deliveryId: string; conversationId: string; baseUrl: string };

/** One message of the conversation, mirrored at full text (§6.3 to §6.5). */
export function renderMirror(view: MirrorView): SlackMessage {
  const link = conversationLink(view.baseUrl, view.conversationId);
  const id = blockId(view.deliveryId);
  if (view.role === "still_waiting") {
    const agent = escapedWithin(view.agentName, NAME_BUDGET).text;
    const visitor = view.visitorName?.trim() ? escapedWithin(view.visitorName.trim(), NAME_BUDGET).text : "the visitor";
    const line = `${agent} couldn't answer (${reasonLabel(view.reason)}) and told ${visitor} the team will reply.`;
    return { text: line, blocks: [{ type: "context", block_id: id, elements: [{ type: "mrkdwn", text: line }] }], unfurl_links: false, unfurl_media: false };
  }
  const author = escapedWithin(view.authorName.trim() || "Someone", NAME_BUDGET).text;
  const header = view.role === "note" ? `*Note* · ${author}` : `*${author}*`;
  let context: string;
  if (view.role === "visitor") {
    context = `Visitor · ${slackTime(view.at)}${view.attachments ? ` · ${view.attachments} ${view.attachments === 1 ? "attachment" : "attachments"} in Culpeo` : ""}`;
  } else if (view.role === "agent") {
    // Titles and version numbers only, never what the sources say.
    const cited = view.citations.length ? ` · cited ${view.citations.map((c) => `${escapedWithin(c.title, NAME_BUDGET).text} v${c.versionNumber}`).join(", ")}` : "";
    context = `Agent${cited} · ${slackTime(view.at)}`;
    if (context.length > LIMITS.contextText) context = `Agent · ${slackTime(view.at)}`;
  } else if (view.role === "staff") {
    context = `Replied in Culpeo · ${slackTime(view.at)}`;
  } else {
    context = "Internal note, not sent to the visitor";
  }
  const label = view.role === "agent" ? `${author} (agent)` : view.role === "note" ? `Note · ${author}` : author;
  return {
    text: `${label}: ${preview(view.body)}`,
    blocks: [
      { type: "section", block_id: id, text: { type: "mrkdwn", text: bodySection(header, view.body, link) } },
      { type: "context", elements: [{ type: "mrkdwn", text: context }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

export type RelayNoticeView = {
  deliveryId: string;
  code: RelayNoticeCode;
  /** Mentioned so Slack notifies the person whose message this is about. */
  slackUserId: string;
  /** The inbox's name, for the refusals that name it. Read when the notice is sent, never stored in the ref. */
  inboxName: string;
  /** Who holds the conversation now, for `owned`. */
  assigneeName: string | null;
  /** How late the message was, already in words ("2 hours"), for `late`. */
  lateness: string | null;
  conversationId: string;
  baseUrl: string;
};

/**
 * What the author reads in the thread when their message did not reach the visitor, or reached them only as a note
 * (§5.4). Two lines at most: what happened, and what to do about it.
 *
 * Not ephemeral and not a DM: it goes in the thread, under the message it is about, because the next person to read
 * the thread needs to know the reply they can see was never sent. The author is mentioned so their phone tells them.
 *
 * It carries none of the text it refused. A refusal that quoted the message would put a reply the operator chose not
 * to send into the channel anyway, and at `metadata` it would be the only visitor-adjacent text in the thread.
 */
export function renderRelayNotice(view: RelayNoticeView): SlackMessage {
  const inbox = escapedWithin(view.inboxName.trim() || "this", NAME_BUDGET).text;
  const who = escapedWithin(view.assigneeName?.trim() || "Someone else", NAME_BUDGET).text;
  const late = view.lateness?.trim() ? escapedWithin(view.lateness.trim(), NAME_BUDGET).text : "late";
  const link = conversationLink(view.baseUrl, view.conversationId);

  const WORDS: Record<RelayNoticeCode, { line: string; then?: string }> = {
    replies_off: { line: "Not sent. Replying from Slack is turned off for this inbox.", then: `Answer in Culpeo instead: <${link}|open the conversation>.` },
    has_files: { line: "Not sent. Files can't be sent from Slack; attach them in Culpeo.", then: `<${link}|Open the conversation>.` },
    empty: { line: "Not sent. There was nothing left once Slack's formatting was removed." },
    too_long: { line: "Not sent. Replies can be up to 10,000 characters.", then: "Shorten it, or answer in Culpeo." },
    foreign_workspace: { line: "Not sent. Only members of this workspace can reply to visitors." },
    bot: { line: "Not sent. Only people can reply to visitors." },
    no_email: {
      line: "Not sent. Culpeo can't tell which account is yours: Slack didn't share an email address for you.",
      then: "Ask a Culpeo manager to add you with the email address your Slack account uses.",
    },
    no_account: {
      line: `Not sent. Your Slack account isn't linked to an active Culpeo account with access to the ${inbox} inbox.`,
      then: "Ask a Culpeo manager to add you with the email address your Slack account uses.",
    },
    profile_unavailable: { line: "Not sent. Culpeo couldn't check who you are in Slack just now. Try again in a moment." },
    owned: { line: `Not sent. ${who} is handling this conversation.`, then: `Take it over in Culpeo first: <${link}|open the conversation>.` },
    late: { line: `Not sent: this reached Culpeo ${late} late. Send it again if it still applies.`, then: "It is kept in Culpeo as an internal note." },
    mention: { line: "Kept as a note, not sent: it mentions somebody, and mentions are for colleagues rather than visitors." },
    edit: { line: "Edits aren't sent. The visitor already has your original reply; send a new one to correct it." },
    delete: { line: "Deleting here doesn't unsend. The visitor already has your reply; send another to correct it." },
  };

  const words = WORDS[view.code];
  const mention = `<@${view.slackUserId}>`;
  const body = words.then ? `${mention} ${words.line}\n${words.then}` : `${mention} ${words.line}`;
  return {
    // The notification text reads the same, since a phone shows only `text`.
    text: `${words.line}`,
    blocks: [
      { type: "context", block_id: blockId(view.deliveryId), elements: [{ type: "mrkdwn", text: body }] },
      // §6.7: the one refusal with a way out in Slack. Taking the conversation over is what the author has to do
      // before their reply can go, and since slice 4 they can do it here instead of opening Culpeo.
      ...(view.code === "owned" ? [actionsBlock(["assign_me"], view.conversationId, link)] : []),
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

/**
 * What the person who clicked reads, and nobody else: an answer through the payload's `response_url`, ephemeral by
 * default (Appendix A §4).
 *
 * Short on purpose. The card beside it already says what the conversation is, and the one thing a refused click
 * needs to convey is why nothing happened — plus, when the answer is "not you", the one step that fixes it.
 */
export function clickRefusalWords(code: ClickRefusalCode, view: { inboxName: string }): string {
  const inbox = escapedWithin(view.inboxName.trim() || "this", NAME_BUDGET).text;
  const askAnAdmin = "Ask a Culpeo manager to add you with the email address your Slack account uses.";
  const WORDS: Record<ClickRefusalCode, string> = {
    // Who is pressing it: resolved exactly as for a reply (lib/slack/identity.ts), answered in fewer words.
    no_account: `You need a Culpeo account with access to the ${inbox} inbox to do that. ${askAnAdmin}`,
    no_email: `Culpeo can't tell which account is yours: Slack didn't share an email address for you. ${askAnAdmin}`,
    foreign_workspace: "Only members of this workspace can use these buttons.",
    bot: "Only people can use these buttons.",
    profile_unavailable: "Culpeo couldn't check who you are in Slack just now. Try again in a moment.",
    // The button was drawn on a card that has since moved on. The card is refreshed with it, so the next press is
    // against what the conversation is now.
    mine: "You already have this conversation.",
    resolved: "This conversation is already resolved.",
    with_agent: "The agent already has this conversation.",
    not_auto: "There is no agent to return this to: this inbox isn't answering automatically.",
    gone: "That conversation is no longer in Culpeo.",
  };
  return WORDS[code];
}

export type HandoffView = {
  deliveryId: string;
  content: SlackContent;
  mention: SlackMention;
  visitorName: string | null;
  reason: string | null;
  /** The line the visitor was told, the inbox's own handoff message; quoted at `full` only. */
  toldLine: string | null;
  /** The inbox answers after a handoff: the agent keeps answering from approved sources until someone replies. */
  keepsAnswering: boolean;
};

/** A handoff in an existing thread, broadcast to the channel too, with the mention (§6.2). */
export function renderHandoff(view: HandoffView): SlackMessage {
  const mention = mentionToken(view.mention);
  const name = nameOf(view.content, view.visitorName, "The visitor");
  const reason = reasonLabel(view.reason);
  const told = view.content === "full" && view.toldLine?.trim() ? `${name} was told: "${escapedWithin(view.toldLine.trim(), TEXT_BUDGET).text}"` : `${name} was told the team will reply.`;
  const keeps = view.keepsAnswering ? " The agent keeps answering from approved sources until someone replies." : "";
  return {
    text: `${mention ? `${mention} ` : ""}${name} needs a person: ${reason}`,
    blocks: [
      { type: "section", block_id: blockId(view.deliveryId), text: { type: "mrkdwn", text: `${mention ? `${mention} ` : ""}*Handed to people* · ${reason}` } },
      { type: "context", elements: [{ type: "mrkdwn", text: `${told}${keeps}` }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

export type ResolvedView = { deliveryId: string; content: SlackContent; visitorName: string | null; by: string | null; at: Date };

/** The thread's closing line (§6.6); the card turns Resolved on its own update. */
export function renderResolved(view: ResolvedView): SlackMessage {
  const by = view.by ? `Resolved by ${escapedWithin(view.by, NAME_BUDGET).text}` : "Resolved";
  const name = nameOf(view.content, view.visitorName, "the visitor");
  const tail = `If ${name} writes again, it reopens here.`;
  return {
    text: `${by}. ${tail}`,
    blocks: [{ type: "context", block_id: blockId(view.deliveryId), elements: [{ type: "mrkdwn", text: `${by} · ${slackTime(view.at)}. ${tail}` }] }],
    unfurl_links: false,
    unfurl_media: false,
  };
}

export type ReopenedView = { deliveryId: string; content: SlackContent; mention: SlackMention | null; visitorName: string | null };

/** The visitor wrote again in a resolved conversation: broadcast, with the mention when people are needed (§6.6). */
export function renderReopened(view: ReopenedView): SlackMessage {
  const mention = view.mention ? mentionToken(view.mention) : "";
  const name = nameOf(view.content, view.visitorName, "The visitor");
  return {
    text: `${mention ? `${mention} ` : ""}${name} wrote again · reopened`,
    blocks: [{ type: "section", block_id: blockId(view.deliveryId), text: { type: "mrkdwn", text: `${mention ? `${mention} ` : ""}*${name} wrote again* · reopened` } }],
    unfurl_links: false,
    unfurl_media: false,
  };
}

export type ChannelNoticeView = { inboxName: string; openThreadsFor: "needs_people" | "every_conversation"; baseUrl: string };

/** What Check posts (§3.2): one line that proves Culpeo can post in the channel and says what will appear there. */
export function renderChannelNotice(view: ChannelNoticeView): SlackMessage {
  const inbox = escapedWithin(view.inboxName, NAME_BUDGET).text;
  const line = view.openThreadsFor === "every_conversation"
    ? `Culpeo will open a thread here for each new ${inbox} conversation.`
    : `Culpeo will open a thread here for each ${inbox} conversation that needs people.`;
  const settings = `${view.baseUrl.replace(/\/+$/, "")}/settings?tab=slack`;
  return {
    text: line,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: line } },
      { type: "context", elements: [{ type: "mrkdwn", text: `<${settings}|Slack settings>` }] },
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}
