import { meetingsBooked } from "@/lib/booking/results";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getContact } from "@/lib/audience/contacts";
import { getCampaign } from "@/lib/campaigns/campaigns";
import { audienceByWeek, campaignsSideBySide, contactEmails, doNotMailByWeek, type CampaignLine } from "@/lib/campaigns/overview";
import { campaignResults, exportResults, linkResults, percent, type CampaignResults, type Figure, type LinkResult, type Outcomes } from "@/lib/campaigns/results";
import { pickWinner, setCampaignTest, setSubjectTest, TEST_LIMITS } from "@/lib/campaigns/subject-test";
import { CAMPAIGN_REFUSE, RECIPIENT_STATE_COPY, SKIP_COPY } from "@/lib/campaigns/words";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import type { SkipReason } from "@/lib/db/schema";
import { OPENED_AT_LEAST, SENT_WITH, TRACKING_COPY } from "@/lib/tracking/words";
import { answer, CHANGE, confirmProp, FINGERPRINT, READ, refuse, type Tool } from "./kit";

/**
 * The export and picking a test's winner are a manager's. Opens are always "opened, at least" and lead nothing; "did
 * not open" is never said, only "no recorded open".
 */

const CAMPAIGN_ID = { type: "string", description: "A campaign_id from list_campaigns" } as const;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const fraction = (s: number | null): number | null => (s === null ? null : Math.round(s * 10_000) / 10_000);

function figureOut(f: Figure) {
  return { count: f.n, share: fraction(f.share), share_words: percent(f.share), share_of: f.of };
}

export function outcomesOut(o: Outcomes) {
  return {
    sent: o.sent,
    delivered: figureOut(o.delivered),
    clicked: {
      people: o.clicked.n,
      share: fraction(o.clicked.share),
      share_words: percent(o.clicked.share),
      share_of: o.clicked.of,
      clicks: o.clicked.total,
      people_with_a_later_click: o.clicked.byPerson,
      people_with_only_early_clicks: o.clicked.onlyAutomatic,
      clicks_not_counting_early_ones: o.clicked.totalByPerson,
    },
    opened_at_least: { people: o.opened.n, share: fraction(o.opened.share), share_words: percent(o.opened.share), share_of: o.opened.of, opens: o.opened.total },
    bounced: figureOut(o.bounced),
    marked_as_spam: figureOut(o.spam),
    unsubscribed_from_this_email: figureOut(o.unsubscribed),
    no_click_and_no_recorded_open: o.neither,
  };
}

function linkOut(l: LinkResult) {
  return {
    link_id: l.linkId,
    position: l.position,
    destination: l.destination,
    words: l.words,
    tracked: l.untracked === null,
    not_tracked_because: l.untracked === "address" ? "its words are a web address, which must be the address it opens" : l.untracked === "mail" ? "a mail or telephone link" : null,
    people: l.people,
    clicks: l.clicks,
    share_of_clicks: fraction(l.share),
    share_words: percent(l.share),
  };
}

export function resultsOut(r: CampaignResults) {
  return {
    campaign_id: r.campaignId,
    tracked: r.tracked,
    sent_with: r.sentWith,
    ...outcomesOut(r.outcomes),
    // Compared, and the better one chosen, by people with a click after the first minute (subject-test.ts).
    subjects: r.variants?.map((v) => ({ subject_variant: v.variant, subject: v.subject, label: v.label, compared_by_people_who_clicked: v.outcomes.clicked.byPerson, test_group: outcomesOut(v.outcomes) })) ?? null,
    // A 95% interval of the difference in click share; the pick stands either way.
    ...(r.chance ? { chance: r.chance } : {}),
    first_week: r.timeline ? { hours_after_it_went: r.timeline.hours, people_who_had_clicked: r.timeline.clicked, people_with_a_recorded_open: r.timeline.opened } : null,
    links: r.links.map(linkOut),
    // Decided when it started.
    ...(r.whoSawWhat ? { who_saw_what: r.whoSawWhat.map((w) => ({ condition_id: w.id, name: w.name, ...(w.version ? { version: w.version } : {}), matched: w.matched, did_not: w.other })) } : {}),
    notes: { opens: r.notes.opens, early_clicks: r.notes.automatic, shares: "Delivered and bounced are shares of sent; the rest are shares of delivered." },
    capped: r.capped,
  };
}

