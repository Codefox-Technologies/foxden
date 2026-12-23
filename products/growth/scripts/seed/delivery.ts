import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { getCampaign } from "@/lib/campaigns/campaigns";
import { refreshCounts } from "@/lib/campaigns/counts";
import { fanoutPage } from "@/lib/campaigns/fanout";
import { freezeOf, writeLinks } from "@/lib/campaigns/release";
import { storeDmarcReport } from "@/lib/delivery/dmarc/store";
import type { DmarcAggregate, DmarcRow } from "@/lib/delivery/dmarc/parse";
import { addDomain, listDomains } from "@/lib/mail/domains";
import { utcDay } from "@/lib/mail/allowance";
import { dayAfter } from "@/lib/mail/ramp";
import { createSender, listSenders } from "@/lib/mail/senders";
import { letter } from "./journeys";
import type { ProviderReport } from "@codefox/shared/email/provider-reports.ts";
import { createCampaign, updateCampaign } from "@/lib/campaigns/campaigns";
import { auditEvents, campaignRecipients, campaigns, domainServiceChecks, images, mailServices, sendingDomainDays, sendingDomains, SUITE_SERVICE_ID } from "@/lib/db/schema";
import { practiceAllowed } from "@/lib/delivery/drivers/practice";
import { namedIdentity } from "@/lib/delivery/identity";
import { getMailbox, setMailbox } from "@/lib/delivery/mailbox/mailbox";
import { practiceMailboxAllowed } from "@/lib/delivery/mailbox/practice";
import { IN_DOUBT } from "@/lib/campaigns/send";
import { blankDocument } from "@/lib/design/document";
import { imagePath } from "@/lib/design/images";
import { newId } from "@/lib/ids";
import { growthTags } from "@/lib/mail/tags";
import { applyReport } from "@/lib/mail/reports";
import type { SeedCtx } from "./ctx";
import { stablePick, storyContacts } from "./story-people";

/**
 * Run after the areas before it, idempotent by name. Practice services send nothing, and are left out on
 * a server with no test mailbox; the rest still seeds.
 */
const SES = "Amazon SES (practice)";
const RELAY = "Larkmoor relay (practice)";
const BOUNCES = "bounces@larkmoor-supply.example";
const TOPIC_ARN = "arn:aws:sns:eu-west-1:123456789012:growth-ses-events";

