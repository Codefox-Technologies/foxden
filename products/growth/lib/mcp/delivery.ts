import { eq } from "drizzle-orm";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { getCampaign } from "@/lib/campaigns/campaigns";
import { templates } from "@/lib/db/schema";
import { campaignSpamTargets, checkSpam, worstOf, type SpamTarget } from "@/lib/delivery/spam/check";
import { SPAM_NOTE, type SpamResult } from "@/lib/delivery/spam/rules";
import { findStep } from "@/lib/journeys/definition";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { serviceDomains } from "@/lib/delivery/domains";
import { BOUNCE_KINDS, BOUNCE_MATCHED, BOUNCE_SOURCES, listBounceReports } from "@/lib/delivery/reports/list";
import { reportAddress, reportsView } from "@/lib/delivery/reports/setup";
import { getServiceRow } from "@/lib/delivery/router";
import { checkService, removeService, stopUsingService } from "@/lib/delivery/services";
import { checkMailbox, MAILBOX_REFUSE, mailboxView, removeMailbox } from "@/lib/delivery/mailbox/mailbox";
import { queueMailboxRead } from "@/lib/delivery/mailbox/read";
import { listServices, serviceActivity, serviceView, type ServiceView } from "@/lib/delivery/views";
import { SERVICE_REFUSE } from "@/lib/delivery/words";
import { arrivalView, listDmarcReports, type ArrivalDomain } from "@/lib/delivery/arrival";
import { VERDICT_WORDS } from "@/lib/delivery/arrival-words";
import type { RecordToAdd } from "@/lib/mail/dns";
import { setDomainRamp } from "@/lib/mail/ramp-switch";
import { RAMP_REFUSE } from "@/lib/mail/words";
import { answer, CHANGE, confirmProp, DESTROY, managersOnly, READ, refuse, type Tool } from "./kit";

/**
 * These read, check, stop using and remove; they never put a service in use, carry a key or a password, or set whom
 * Growth believes about bounces and complaints: a person does those on Settings, Sending (the parity map's `human`
 * exemptions).
 */

const SERVICE_ID = { type: "string", description: "A service_id from list_mail_services" } as const;
const CHECK = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

/** Never its key, a password or a trust anchor. */
export function serviceOut(s: ServiceView) {
  return {
    service_id: s.id,
    kind: s.kind,
    name: s.name,
    about: s.kindLine,
    in_use: s.use ?? "none",
    state: s.notSetUp ? "not_set_up" : s.state,
    why: s.stateWords,
    rest_cause: s.restCause,
    resting_until: s.restingUntil?.toISOString() ?? null,
    max_per_second: s.maxRate,
    checked_at: s.checkedAt?.toISOString() ?? null,
    provider_count_today: typeof s.facts.sent_24h === "number" ? s.facts.sent_24h : null,
    provider_quota_today: typeof s.facts.quota_24h === "number" ? s.facts.quota_24h : null,
    suite: s.suite,
    set_in: s.suite ? (s.setInAdmin ? "Foxden Admin" : "this server's settings") : "Settings, Sending",
    practice: s.practice,
  };
}