const getResultsTool: Tool = {
  def: {
    name: "get_campaign_results",
    title: "Get an email's results",
    description:
      "Read what a sent campaign did, as its page's results show it: sent, delivered, people who clicked and every click, " +
      "opened at least (a weak signal: some mail apps open every email), bounced, marked as spam and unsubscribed from this " +
      "email, each with its share (delivered and bounced of sent, the rest of delivered); clicks within a minute of the email " +
      "going (likely a mail scanner) counted apart; how many had clicked and opened by each six hours of its first week; each link with its people " +
      "and clicks; and, for a test of two subjects, each subject's test group, compared by the people who clicked after the " +
      "first minute (compared_by_people_who_clicked; a mail scanner is not a reader). Whether it was sent with tracking, and " +
      "capped: how many it was not sent to because they were at the frequency cap (set_frequency_cap). meetings_booked: the " +
      "meetings booked in Arctic through the email's booking link, a cancelled one left out. Changes nothing.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID }, required: ["campaign_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const c = await getCampaign(db, strArg(args.campaign_id));
    if (!c) return refuse(CAMPAIGN_REFUSE.notFound);
    const results = await campaignResults(db, c);
    if (!results) return refuse("This campaign has not been sent: it has no results yet.");
    // A cancelled one left out.
    return answer({ ...resultsOut(results), meetings_booked: await meetingsBooked(db, { campaignId: c.id }) });
  },
};

const listLinksTool: Tool = {
  def: {
    name: "list_campaign_links",
    title: "List an email's links: which got the most clicks",
    description:
      "List every link of a sent campaign's email in the order a reader meets them, as its page's links table does: the " +
      "address it opens, the words on it, people who clicked it, clicks, and its share of all clicks. A link whose words " +
      "are a web address, and a mail or telephone link, go as written and are not counted (it says why). Changes nothing.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID }, required: ["campaign_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const c = await getCampaign(db, strArg(args.campaign_id));
    if (!c) return refuse(CAMPAIGN_REFUSE.notFound);
    if (!c.frozen) return refuse("This campaign has not been sent: its links are counted once it goes.");
    return answer({ campaign_id: c.id, sent_with: c.frozen.tracking ? SENT_WITH.tracked : SENT_WITH.untracked, links: (await linkResults(db, c.id)).map(linkOut) });
  },
};