export async function seedDelivery(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
  const [domain] = await db.select({ id: sendingDomains.id }).from(sendingDomains).where(and(eq(sendingDomains.domain, "news.larkmoor-supply.example"), isNull(sendingDomains.removedAt))).limit(1);
  const [november] = await db.select({ id: campaigns.id, startedAt: campaigns.startedAt }).from(campaigns).where(eq(campaigns.name, "November newsletter")).limit(1);

  let ses: string | null = null;
  let relay: string | null = null;
  if (practiceAllowed() && practiceMailboxAllowed()) {
    // The bounce mailbox first: the relay's reports come to it.
    if (!(await getMailbox(db))) {
      const set = await setMailbox(db, tamsin, { address: BOUNCES, host: "imap.larkmoor-supply.example", security: "tls", username: BOUNCES, folder: "INBOX", practice: "on" }, hoursAgo(24 * 9));
      if ("error" in set) throw new Error(`bounce mailbox: ${set.error}`);
    }
    const have = new Map((await db.select({ id: mailServices.id, name: mailServices.name }).from(mailServices).where(inArray(mailServices.name, [SES, RELAY]))).map((s) => [s.name, s.id]));
    ses = have.get(SES) ?? null;
    relay = have.get(RELAY) ?? null;
    if (!ses || !relay) {
      ses ??= newId("msv");
      relay ??= newId("msv");
      const checked = hoursAgo(0.05);
      await db.transaction(async (tx) => {
        await tx.update(mailServices).set({ use: null }).where(eq(mailServices.id, SUITE_SERVICE_ID));
        await tx
          .insert(mailServices)
          .values([
            {
              id: ses!,
              kind: "ses",
              name: SES,
              practice: true,
              settings: { region: "eu-west-1", configuration_set: "growth-marketing" },
              use: "main",
              state: "ready",
              stateWords: "The practice account answered. Sending is on.",
              maxRate: 14,
              checkedAt: checked,
              lastCheck: { sandbox: false, sending_enabled: true, health: "HEALTHY", max_send_rate: 14, quota_24h: 50000, sent_24h: 140, configuration_set: "growth-marketing" },
              reports: "own",
              reportsSettings: { topic_arn: TOPIC_ARN, confirmed_at: hoursAgo(24 * 9).toISOString() },
              createdBy: tamsin.id,
              createdAt: hoursAgo(24 * 9),
            },
            {
              id: relay!,
              kind: "smtp",
              name: RELAY,
              practice: true,
              settings: { host: "relay.larkmoor-supply.example", port: 587, security: "starttls", user: "growth" },
              use: "fallback",
              state: "ready",
              stateWords: "relay.larkmoor-supply.example answered and took the sign-in.",
              checkedAt: checked,
              lastCheck: { host: "relay.larkmoor-supply.example", signed_in: true },
              reports: "mailbox",
              reportsSettings: { mailbox_address: BOUNCES },
              createdBy: tamsin.id,
              createdAt: hoursAgo(24 * 9),
            },
          ])
          .onConflictDoNothing();
      });
    }
    if (domain) {
      for (const serviceId of [ses, relay])
        await db
          .insert(domainServiceChecks)
          .values({ domainId: domain.id, serviceId, status: "passing", checkedAt: hoursAgo(2) })
          .onConflictDoUpdate({ target: [domainServiceChecks.domainId, domainServiceChecks.serviceId], set: { status: "passing" } });
    }

    if (november?.startedAt) {
      const [moved] = (await db.execute(sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'mail.service_resting' AND meta->>'campaign_id' = ${november.id}`)) as unknown as Array<{ n: number }>;
      if (!moved?.n) {
        const sesId = namedIdentity({ id: ses, kind: "ses", practice: true, settings: { region: "eu-west-1" } }, null);
        const relayId = namedIdentity({ id: relay, kind: "smtp", practice: true, settings: {} }, null);
        // Only what was handed over: a row skipped (unsubscribed, on the do-not-mail list) went through nothing.
        const rows = await db
          .select({ contactId: campaignRecipients.contactId })
          .from(campaignRecipients)
          .where(and(eq(campaignRecipients.campaignId, november.id), inArray(campaignRecipients.state, ["sent", "delivered", "bounced", "complained", "failed"])))
          .orderBy(campaignRecipients.contactId);
        const relayShare = Math.round(rows.length * (4578 / 14211));
        const split = rows.length - relayShare;
        await db.update(campaignRecipients).set({ firstProvider: sesId }).where(and(eq(campaignRecipients.campaignId, november.id), inArray(campaignRecipients.contactId, rows.slice(0, split).map((r) => r.contactId))));
        await db.update(campaignRecipients).set({ firstProvider: relayId }).where(and(eq(campaignRecipients.campaignId, november.id), inArray(campaignRecipients.contactId, rows.slice(split).map((r) => r.contactId))));
        const doubt = rows[Math.floor(split / 2)];
        if (doubt) await db.update(campaignRecipients).set({ state: "failed", failure: IN_DOUBT, nextAttemptAt: null }).where(and(eq(campaignRecipients.campaignId, november.id), eq(campaignRecipients.contactId, doubt.contactId)));
        const rested = new Date(november.startedAt.getTime() + 9 * 60_000);
        await db.insert(auditEvents).values([
          { id: newId("aud"), actorType: "system", action: "mail.service_resting", targetType: "mail_service", targetId: ses, meta: { kind: "ses", cause: "outage", campaign_id: november.id, moved: true, fallback_id: relay }, at: rested },
          { id: newId("aud"), actorType: "system", action: "mail.service_back", targetType: "mail_service", targetId: ses, meta: { kind: "ses" }, at: new Date(rested.getTime() + 11 * 60_000) },
        ]);
      }
    }
  }

  // Through the real report path, each kept once by its id.
  if (november) {
    // Picked by address, never by a run's random ids, and never one of the people the stories name (Nina
    // Hale bounced here).
    const all = await db.select({ contactId: campaignRecipients.contactId, email: campaignRecipients.email }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, november.id), inArray(campaignRecipients.state, ["sent", "delivered"])));
    const rows = stablePick(all, await storyContacts(db), "november-reports").slice(0, 9);
    const tags = (contactId: string) => Object.fromEntries(growthTags("campaign", { campaign_id: november.id, contact_id: contactId }).map((t) => [t.name, t.value]));
    const report = (n: number, r: { contactId: string; email: string }, kind: "hard" | "soft" | "complaint"): ProviderReport => {
      const base = { provider: "ses" as const, deliveryId: `seed-delivery-${november.id}-${n}`, messageId: null, tags: tags(r.contactId), to: [r.email], at: hoursAgo(24 * 6 - n) };
      return kind === "complaint" ? { ...base, type: "complained" } : { ...base, type: "bounced", bounce: kind, code: kind === "hard" ? "5.1.1" : "5.2.2", detail: kind === "hard" ? "smtp; 550 5.1.1 user unknown" : "smtp; 552 5.2.2 mailbox full" };
    };
    const kinds: Array<"hard" | "soft" | "complaint"> = ["hard", "hard", "hard", "hard", "complaint", "soft", "soft", "soft"];
    for (const [n, r] of rows.slice(0, kinds.length).entries()) await applyReport(db, report(n, r, kinds[n]!), { serviceId: ses });
    const box = await getMailbox(db);
    if (box) {
      await applyReport(
        db,
        { provider: "mailbox", deliveryId: `seed-delivery-mailbox-unmatched`, messageId: null, tags: {}, to: ["someone.else@elsewhere.example"], at: hoursAgo(30), type: "bounced", bounce: "hard", code: "5.1.1", detail: "550 5.1.1 Recipient address rejected: User unknown" },
        { mailboxId: box.id, matched: "none" },
      );
    }
  }

  await seedArrival(ctx, domain?.id ?? null);

  const [december] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, "December newsletter")).limit(1);
  if (!december) {
    const [picture] = await db.select({ name: images.name, alt: images.originalName }).from(images).orderBy(images.createdAt).limit(1);
    const doc = blankDocument();
    const made = await createCampaign(db, tamsin, { name: "December newsletter" });
    if ("error" in made) throw new Error(`December newsletter: ${made.error}`);
    const ready = await updateCampaign(db, tamsin, made.id, {
      subject: "DECEMBER RACKING DEALS",
      topicId: ctx.topics.newsletter,
      audience: "topic",
      document: {
        ...doc,
        settings: { ...doc.settings, preheader: "Cold-store racking, this month only." },
        blocks: [
          ...(picture ? [{ type: "image", id: "decimg01", src: imagePath(picture.name), alt: "Racking in a cold store", width: 100, align: "center" }] : []),
          { type: "text", id: "dectxt01", align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Racking deals for December." }] }] } },
        ],
      },
    });
    if ("error" in ready) throw new Error(`December newsletter: ${ready.error}`);
  }
}

/**
 * Reports go through `storeDmarcReport`, each kept once by its provider's id, so a second run on the
 * same day adds nothing.
 */
const OFFERS = "offers.larkmoor-supply.example";
const OFFERS_NOTE =
  "Demo: larkmoor-supply.example is a made-up domain with no DNS of its own. These records were read from the demo's stand-in when it was set up; every email the demo sends is captured, never delivered.";
const OFFERS_SENDS = [
  { name: "Trade counter: winter opening hours", daysAgo: 3, subject: "The trade counter's winter hours", heading: "Winter hours at the trade counter", line: "From Monday the counter opens at seven and closes at four, Saturdays until noon.", button: "See the hours", href: "https://larkmoor-supply.example/trade-counter", preheader: "Open at seven from Monday." },
  { name: "Trade counter: last orders before the holidays", daysAgo: 1, subject: "Last orders before the holidays", heading: "Last orders before the holidays", line: "Order by Friday for delivery before the break; the counter reopens on 4 January.", button: "Order now", href: "https://larkmoor-supply.example/trade-counter", preheader: "Order by Friday." },
] as const;

async function seedArrival(ctx: SeedCtx, demoDomainId: string | null): Promise<void> {
  const { db, tamsin, now } = ctx;
  const today = utcDay(now);
  const [box] = await db.execute(sql`SELECT id FROM bounce_mailboxes WHERE removed_at IS NULL LIMIT 1`) as unknown as Array<{ id: string }>;

  // As the claim counts every send against a domain.
  if (demoDomainId) {
    await db.execute(sql`
      UPDATE campaign_recipients r SET allowance_domain_id = ${demoDomainId}
      FROM campaigns c
      WHERE c.id = r.campaign_id AND r.allowance_domain_id IS NULL AND r.allowance_taken AND r.state IN ('sent', 'delivered', 'bounced', 'complained')
        AND c.frozen->'sender'->>'domainId' = ${demoDomainId}
        AND coalesce(r.sent_at, r.first_attempt_at, r.queued_at) > ${new Date(now.getTime() - 8 * 86_400_000).toISOString()}::timestamptz`);

    const pass = (sourceIp: string, messages: number): DmarcRow => ({ sourceIp, messages, disposition: "none", dkim: "pass", spf: "pass", passed: true, headerFrom: "news.larkmoor-supply.example", dkimDomain: "news.larkmoor-supply.example", spfDomain: "news.larkmoor-supply.example" });
    const fail = (sourceIp: string, messages: number): DmarcRow => ({ sourceIp, messages, disposition: "none", dkim: "fail", spf: "fail", passed: false, headerFrom: "news.larkmoor-supply.example", dkimDomain: null, spfDomain: "mailer.unknown.example" });
    const reports: DmarcAggregate[] = [];
    for (let back = 1; back <= 6; back++) {
      const day = dayAfter(today, -back);
      const begins = new Date(`${day}T00:00:00Z`);
      const ends = new Date(`${day}T23:59:59Z`);
      reports.push({ orgName: "google.com", orgEmail: "noreply-dmarc-support@google.com", reportId: `larkmoor-${day.replaceAll("-", "")}-g`, begins, ends, domain: "news.larkmoor-supply.example", policy: "none", rows: [pass("192.0.2.10", 120 + back * 17), pass("192.0.2.11", 40 + back * 5), ...(back % 2 ? [fail("203.0.113.7", 2 + back)] : [])] });
      if (back <= 4) reports.push({ orgName: "Enterprise Outlook", orgEmail: "dmarcreport@microsoft.com", reportId: `larkmoor-${day.replaceAll("-", "")}-o`, begins, ends, domain: "news.larkmoor-supply.example", policy: "none", rows: [pass("192.0.2.10", 30 + back * 4), ...(back === 2 ? [fail("198.51.100.23", 3)] : [])] });
    }
    for (const r of reports) await storeDmarcReport(db, r, { mailboxId: box?.id ?? null, now: new Date(Math.min(now.getTime(), r.ends.getTime() + 6 * 3_600_000)) });
  }

  // Checked through a stand-in as the demo domain is.
  const records: Record<string, string[]> = {
    [OFFERS]: ["v=spf1 include:mail.larkmoor-supply.example ~all"],
    [`s1._domainkey.${OFFERS}`]: ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ"],
    [`_dmarc.${OFFERS}`]: ["v=DMARC1; p=none; rua=mailto:bounces@larkmoor-supply.example"],
  };
  const standIn = { dns: { txt: async (name: string) => records[name] ?? [] }, provider: { kind: "smtp" as const } };
  let offers = (await listDomains(db)).find((d) => d.domain === OFFERS);
  if (!offers) {
    const made = await addDomain(db, tamsin, { domain: OFFERS, dkimSelector: "s1" }, standIn);
    if ("error" in made) throw new Error(`${OFFERS}: ${made.error}`);
    await db.execute(sql`UPDATE sending_domains SET checks = jsonb_set(checks, '{note}', to_jsonb(${OFFERS_NOTE}::text)), created_at = ${new Date(now.getTime() - 5 * 86_400_000).toISOString()}::timestamptz WHERE id = ${made.id}`);
    offers = (await listDomains(db)).find((d) => d.domain === OFFERS)!;
  }
  const started = dayAfter(today, -OFFERS_SENDS[0].daysAgo);
  await db.update(sendingDomains).set({ rampOff: false, rampStartedOn: started }).where(and(eq(sendingDomains.id, offers.id), isNull(sendingDomains.rampStartedOn)));
  let sender = (await listSenders(db)).find((x) => x.email === `counter@${OFFERS}`);
  if (!sender) {
    const made = await createSender(db, tamsin, { name: "Larkmoor Trade Counter", email: `counter@${OFFERS}`, replyTo: "hello@larkmoor-supply.example" });
    if ("error" in made) throw new Error(`the trade counter's sender: ${made.error}`);
    sender = (await listSenders(db)).find((x) => x.email === `counter@${OFFERS}`)!;
  }

  // Each within the day's 200 and counted against the domain's day.
  const have = new Set((await db.select({ name: campaigns.name }).from(campaigns)).map((c) => c.name));
  for (const send of OFFERS_SENDS) {
    if (have.has(send.name)) continue;
    const made = await createCampaign(db, tamsin, { name: send.name });
    if ("error" in made) throw new Error(`${send.name}: ${made.error}`);
    const ready = await updateCampaign(db, tamsin, made.id, { subject: send.subject, topicId: ctx.topics.product, audience: "topic", senderId: sender.id, document: letter(send.heading, send.line, { label: send.button, href: send.href }, send.preheader) });
    if ("error" in ready) throw new Error(`${send.name}: ${ready.error}`);
    const day = dayAfter(today, -send.daysAgo);
    const at = new Date(`${day}T15:20:00Z`);
    const frozen = await freezeOf(db, (await getCampaign(db, made.id))!, at);
    if ("error" in frozen) throw new Error(`${send.name}: ${frozen.error}`);
    await db.transaction((tx) => writeLinks(tx, made.id, frozen));
    await db.update(campaigns).set({ state: "paused", pauseReason: "person", stage: "send", frozen, startedAt: at, watchFrom: at, releasedBy: tamsin.id, updatedAt: at }).where(eq(campaigns.id, made.id));
    for (let i = 0; i < 100 && !(await fanoutPage(db, made.id)); i++);
    const handed = (await db.execute(sql`
      WITH picked AS (SELECT contact_id FROM campaign_recipients WHERE campaign_id = ${made.id} AND state = 'queued' ORDER BY md5(lower(email)) LIMIT 200)
      UPDATE campaign_recipients r SET state = 'sent', attempts = 1, allowance_taken = true, allowance_domain_id = ${offers.id},
        provider_message_id = 'seed-' || r.campaign_id || '-' || r.contact_id,
        first_attempt_at = ${at.toISOString()}::timestamptz + (abs(hashtext(r.contact_id)) % 600) * interval '1 second',
        sent_at = ${at.toISOString()}::timestamptz + (abs(hashtext(r.contact_id)) % 600) * interval '1 second'
      FROM picked WHERE r.campaign_id = ${made.id} AND r.contact_id = picked.contact_id
      RETURNING r.contact_id, r.email, r.sent_at`)) as unknown as Array<{ contact_id: string; email: string; sent_at: string }>;
    for (const r of handed) {
      const tags = Object.fromEntries(growthTags("campaign", { campaign_id: made.id, contact_id: r.contact_id }).map((t) => [t.name, t.value]));
      await applyReport(db, { provider: "resend", deliveryId: `seed_${made.id}_${r.contact_id}`, messageId: `seed-${made.id}-${r.contact_id}`, tags, to: [r.email], at: new Date(new Date(r.sent_at).getTime() + 20_000), type: "delivered" });
    }
    await db
      .insert(sendingDomainDays)
      .values({ domainId: offers.id, day, cap: 200, sent: handed.length })
      .onConflictDoUpdate({ target: [sendingDomainDays.domainId, sendingDomainDays.day], set: { sent: sql`${sendingDomainDays.sent} + ${handed.length}` } });
    await db.execute(sql`INSERT INTO mail_daily_counts (day, sent) VALUES (${day}, ${handed.length}) ON CONFLICT (day) DO UPDATE SET sent = mail_daily_counts.sent + ${handed.length}`);
    const finished = new Date(at.getTime() + 15 * 60_000);
    await db.update(campaigns).set({ state: "sent", pauseReason: null, finishedAt: finished, updatedAt: finished }).where(eq(campaigns.id, made.id));
    const counts = await refreshCounts(db, made.id);
    await writeAudit(db, { actor: { type: "system" }, action: "campaign.sent", targetType: "campaign", targetId: made.id, meta: { count: counts.handed } });
  }
}