const listMailServicesTool: Tool = {
  def: {
    name: "list_mail_services",
    title: "List the mail services",
    description:
      `List every mail service ${HEAD.name}'s mail can go through, as Settings, Sending shows them: each service_id, its kind (suite: ` +
      "Foxden's own, set in Foxden Admin or the server's settings; ses: Amazon SES; postmark: Postmark; smtp: another mail server), " +
      "its name, whether it is in use (main, fallback, none), its state (ready, resting, refused, unchecked, unreadable, not_set_up) " +
      "and why, the most it takes a second, and Amazon's count today where known. A person who can manage adds one, changes its key " +
      "and chooses the main and the fallback on Settings, Sending only: no tool does. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => managersOnly(ctx) ?? answer({ services: (await listServices(getDb())).map(serviceOut) }),
};

const getMailServiceTool: Tool = {
  def: {
    name: "get_mail_service",
    title: "Get a mail service",
    description:
      "One mail service as list_mail_services gives it, with what its last check found (the sandbox, the account's health, the " +
      "quota, the stream), each sending domain's status on it with the records still to add, how its reports come back (set " +
      "up, confirmed, the last one, the last 7 days by kind, the address to give the provider) and what happened to it in the " +
      "last 30 days (checks, rests, changes), newest first. Never its key or Postmark's webhook credentials. " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { service_id: SERVICE_ID }, required: ["service_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx);
    if (no) return no;
    const db = getDb();
    const row = await getServiceRow(db, strArg(args.service_id));
    if (!row || row.archivedAt) return refuse(SERVICE_REFUSE.notFound);
    const since = new Date(Date.now() - 30 * 86_400_000);
    return answer({
      ...serviceOut(serviceView(row)),
      last_check: row.lastCheck ?? {},
      reports: await (async () => {
        const r = await reportsView(db, row);
        return {
          source: r.source ?? "none",
          set_up: r.setUp,
          confirmed_at: r.confirmedAt?.toISOString() ?? null,
          last_report_at: r.lastReportAt?.toISOString() ?? null,
          last_7_days: r.week,
          // Postmark's address carries the webhook's credentials: shown to a manager, on the service's page only.
          address: r.source === "postmark" ? "Shown to a person who can manage, on the service's page" : r.source === "ses" || r.source === "sendgrid" ? reportAddress(row.id) : null,
        };
      })(),
      domains: (await serviceDomains(db, row.id)).map((d) => ({
        domain_id: d.id,
        domain: d.domain,
        status: d.status,
        checked_at: d.checkedAt?.toISOString() ?? null,
        records_to_add: d.checks ? [d.checks.spf, d.checks.dkim, d.checks.dmarc].flatMap((r) => r.add) : [],
      })),
      recent: (await serviceActivity(db, row.id, since)).map((e) => ({ what: e.action.replace(/^mail\./, ""), at: e.at.toISOString(), ...e.meta })),
    });
  },
};

const checkMailServiceTool: Tool = {
  def: {
    name: "check_mail_service",
    title: "Check a mail service now",
    description:
      "Ask a mail service now whether it can carry mail, as Check now on its page does: Amazon SES's account (sandbox, sending, " +
      "health, quota) and configuration set, Postmark's server and stream, a mail server's sign-in. Sends nothing. A pass makes " +
      "a resting service ready again. Returns { service_id, passed, words, state, found }.",
    inputSchema: { type: "object", properties: { service_id: SERVICE_ID }, required: ["service_id"] },
    annotations: CHECK,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await checkService(getDb(), ctx.user, strArg(args.service_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ service_id: done.row.id, passed: done.found.ok, words: done.found.words, state: done.row.state, found: done.found.facts });
  },
};

const stopUsingMailServiceTool: Tool = {
  def: {
    name: "stop_using_mail_service",
    title: "Stop using a mail service",
    description:
      "Take a mail service out of use at once, as Stop using it on Settings, Sending does; never held. When the main stops, the " +
      "fallback becomes the main where every sender's domain passes on it; otherwise, or with no fallback, nothing is main and " +
      "every send pauses until a person chooses one on Settings, Sending (no tool can). Returns { service_id, changed, main, why } " +
      "(main: the service now carrying the mail, or null; why: the domain that kept the fallback from taking over).",
    inputSchema: { type: "object", properties: { service_id: SERVICE_ID }, required: ["service_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const id = strArg(args.service_id);
    const done = await stopUsingService(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({ service_id: id, changed: done.changed, main: done.main ? { service_id: done.main.id, name: done.main.name } : null, ...(done.why ? { why: done.why } : {}) });
  },
};

const removeMailServiceTool: Tool = {
  def: {
    name: "remove_mail_service",
    title: "Remove a mail service",
    description:
      "Remove a mail service that is out of use, as Remove on its page does: its key is deleted; what it sent keeps its name. " +
      "Refused for Foxden's own mail service and while it is in use (stop_using_mail_service first). Returns { service_id, removed: true }.",
    inputSchema: { type: "object", properties: { service_id: SERVICE_ID, ...confirmProp("service_id") }, required: ["service_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "service_id" },
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const id = strArg(args.service_id);
    const done = await removeService(getDb(), ctx.user, id);
    if (isRefused(done)) return refuse(done.error);
    return answer({ service_id: id, removed: true });
  },
};

const listBounceReportsTool: Tool = {
  def: {
    name: "list_bounce_reports",
    title: "List what came back",
    description:
      "What came back from every mail service and the bounce mailbox, newest first, as Settings, Sending, What came back shows " +
      "it: each report's source (resend, ses, postmark, sendgrid, mailbox), kind (hard, soft, complaint, unsubscribed, other: " +
      "a refusal of the sender, never held against the address), the address, the code and the server's words, what it " +
      "matched (campaign, test, confirmation, address_only: a bounce mailbox's report with no signed reference, soft at most; " +
      "none) and what was done (do_not_mail, counted, none). Filter by source, kind and matched; page with cursor. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", enum: [...BOUNCE_SOURCES], description: "Only reports from this source" },
        kind: { type: "string", enum: [...BOUNCE_KINDS], description: "Only reports of this kind" },
        matched: { type: "string", enum: [...BOUNCE_MATCHED], description: "Only reports that matched this" },
        cursor: { type: "string", description: "The next_cursor of the page before" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many (default 50)" },
      },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx);
    if (no) return no;
    const pick = <T extends string>(v: unknown, list: readonly T[]) => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined);
    const page = await listBounceReports(getDb(), {
      source: pick(args.source, BOUNCE_SOURCES),
      kind: pick(args.kind, BOUNCE_KINDS),
      matched: pick(args.matched, BOUNCE_MATCHED),
      cursor: typeof args.cursor === "string" ? args.cursor : null,
      limit: typeof args.limit === "number" ? args.limit : 50,
    });
    return answer({
      total: page.total,
      reports: page.rows.map((r) => ({
        report_id: r.id,
        received_at: r.receivedAt.toISOString(),
        source: r.source,
        service: r.serviceId ? { service_id: r.serviceId, name: r.serviceName } : null,
        kind: r.kind,
        address: r.address,
        code: r.code,
        detail: r.detail,
        matched: r.matched,
        campaign: r.campaignId ? { campaign_id: r.campaignId, name: r.campaignName } : null,
        done: r.action,
        soft_in_row: r.softInRow,
      })),
      next_cursor: page.next,
    });
  },
};

const getBounceMailboxTool: Tool = {
  def: {
    name: "get_bounce_mailbox",
    title: "Get the bounce mailbox",
    description:
      `The bounce mailbox ${HEAD.name} reads for a mail server that sends no reports, as Settings, Sending, Bounce mailbox shows it: ` +
      "its address, IMAP server, folder, what happens to a report once read, its state (unchecked, reading, failing, unreadable) " +
      "and why, when it was last read, the reports read in the last 7 days and how many matched the message that bounced, and " +
      "the services whose reports come to it. Never its password. A person who can manage sets it up or changes it on that page " +
      "only. Answers { mailbox: null } when none is set up. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const no = managersOnly(ctx);
    if (no) return no;
    const m = await mailboxView(getDb());
    if (!m) return answer({ mailbox: null, set_up_on: "Settings, Sending, Bounce mailbox" });
    return answer({
      mailbox: {
        address: m.address,
        host: m.host,
        port: m.port,
        security: m.security,
        user: m.username,
        folder: m.folder,
        after_read: m.afterRead,
        move_to: m.afterRead === "move" ? m.moveTo : null,
        state: m.state,
        why: m.stateWords,
        checked_at: m.checkedAt?.toISOString() ?? null,
        read_at: m.readAt?.toISOString() ?? null,
        practice: m.practice,
        last_7_days: { reports: m.week.read, matched: m.week.matched },
        services: m.services.map((x) => ({ service_id: x.id, name: x.name })),
      },
    });
  },
};

const checkBounceMailboxTool: Tool = {
  def: {
    name: "check_bounce_mailbox",
    title: "Check the bounce mailbox now",
    description:
      "Sign in to the bounce mailbox and open its folder now, as Check on its page does: answers whether it worked and the server's " +
      "words. Reads, moves and sends nothing. Returns { passed, words }.",
    inputSchema: { type: "object", properties: {} },
    annotations: CHECK,
  },
  handler: async (ctx) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await checkMailbox(getDb(), ctx.user);
    if (isRefused(done)) return refuse(done.error);
    return answer({ passed: done.ok, words: done.words });
  },
};

const readBounceMailboxTool: Tool = {
  def: {
    name: "read_bounce_mailbox",
    title: "Read the bounce mailbox now",
    description:
      `Queue a read of the bounce mailbox now, as Read now on its page does, instead of waiting for the next five-minute read. ${HEAD.name} ` +
      "reads the reports that came in since the last read; only one with its signed reference for the address that bounced can " +
      "put that address on the do-not-mail list. list_bounce_reports shows what it found. Returns { queued: true }.",
    inputSchema: { type: "object", properties: {} },
    annotations: CHANGE,
  },
  handler: async (ctx) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const done = await queueMailboxRead(getDb(), ctx.user);
    if (isRefused(done)) return refuse(done.error);
    return answer({ queued: true });
  },
};

const removeBounceMailboxTool: Tool = {
  def: {
    name: "remove_bounce_mailbox",
    title: "Remove the bounce mailbox",
    description:
      "Remove the bounce mailbox, as Remove on its page does: its password is deleted and it is read no more; what came back from " +
      "it is kept. The services whose reports came to it report nothing until a person chooses again on their page. Returns " +
      "{ removed: true, services } (the names of those services).",
    inputSchema: {
      type: "object",
      properties: { mailbox_address: { type: "string", description: "The bounce mailbox's address, from get_bounce_mailbox" }, ...confirmProp("mailbox_address") },
      required: ["mailbox_address", "confirm"],
    },
    annotations: DESTROY,
    confirm: { arg: "mailbox_address" },
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    const m = await mailboxView(getDb());
    if (!m) return refuse(MAILBOX_REFUSE.none);
    if (strArg(args.mailbox_address).trim().toLowerCase() !== m.address) return refuse(`The bounce mailbox is ${m.address}, not ${strArg(args.mailbox_address).slice(0, 320)}.`);
    const done = await removeMailbox(getDb(), ctx.user);
    if (isRefused(done)) return refuse(done.error);
    return answer({ removed: true, services: done.services });
  },
};

async function spamTargetOf(args: Record<string, unknown>): Promise<SpamTarget | { error: string }> {
  const db = getDb();
  const named = ["campaign_id", "template_id", "journey_id"].filter((k) => typeof args[k] === "string" && (args[k] as string).trim());
  if (named.length !== 1) return { error: "Name one email: a campaign_id, a template_id, or a journey_id with its step_id." };
  if (args.campaign_id) {
    const c = await getCampaign(db, strArg(args.campaign_id));
    if (!c) return { error: "There is no campaign with that campaign_id." };
    return c.frozen ? { document: c.frozen.document, subject: c.frozen.subject, senderId: c.frozen.sender.id } : { document: c.document, subject: c.subject, senderId: c.senderId };
  }
  if (args.template_id) {
    const [t] = await db.select({ document: templates.document, name: templates.name }).from(templates).where(eq(templates.id, strArg(args.template_id))).limit(1);
    if (!t) return { error: "There is no template with that template_id." };
    return { document: t.document, subject: "", senderId: null };
  }
  const j = await journeyWithVersions(db, strArg(args.journey_id));
  if (!j) return { error: "There is no journey with that journey_id." };
  const version = workingVersion(j);
  const step = version ? findStep(version.definition, strArg(args.step_id)) : null;
  if (!version || !step || step.kind !== "email") return { error: "That journey has no email with that step_id: get_journey lists its steps." };
  return { document: step.document, subject: step.subject, senderId: step.sender_id ?? version.definition.sender_id ?? null };
}

const checkEmailSpamTool: Tool = {
  def: {
    name: "check_email_spam",
    title: "Check an email for spam",
    description:
      "The spam check on one email as it would leave, as the Spam check card on a campaign's Check stage shows it: a score " +
      "where 5 means likely to be filtered, its band (fine under 3, worth_fixing 3 to under 5, likely_filtered 5 and over) " +
      "and each finding in words with its points and where it is fixed (write, sender, sending). Name a campaign_id, a " +
      "template_id, or a journey_id with the step_id of one of its emails. For a campaign with a test of versions, every " +
      "version is checked (versions) and the score is the highest one's (version). It is advice and never stops a send; it " +
      "cannot see the domain's reputation or what readers do. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: { type: "string", description: "A campaign_id from list_campaigns" },
        template_id: { type: "string", description: "A template_id from list_templates" },
        journey_id: { type: "string", description: "A journey_id from list_journeys, with step_id" },
        step_id: { type: "string", description: "The step_id of one of the journey's emails, from get_journey" },
      },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const target = await spamTargetOf(args);
    if ("error" in target) return refuse(target.error);
    const db = getDb();
    const out = (r: SpamResult) => ({ score: r.score, band: r.band, findings: r.findings.map((f) => ({ finding: f.words, points: f.points, fix: f.fix })) });
    // Every version is checked, and the answer's own score is the highest.
    const c = args.campaign_id ? await getCampaign(db, strArg(args.campaign_id)) : null;
    if (c && (c.frozen ? c.frozen.versions?.length : c.subjectTest)) {
      const targets = c.frozen
        ? [{ key: "a" as const, target }, ...(c.frozen.versions ?? []).map((v) => ({ key: v.key, target: { document: v.document, subject: v.subject, senderId: v.sender.id } }))]
        : await campaignSpamTargets(db, c);
      const versions = await Promise.all(targets.map(async (t) => ({ key: t.key, result: await checkSpam(db, { ...t.target, reader: ctx.user }) })));
      const worst = worstOf(versions);
      if (!worst?.result) return refuse("Its design cannot be read: open it in the editor and save it again.");
      return answer({ ...out(worst.result), version: worst.key, versions: versions.map((v) => ({ version: v.key, ...(v.result ? out(v.result) : { unreadable: true }) })), note: SPAM_NOTE });
    }
    const r = await checkSpam(db, { ...target, reader: ctx.user });
    if (!r) return refuse("Its design cannot be read: open it in the editor and save it again.");
    return answer({ ...out(r), note: SPAM_NOTE });
  },
};

const DOMAIN_ID = { type: "string", description: "A domain_id from list_sending_domains" } as const;

const recordOut = (r: RecordToAdd) => ({ type: r.type, name: r.name, value: r.value, ...(r.priority !== undefined ? { priority: r.priority } : {}) });

function arrivalOut(a: ArrivalDomain) {
  return {
    domain_id: a.domainId,
    domain: a.domain,
    verdict: a.verdict,
    verdict_words: VERDICT_WORDS[a.verdict].label,
    reasons: a.reasons,
    checked_at: a.checkedAt?.toISOString() ?? null,
    records: a.checks
      ? (["spf", "dkim", "dmarc"] as const).map((k) => ({ record: k, state: a.checks![k].state, sentence: a.checks![k].sentence, to_add: a.checks![k].add.map(recordOut) }))
      : null,
    dmarc_reports_to: { address: a.reports.address, sentence: a.reports.sentence, to_add: a.reports.add.map(recordOut) },
    dmarc_last_week: { reports: a.dmarc.reports, messages: a.dmarc.messages, passed: a.dmarc.passed, failed: a.dmarc.failed, failing_sources: a.dmarc.unknownSources, words: a.dmarc.words },
    failing_sources: a.failingSources.map((s) => ({ source_ip: s.sourceIp, messages: s.messages })),
    last_week: { handed: a.week.handed, hard_bounces: a.week.hardBounces, complaints: a.week.complaints, bounce_line_bp: a.week.bounceBp, words: a.week.words },
    today: {
      slow_start: a.today.rampOn,
      started_on: a.today.startedOn,
      week: a.today.rampOn ? a.today.week : null,
      cap: a.today.cap,
      sent: a.today.sent,
      left: a.today.left,
      next_week_cap: a.today.nextWeekCap,
      workspace_limit: a.today.workspaceLimit,
      words: a.today.words,
    },
  };
}

const getArrivalTool: Tool = {
  def: {
    name: "get_arrival",
    title: "Will my mail arrive?",
    description:
      "Whether mail from each sending domain is likely to reach the inbox, as Settings, Sending, Arrival shows it: a verdict (ready, " +
      "slowly: take it slowly, fix: fix this first) and its reasons; the SPF, DKIM and DMARC records with the exact record to add " +
      "(the DMARC one sends its reports to the bounce mailbox, and a report address on another domain gets the record that lets it " +
      "take them); last week's DMARC reports (messages sent as the domain, passed, failed, and the addresses that failed); last " +
      "week's hard bounces and complaints against the lines; and today's limit with its slow start. Give domain_id for one " +
      "domain. Changes nothing.",
    inputSchema: { type: "object", properties: { domain_id: { ...DOMAIN_ID, description: "Only this domain: a domain_id from list_sending_domains" } } },
    annotations: READ,
  },
  // Everyone who can use Growth reads it.
  handler: async (_ctx, args) => {
    const one = typeof args.domain_id === "string" && args.domain_id ? args.domain_id : undefined;
    const domains = await arrivalView(getDb(), new Date(), one);
    if (one && domains.length === 0) return refuse(RAMP_REFUSE.notFound);
    return answer({ domains: domains.map(arrivalOut) });
  },
};

const listDmarcReportsTool: Tool = {
  def: {
    name: "list_dmarc_reports",
    title: "List a domain's DMARC reports",
    description:
      `The DMARC aggregate reports mailbox providers (Google, Outlook and others) sent about mail sent as a domain, which ${HEAD.name} ` +
      "read from the bounce mailbox, newest first, as Settings, Sending, Arrival sums them: who sent each (org_name) and its id, " +
      "the period it covers, the domain's policy then, and how many messages it counted, passed and failed DMARC. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { domain_id: DOMAIN_ID, limit: { type: "integer", minimum: 1, maximum: 100, description: "How many (default 20)" } },
      required: ["domain_id"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const [domain] = await arrivalView(getDb(), new Date(), strArg(args.domain_id));
    if (!domain) return refuse(RAMP_REFUSE.notFound);
    const rows = await listDmarcReports(getDb(), domain.domainId, typeof args.limit === "number" ? args.limit : 20);
    return answer({
      domain_id: domain.domainId,
      domain: domain.domain,
      last_week: domain.dmarc.words,
      reports: rows.map((r) => ({
        report_id: r.id,
        org_name: r.orgName,
        provider_report_id: r.reportId,
        policy: r.policy,
        begins_at: r.beginsAt.toISOString(),
        ends_at: r.endsAt.toISOString(),
        messages: r.messages,
        passed: r.passed,
        failed: r.failed,
        received_at: r.receivedAt.toISOString(),
      })),
    });
  },
};

const setDomainRampTool: Tool = {
  def: {
    name: "set_domain_ramp",
    title: "Turn a domain's slow start on or off",
    description:
      "Turn a sending domain's slow start on or off, as the switch on Settings, Sending, Arrival does. On: it sends 200 messages a day " +
      "in its first week, doubling each week that goes well, up to the workspace's daily limit; turning it on again starts from " +
      "the first week. Off: only the daily limit applies. Off lets more mail go, so while what assistants ask waits for a person " +
      "a tool cannot turn it off. Returns { domain_id, slow_start, changed }.",
    inputSchema: {
      type: "object",
      properties: { domain_id: DOMAIN_ID, slow_start: { type: "boolean", description: "true to turn the slow start on, false to turn it off" } },
      required: ["domain_id", "slow_start"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const no = managersOnly(ctx, "change");
    if (no) return no;
    if (typeof args.slow_start !== "boolean") return refuse("slow_start must be true or false.");
    const done = await setDomainRamp(getDb(), ctx.user, strArg(args.domain_id), args.slow_start, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ domain_id: done.domainId, slow_start: done.rampOn, changed: done.changed });
  },
};

export const deliveryTools: readonly Tool[] = [
  listMailServicesTool,
  getMailServiceTool,
  checkMailServiceTool,
  stopUsingMailServiceTool,
  removeMailServiceTool,
  listBounceReportsTool,
  getBounceMailboxTool,
  checkBounceMailboxTool,
  readBounceMailboxTool,
  removeBounceMailboxTool,
  checkEmailSpamTool,
  getArrivalTool,
  listDmarcReportsTool,
  setDomainRampTool,
];