const exportResultsTool: Tool = {
  def: {
    name: "export_campaign_results",
    title: "Export an email's results as CSV",
    description:
      "Export every recipient of a sent campaign with what happened, as its page's Export does, for a person who can manage " +
      "the app: address, names, state and why not sent, the subject they got, sent and delivered times, opens (at least), " +
      "clicks and those within a minute of sending, the links clicked, and when they unsubscribed from it. It comes back attached.",
    inputSchema: { type: "object", properties: { campaign_id: CAMPAIGN_ID }, required: ["campaign_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const out = await exportResults(getDb(), ctx.user, strArg(args.campaign_id));
    if (isRefused(out)) return refuse(out.error);
    const day = new Date().toISOString().slice(0, 10);
    return fileToolResult(
      { bytes: Buffer.from(out.csv, "utf8"), mimeType: "text/csv", fileName: `campaign-results-${day}.csv`, url: `${env().BASE_URL}/campaigns/${out.campaign.id}` },
      { recipients: out.count },
    );
  },
};

function lineOut(l: CampaignLine) {
  return {
    campaign_id: l.campaignId,
    name: l.name,
    subject: l.subject,
    state: l.state,
    started_at: iso(l.startedAt),
    tracked: l.tracked,
    sent: l.sent,
    delivered: figureOut(l.delivered),
    clicked: figureOut(l.clicked),
    unsubscribed: figureOut(l.unsubscribed),
    bounced: figureOut(l.bounced),
  };
}

const overviewTool: Tool = {
  def: {
    name: "get_results_overview",
    title: "Get the results overview",
    description:
      "Read the Results page: the recent sent campaigns side by side (sent, delivered, people who clicked, unsubscribed and " +
      "bounced, each with its share) so you can see which emails worked best; the audience by week (contacts added, people " +
      "who subscribed and who unsubscribed); and addresses added to the do-not-mail list by week and reason. Changes nothing.",
    inputSchema: { type: "object", properties: { campaigns: { type: "integer", minimum: 1, maximum: 50, description: "How many recent campaigns (default 12)" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const limit = typeof args.campaigns === "number" ? Math.max(1, Math.min(50, Math.floor(args.campaigns))) : 12;
    const [lines, audience, doNotMail] = await Promise.all([campaignsSideBySide(db, limit), audienceByWeek(db), doNotMailByWeek(db)]);
    return answer({
      campaigns: lines.map(lineOut),
      audience_by_week: { weeks_starting: audience.weeks, contacts_added: audience.added, subscribed: audience.subscribed, unsubscribed: audience.unsubscribed },
      do_not_mail_by_week: { weeks_starting: doNotMail.weeks, added_by_reason: doNotMail.byReason },
      notes: { opens: TRACKING_COPY.opensCaveat },
    });
  },
};

const contactEmailsTool: Tool = {
  def: {
    name: "list_contact_emails",
    title: "List a contact's emails",
    description:
      "List every campaign a contact was a recipient of, newest first, as their page's email history shows it: the subject " +
      "they got, whether it was sent and why not, delivered, opened at least, clicks and the links clicked, and whether they " +
      "unsubscribed from it. Changes nothing.",
    inputSchema: { type: "object", properties: { contact_id: { type: "string", description: "A contact_id from list_contacts" } }, required: ["contact_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const contact = await getContact(db, strArg(args.contact_id));
    if (!contact) return refuse("No contact has that id: list_contacts, or the Contacts page, names them.");
    const emails = await contactEmails(db, contact.id);
    return answer({
      contact_id: contact.id,
      emails: emails.map((e) => ({
        campaign_id: e.campaignId,
        campaign: e.name,
        subject: e.subject,
        subject_variant: e.variant,
        state: e.state,
        state_words: RECIPIENT_STATE_COPY[e.state].label,
        not_sent_because: e.skipReason ? SKIP_COPY[e.skipReason as SkipReason] : null,
        tracked: e.tracked,
        sent_at: iso(e.sentAt),
        delivered_at: iso(e.deliveredAt),
        opens_at_least: e.opens,
        first_opened_at: iso(e.firstOpenedAt),
        clicks: e.clicks,
        clicks_within_a_minute: e.autoClicks,
        first_clicked_at: iso(e.firstClickedAt),
        links_clicked: e.links,
        unsubscribed_at: iso(e.unsubscribedAt),
      })),
      notes: { opens: `${OPENED_AT_LEAST}: ${TRACKING_COPY.opensCaveat}` },
    });
  },
};

const setTestTool: Tool = {
  def: {
    name: "set_campaign_test",
    title: "Test two subjects on an email",
    description:
      "Give a draft campaign a second subject line to test against its own (an A/B test of two subject lines), change how " +
      `it is tested, or remove the test (subject ""), as its Send stage's Test two subjects does. Anyone may. Each subject ` +
      `goes to half of a test share of the audience (share_percent, ` +
      `${TEST_LIMITS.share.default} unless set, ${TEST_LIMITS.share.min} to ${TEST_LIMITS.share.max}); after wait_minutes ` +
      `(${TEST_LIMITS.waitMinutes.default} unless set) the subject more people clicked goes to everyone else (subject A, the ` +
      `campaign's own, on a tie or no clicks), or with pick "manual" a person who can manage the app picks. Each subject ` +
      `needs a test group of at least ${TEST_LIMITS.minGroup} people. Round A's tests: what is "subject", "body" (the email ` +
      `itself: versions b and c are then files of their own, /swift/emails/<name>.b.yaml) or "sender" (sender_id_b, sender_id_c), ` +
      `in versions 2 or 3 (subject_c for a third subject); one thing at a time. With pick "auto" the version more people ` +
      `clicked goes to the rest as part of the send's release, without asking again: say so when you ask to send. remove ` +
      `true removes the test. Returns the test.`,
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: CAMPAIGN_ID,
        subject: { type: "string", description: 'The second subject ("" removes the test)' },
        share_percent: { type: "integer", minimum: TEST_LIMITS.share.min, maximum: TEST_LIMITS.share.max, description: "Share of the audience the test goes to, split evenly" },
        wait_minutes: { type: "integer", minimum: TEST_LIMITS.waitMinutes.min, maximum: TEST_LIMITS.waitMinutes.max, description: "How long after the test has gone the rest wait" },
        pick: { type: "string", enum: ["auto", "manual"], description: "auto: by people who clicked; manual: a person who can manage picks" },
        what: { type: "string", enum: ["subject", "body", "sender"], description: "What the versions differ in: the subject, the email itself, or who it comes from" },
        versions: { type: "integer", enum: [2, 3], description: "How many versions, A included (default 2)" },
        subject_c: { type: "string", description: "Version C's subject, in a subject test of 3" },
        sender_id_b: { type: "string", description: "Version B's sender, in a sender test (list_senders)" },
        sender_id_c: { type: "string", description: "Version C's sender, in a sender test of 3 (list_senders)" },
        remove: { type: "boolean", description: "true removes the test (and a body test's versions b and c)" },
      },
      required: ["campaign_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    // An older test's fields alone keep the older test of two subjects; any of these makes the newer kind.
    const roundA = ["what", "versions", "subject_c", "sender_id_b", "sender_id_c", "remove"].some((k) => args[k] !== undefined);
    const common = { subject: args.subject, sharePercent: args.share_percent, waitMinutes: args.wait_minutes, pick: args.pick };
    const done = roundA
      ? await setCampaignTest(getDb(), ctx.user, strArg(args.campaign_id), { ...common, what: args.what, versions: args.versions, subjectC: args.subject_c, senderIdB: args.sender_id_b, senderIdC: args.sender_id_c, remove: args.remove })
      : await setSubjectTest(getDb(), ctx.user, strArg(args.campaign_id), common);
    if (isRefused(done)) return refuse(done.error);
    const t = done.subjectTest;
    return answer({
      campaign_id: done.id,
      test: t
        ? {
            subject_a: done.subject,
            subject_b: t.subject,
            share_percent: t.sharePercent,
            wait_minutes: t.waitMinutes,
            pick: t.pick,
            what: t.what ?? "subject",
            versions: t.versions ?? 2,
            ...(t.c?.subject ? { subject_c: t.c.subject } : {}),
            ...(t.b?.senderId ? { sender_id_b: t.b.senderId } : {}),
            ...(t.c?.senderId ? { sender_id_c: t.c.senderId } : {}),
          }
        : null,
    });
  },
};

const pickWinnerTool: Tool = {
  def: {
    name: "pick_campaign_winner",
    title: "Pick the subject the rest get",
    description:
      "Pick which subject of a campaign's test goes to the rest of its audience, as its page's Pick does, for a person who " +
      "can manage the app: once both subjects have reached their test groups (with pick \"manual\" it waits for this; with " +
      "\"auto\" this decides early). subject is \"a\" (the campaign's own) or \"b\" (the second), or \"c\" in a test of 3 versions. The rest are then sent, " +
      "unless the campaign is paused; mail that goes cannot be called back. It releases the rest, so while the workspace's " +
      "hold is on (get_agent_hold) it is refused through a tool, whoever's connection: a person picks on the campaign's " +
      "page. Pass confirm equal to campaign_id. Returns { campaign_id, state, winner }.",
    inputSchema: {
      type: "object",
      properties: { campaign_id: CAMPAIGN_ID, subject: { type: "string", enum: ["a", "b", "c"], description: "The version the rest get: a, b, or c in a test of 3" }, fingerprint: FINGERPRINT, ...confirmProp("campaign_id") },
      required: ["campaign_id", "subject", "confirm"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirm: { arg: "campaign_id" },
  },
  handler: async (ctx, args) => {
    const done = await pickWinner(getDb(), ctx.user, strArg(args.campaign_id), args.subject, "tool", new Date(), args.fingerprint);
    if (isRefused(done)) return refuse(done.error);
    return answer({ campaign_id: done.id, state: done.state, winner: done.testWinner });
  },
};

export const resultsTools: readonly Tool[] = [getResultsTool, listLinksTool, exportResultsTool, overviewTool, contactEmailsTool, setTestTool, pickWinnerTool];
