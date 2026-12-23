import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { MARKDOWN_LIMIT, markdownToBlocks } from "@/lib/design/markdown";
import { ARCHIVE_LEAVES_OUT, listArchives, setArchiveChoice, topicCampaigns, updateArchive, type ArchiveStanding, type ArchiveSummary } from "@/lib/emails/archive";
import { answer, OUTWARD, READ, refuse, type Tool } from "./kit";

const markdownToEmailBlocks: Tool = {
  def: {
    name: "markdown_to_email_blocks",
    title: "Turn Markdown into email blocks",
    description:
      "Turn Markdown into email blocks, as the editor's Import, Paste Markdown does: headings, paragraphs and lists (to " +
      "three deep), links (https, mailto, tel), a picture on a line of its own, quotes, rules and merge fields written " +
      "{{first_name|there}}. Code, tables and raw HTML come in as words or not at all, each with a note. Saves nothing: " +
      "a block goes in an email's or a template's file (/swift/emails, /swift/templates). Returns { blocks, notes }.",
    inputSchema: {
      type: "object",
      properties: { markdown: { type: "string", maxLength: MARKDOWN_LIMIT, description: "The Markdown to turn into blocks" } },
      required: ["markdown"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const markdown = strArg(args.markdown);
    if (!markdown.trim()) return refuse("There is no Markdown to turn into blocks.");
    if (markdown.length > MARKDOWN_LIMIT) return refuse(`That is more Markdown than one email holds: at most ${MARKDOWN_LIMIT.toLocaleString("en-GB")} characters.`);
    return answer(markdownToBlocks(markdown));
  },
};

const archiveOut = (a: ArchiveSummary) => ({
  topic_id: a.topic.id,
  topic: a.topic.name,
  on: a.on,
  address: a.address,
  search_engines: a.searchEngines,
  show_new: a.showNew,
  form_id: a.formId,
  emails_shown: a.shown,
});

export const standingOut = (s: ArchiveStanding) => ({
  state: s.state,
  ...(s.why ? { why: s.why } : {}),
  ...(s.address ? { address: s.address } : {}),
  ...(s.state === "none" ? { will_show: s.willShow, choice: s.choice } : {}),
  ...(s.hiddenWhy ? { taken_out: s.hiddenWhy } : {}),
  ...(s.askedBy ? { asked_by: s.askedBy.name, asked_at: s.askedAt?.toISOString() ?? null } : {}),
  ...(s.sentBackReason ? { sent_back_reason: s.sentBackReason } : {}),
});

const getEmailArchive: Tool = {
  def: {
    name: "get_email_archive",
    title: "Read the public archive",
    description:
      "Read the public archive, as Emails, Public archives shows it. Without topic_id: each topic's archive (on, address, search " +
      "engines, show new campaigns, emails shown). With topic_id: its settings and its sent campaigns, newest first, 20 at " +
      "a time, each shown, waiting for a person, taken out, not shown, or why it cannot be (a journey's email, a small " +
      "segment's). render_email with campaign_id and place archive draws a campaign's archive copy.",
    inputSchema: {
      type: "object",
      properties: {
        topic_id: { type: "string", description: "A topic's id (list_topics): its archive and its sent campaigns" },
        cursor: { type: "string", description: "next_cursor from the last answer, for the next 20 campaigns" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const all = await listArchives(db);
    const topicId = strArg(args.topic_id);
    if (!topicId) return answer({ archives: all.map(archiveOut), leaves_out: ARCHIVE_LEAVES_OUT });
    const archive = all.find((a) => a.topic.id === topicId);
    if (!archive) return refuse("No live topic has that id: list_topics names them.");
    const page = Math.max(1, Math.min(500, Number(strArg(args.cursor) || "1") || 1));
    const sent = await topicCampaigns(db, topicId, page);
    return answer({
      archive: archiveOut(archive),
      campaigns: sent.rows.map((r) => ({ campaign_id: r.campaign.id, name: r.campaign.name, subject: r.campaign.frozen?.subject ?? r.campaign.subject, sent_at: r.campaign.finishedAt?.toISOString() ?? null, archive: standingOut(r.standing) })),
      next_cursor: sent.more ? String(page + 1) : null,
    });
  },
};

const updateEmailArchive: Tool = {
  def: {
    name: "update_email_archive",
    title: "Change a topic's public archive",
    description:
      "Turn a topic's public archive on or off and set its address (while no email shows in it), whether search engines may " +
      "list it, whether new campaigns show by default, and the sign-up form it offers (a hosted form that offers the " +
      `topic; empty for none). Only a person who can manage ${HEAD.name}, or their assistant. Answers the archive as it stands.`,
    inputSchema: {
      type: "object",
      properties: {
        topic_id: { type: "string", description: "The topic's id (list_topics)" },
        on: { type: "boolean", description: "Whether the archive is on: off, nothing in it shows" },
        address: { type: "string", maxLength: 40, description: "The archive's address after /e/: lowercase letters, digits and dashes" },
        search_engines: { type: "boolean", description: "Let search engines list it (off: noindex)" },
        show_new: { type: "boolean", description: "Whether a new campaign on this topic shows once it has gone, unless it says otherwise" },
        form_id: { type: "string", description: "The hosted form for Get it by email (list_forms), or empty for none" },
      },
      required: ["topic_id"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await updateArchive(getDb(), ctx.user, strArg(args.topic_id), {
      on: args.on,
      address: args.address,
      searchEngines: args.search_engines,
      showNew: args.show_new,
      formId: args.form_id,
    });
    if ("error" in done) return refuse(done.error);
    return answer(archiveOut(done));
  },
};

const setCampaignArchive: Tool = {
  def: {
    name: "set_campaign_archive",
    title: "Show an email in the public archive, or take it out",
    description:
      "Before a campaign goes: whether it shows in its topic's public archive once it has gone (part of the campaign, " +
      "released with it). Sent: show it, or take it out (at once). Showing a sent campaign through a tool waits for a person " +
      "while the hold is on: they see the archive copy and show it or send it back. " + ARCHIVE_LEAVES_OUT + " Answers what happened " +
      "(chosen, shown, asked, hidden, unchanged) and the campaign's place in the archive.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: { type: "string", description: "The campaign's id (list_campaigns)" },
        show: { type: "boolean", description: "true: show it; false: do not, or take it out" },
        note: { type: "string", maxLength: 500, description: "For a person deciding an ask: why it should show" },
      },
      required: ["campaign_id", "show"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await setArchiveChoice(getDb(), ctx.user, strArg(args.campaign_id), args.show, "tool", args.note);
    if ("error" in done) return refuse(done.error);
    return answer({ outcome: done.outcome, archive: standingOut(done.standing) });
  },
};

export const emailsTools: readonly Tool[] = [
  markdownToEmailBlocks,
  getEmailArchive,
  updateEmailArchive,
  setCampaignArchive,
];
