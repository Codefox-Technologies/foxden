import { eq, sql } from "drizzle-orm";
import { createSegment } from "@/lib/audience/segments";
import { adAccounts, adAudiences, adClicks, campaigns, forms, segments } from "@/lib/db/schema";
import { updateForm } from "@/lib/forms/forms";
import { newId } from "@/lib/ids";
import { connectChosenAccounts } from "@/lib/paid/accounts";
import { createAudience, getAudience, updateAudience } from "@/lib/paid/audiences";
import { finishConnect, openGrant, startConnect } from "@/lib/paid/connect";
import { recordAdsPermission } from "@/lib/paid/permission";
import { PRACTICE_CODE, practiceDir } from "@/lib/paid/platforms/practice";
import { drawnQuestion } from "@/lib/paid/question";
import { pauseAudience, startAudience } from "@/lib/paid/release";
import { ZONE } from "./ctx";
import { storyContacts } from "./story-people";
import { removeAudience, removeDestination, removePeople, syncDestination } from "@/lib/paid/sync";
import type { SeedCtx } from "./ctx";

/**
 * Made by name, so a second run changes nothing. Every call lands in the practice folder: without
 * `PAID_FAKE_DIR` nothing is made. The answers keep the moment the seed gave them: the record is
 * append-only for the app's login.
 */
export async function seedPaid(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, agent, now } = ctx;
  if (!practiceDir()) {
    console.log("Ads: PAID_FAKE_DIR is not set, so no practice ad accounts or audiences were seeded.");
    return;
  }
  // The audience jobs this part queues are run by hand below, so it takes its own off the queue at its
  // end: only those queued since it began. A removal a later part queues stays for the worker.
  const [{ began }] = (await db.execute(sql`SELECT now()::text AS began`)) as unknown as Array<{ began: string }>;
  const ok = <T,>(v: T | { error: string }, what: string): T => {
    if (v && typeof v === "object" && "error" in v) throw new Error(`seed, ads: ${what}: ${(v as { error: string }).error}`);
    return v as T;
  };
  const rows = async <T,>(q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];
  const DAY = 86_400_000;
  const at = (daysAgo: number, hhmm = "05:01") => {
    const d = new Date(now.getTime() - daysAgo * DAY);
    d.setUTCHours(Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)), 0, 0);
    return d;
  };

  // Through the practice sign-in, as a person connects them.
  const have = await db.select({ id: adAccounts.id, platform: adAccounts.platform }).from(adAccounts).where(sql`${adAccounts.state} <> 'removed'`);
  let accounts = have;
  if (!have.length) {
    const started = ok(await startConnect(db, tamsin, "practice", now), "starting the practice sign-in");
    const state = new URL(started.url).searchParams.get("state");
    const { grant } = ok(await finishConnect(db, tamsin, "practice", { state, code: PRACTICE_CODE, cookie: started.cookie }, now), "the practice sign-in");
    const offered = (await openGrant(db, grant, tamsin.id, now))!.accounts.filter((a) => a.platform !== "microsoft");
    ok(await connectChosenAccounts(db, tamsin, grant, offered.map((a) => a.remoteId), now), "connecting the practice accounts");
    accounts = await db.select({ id: adAccounts.id, platform: adAccounts.platform }).from(adAccounts).where(sql`${adAccounts.state} <> 'removed'`);
  }
  // The practice platform answers each account in the currency and zone its own record holds, so its
  // checks and its spend say so too.
  await db.execute(sql`UPDATE ad_accounts SET currency = 'USD', time_zone = ${ZONE}, config = config || ${JSON.stringify({ currency: "USD", timeZone: ZONE })}::jsonb
    WHERE currency IS DISTINCT FROM 'USD' OR time_zone IS DISTINCT FROM ${ZONE} OR config->>'currency' IS DISTINCT FROM 'USD'`);
  const accountOf = (p: string) => accounts.find((a) => a.platform === p)?.id;

  const [rsvp] = await db.select({ id: forms.id, asksAds: forms.asksAds }).from(forms).where(eq(forms.name, "Open day RSVP")).limit(1);
  if (rsvp && !rsvp.asksAds) ok(await updateForm(db, tamsin, rsvp.id, { asksAds: true }, { via: "screen" }), "asking about ads on the open day form");

  // Only when nobody has answered yet.
  const [answered] = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM ad_permissions`);
  if (!answered?.n) {
    // As a form draws them, kept with their version.
    const question = await drawnQuestion(db);
    const signups = rsvp
      ? await rows<{ id: string; contact_id: string; created_at: string }>(sql`SELECT s.id, s.contact_id, s.created_at FROM form_signups s JOIN contacts c ON c.id = s.contact_id WHERE s.form_id = ${rsvp.id} AND s.state = 'confirmed' AND c.archived_at IS NULL ORDER BY s.created_at, s.id LIMIT 41`)
      : [];
    const fromForm = new Set(signups.map((s) => s.contact_id));
    const trade = (await rows<{ id: string }>(sql`SELECT id FROM contacts WHERE archived_at IS NULL AND 'customer' = ANY(tags) AND attributes->>'plan' = 'Trade' ORDER BY md5(normalized_email)`)).map((r) => r.id).filter((id) => !fromForm.has(id));
    const others = (await rows<{ id: string }>(sql`SELECT c.id FROM contacts c WHERE c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = c.normalized_email AND s.removed_at IS NULL) ORDER BY c.created_at DESC, md5(c.normalized_email)`)).map((r) => r.id).filter((id) => !fromForm.has(id) && !trade.includes(id));
    // The agent's audience below is theirs, so it has people to send.
    const clickers = (
      await rows<{ id: string }>(sql`SELECT rr.contact_id AS id FROM campaign_recipients rr JOIN campaigns k ON k.id = rr.campaign_id JOIN contacts c ON c.id = rr.contact_id
        WHERE k.name = 'November newsletter' AND rr.clicks > 0 AND c.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM suppressions s WHERE s.normalized_email = c.normalized_email AND s.removed_at IS NULL) ORDER BY md5(c.normalized_email)`)
    )
      .map((r) => r.id)
      .filter((id) => !fromForm.has(id));
    // Sixty-one yeses in all.
    const fromPreferences = [...new Set([...clickers, ...trade, ...others])].slice(0, 61 - signups.length);
    const noes = others.filter((id) => !fromPreferences.includes(id)).slice(0, 9);
    const named = question.named;
    await db.transaction(async (tx) => {
      await recordAdsPermission(tx, [
        ...signups.map((s) => ({ contactId: s.contact_id, answer: "yes" as const, source: "form" as const, named, evidence: { form_id: rsvp!.id, signup_id: s.id, words: question.words, words_version: question.version }, at: new Date(new Date(s.created_at).getTime() + 1_000) })),
        ...fromPreferences.map((id, i) => ({ contactId: id, answer: "yes" as const, source: "preferences" as const, named, evidence: { page: "preferences", words: question.words, words_version: question.version }, at: at(32 + (i % 24), `${10 + (i % 7)}:${String((i * 7) % 60).padStart(2, "0")}`) })),
        ...noes.map((id, i) => ({ contactId: id, answer: "no" as const, source: "preferences" as const, evidence: { page: "preferences" }, at: at(33 + i * 2, "15:20") })),
      ]);
    });
    // The record is append-only for the app's own login: each answer is written once, with its own day, the
    // form's yeses a moment after their sign-ups and the preferences page's before "Trade customers" first
    // synced.
  }

  // As the page's form kept them: once.
  const [clicksKept] = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM ad_clicks`);
  if (rsvp && !clicksKept?.n) {
    const kinds = ["gclid", "fbc", "li_fat_id"] as const;
    const clicked = await rows<{ id: string; contact_id: string; created_at: string }>(sql`
      SELECT s.id, s.contact_id, s.created_at FROM form_signups s JOIN ad_permissions p ON p.contact_id = s.contact_id AND p.answer = 'yes'
      WHERE s.form_id = ${rsvp.id} AND s.state = 'confirmed' ORDER BY s.created_at, s.id LIMIT 12`);
    if (clicked.length) {
      await db.insert(adClicks).values(
        clicked.map((s, i) => {
          const kind = kinds[i % kinds.length]!;
          const seen = new Date(s.created_at);
          const id = `${String(i + 1).padStart(4, "0")}0123456789abcdef`;
          const value = kind === "fbc" ? `fb.1.${seen.getTime()}.IwAR${id}` : kind === "gclid" ? `Cj0KCQ${id}` : `li-${id}`;
          return { id: newId("acl"), contactId: s.contact_id, kind, value, seenAt: seen, source: "page" as const, sourceRef: s.id };
        }),
      );
    }
  }

  // Its first sync then, and one each morning after, run against the practice platform as they would have.
  const meta = accountOf("meta");
  const linkedin = accountOf("linkedin");
  const [tradeSegment] = await db.select({ id: segments.id }).from(segments).where(eq(segments.name, "Trade customers")).limit(1);
  const [haveTrade] = await db.select({ id: adAudiences.id }).from(adAudiences).where(eq(adAudiences.name, "Trade customers")).limit(1);
  if (!haveTrade && tradeSegment && meta && linkedin) {
    const made = ok(await createAudience(db, tamsin, { name: "Trade customers", segmentId: tradeSegment.id, accountIds: [meta, linkedin] }), "Trade customers");
    ok(await startAudience(db, tamsin, made.id, { fingerprint: (await getAudience(db, made.id))!.fingerprint }, "screen"), "starting Trade customers");
    const released = at(30, "09:40");
    await db.execute(sql`UPDATE ad_audiences SET released_at = ${released.toISOString()}::timestamptz, created_at = ${at(31, "16:20").toISOString()}::timestamptz WHERE id = ${made.id}`);
    for (const acct of [meta, linkedin]) await syncDestination(db, made.id, acct, "release", new Date(released.getTime() + 60_000));
    // Picked by address among people no story names, never by a run's random ids.
    const story = await storyContacts(db);
    const inList = (await rows<{ contact_id: string }>(sql`SELECT p.contact_id FROM ad_audience_people p JOIN contacts c ON c.id = p.contact_id WHERE p.audience_id = ${made.id} GROUP BY p.contact_id, c.email ORDER BY md5(lower(c.email)) LIMIT 40`)).filter((r) => !story.has(r.contact_id)).slice(0, 2);
    const leaveOn = new Map([[19, inList[0]?.contact_id], [6, inList[1]?.contact_id]]);
    for (let day = 29; day >= 1; day--) {
      const leaver = leaveOn.get(day);
      if (leaver) {
        await db.transaction((tx) => recordAdsPermission(tx, [{ contactId: leaver, answer: "no", source: "preferences", evidence: { page: "preferences" }, at: at(day, "14:12") }]));
        for (const acct of [meta, linkedin]) await removePeople(db, made.id, acct, at(day, "14:14"));
      }
      for (const acct of [meta, linkedin]) await syncDestination(db, made.id, acct, "daily", at(day));
    }
    // What the seed queued as it went ran here already.
    await db.execute(sql`DELETE FROM job_outbox WHERE status = 'pending' AND kind IN ('paid.audience_sync', 'paid.audience_remove_people') AND payload->>'audienceId' = ${made.id}`);
  }

  // The revenue area's seed brings the won deals next: the worker's first tick sends the newest and holds
  // the quarter's earlier wins for Send past events.
  const google = accountOf("google");
  if (google && meta) {
    const { createConversion, getConversion, startConversion } = await import("@/lib/paid/conversions");
    const { collectConversions } = await import("@/lib/paid/collect");
    const { sendConversions } = await import("@/lib/paid/send");
    const { adConversions } = await import("@/lib/db/schema");
    const exists = async (name: string) => (await db.select({ id: adConversions.id }).from(adConversions).where(eq(adConversions.name, name)).limit(1)).length > 0;
    const to = [
      { accountId: google, targetId: "practice-action-signup", targetName: "Sign-up (import from clicks)" },
      { accountId: meta, targetId: "practice-pixel-web", targetName: "Website dataset", eventName: "CompleteRegistration" },
    ];
    const start = async (name: string, input: Record<string, unknown>, startedDaysAgo: number) => {
      const made = ok(await createConversion(db, tamsin, { name, ...input }, at(startedDaysAgo + 1, "11:00")), name);
      ok(await startConversion(db, tamsin, made.id, { fingerprint: (await getConversion(db, made.id))!.fingerprint }, "screen", at(startedDaysAgo, "09:30")), `starting ${name}`);
      return made.id;
    };
    if (!(await exists("Signed up"))) {
      await start("Signed up", { source: "signup", forms: rsvp ? [rsvp.id] : [], destinations: to }, 20);
      for (let day = 20; day >= 0; day--) {
        const evening = day ? at(day, "23:55") : now;
        await collectConversions(db, evening);
        for (const acct of [google, meta]) await sendConversions(db, acct, evening);
      }
    }
    if (!(await exists("Became a customer"))) {
      await start("Became a customer", { source: "deal_won", valueRule: "deal", destinations: [{ ...to[0]!, targetId: "practice-action-customer", targetName: "Customer (import from clicks)" }, { ...to[1]!, eventName: "Purchase" }] }, 3);
    }
    if (!(await exists("Booked a demo"))) {
      const draft = ok(await createConversion(db, agent, { name: "Booked a demo", source: "signup", destinations: to }), "the agent's conversion");
      ok(await startConversion(db, agent, draft.id, { note: "Open day bookings should tell Google which ads brought them." }, "tool"), "the agent's conversion ask");
    }
    await db.execute(sql`DELETE FROM job_outbox WHERE status = 'pending' AND kind IN ('paid.conversions_collect', 'paid.conversions_send')`);
  }

  // As the morning's read takes them.
  const [spent] = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM ad_spend_days`);
  if (!spent?.n) {
    const { readAccountSpend } = await import("@/lib/paid/spend");
    for (const a of accounts) ok(await readAccountSpend(db, a.id, now), "reading spend");
  }

  const CLICKED = "Clicked the November newsletter";
  const [newsletter] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, "November newsletter")).limit(1);
  let [clickedSegment] = await db.select({ id: segments.id }).from(segments).where(eq(segments.name, CLICKED)).limit(1);
  if (!clickedSegment && newsletter) {
    clickedSegment = ok(await createSegment(db, agent, { name: CLICKED, description: "Everyone who clicked a link in the November newsletter.", rules: { match: "all", rules: [{ field: "campaign", key: newsletter.id, op: "clicked" }] } }), "the agent's segment");
  }
  const [haveAsk] = await db.select({ id: adAudiences.id }).from(adAudiences).where(eq(adAudiences.name, CLICKED)).limit(1);
  if (!haveAsk && clickedSegment && meta && linkedin) {
    const made = ok(await createAudience(db, agent, { name: CLICKED, segmentId: clickedSegment.id, accountIds: [meta, linkedin] }), "the agent's audience");
    ok(await startAudience(db, agent, made.id, { note: "They clicked the racking checklist: worth a reminder before the open day." }, "tool"), "the agent's ask");
    const asked = new Date(now.getTime() - 2 * 3_600_000);
    await db.execute(sql`UPDATE ad_audiences SET created_at = ${new Date(asked.getTime() - 60_000).toISOString()}::timestamptz, asked_at = ${asked.toISOString()}::timestamptz WHERE id = ${made.id}`);
    await db.execute(sql`UPDATE segments SET created_at = ${new Date(asked.getTime() - 4 * 60_000).toISOString()}::timestamptz, updated_at = ${new Date(asked.getTime() - 4 * 60_000).toISOString()}::timestamptz WHERE id = ${clickedSegment.id}`);
  }

  // Through the screens' own functions against the practice platform; by name, once.
  const segmentId = async (name: string) => (await db.select({ id: segments.id }).from(segments).where(eq(segments.name, name)).limit(1))[0]?.id ?? null;
  const audienceNamed = async (name: string) => (await db.select({ id: adAudiences.id }).from(adAudiences).where(eq(adAudiences.name, name)).limit(1)).length > 0;
  const live = async (name: string, segment: string, kind: "people" | "companies", accountIds: string[], days: number) => {
    const made = ok(await createAudience(db, tamsin, { name, segmentId: segment, kind, accountIds }), name);
    ok(await startAudience(db, tamsin, made.id, { fingerprint: (await getAudience(db, made.id))!.fingerprint }, "screen", at(days, "10:15")), `starting ${name}`);
    await db.execute(sql`UPDATE ad_audiences SET created_at = ${at(days + 1, "15:00").toISOString()}::timestamptz, released_at = ${at(days, "10:15").toISOString()}::timestamptz WHERE id = ${made.id}`);
    for (const acct of accountIds) await syncDestination(db, made.id, acct, "release", at(days, "10:16"));
    for (let d = days - 1; d >= 1; d -= 7) for (const acct of accountIds) await syncDestination(db, made.id, acct, "daily", at(d));
    return made.id;
  };
  const trade = await segmentId("Trade customers");
  const warehousing = await segmentId("Warehousing and logistics");
  const recent = await segmentId("Joined in the last 90 days");
  const midwest = await segmentId("Midwest newsletter readers");
  if (trade && linkedin && !(await audienceNamed("Target accounts"))) await live("Target accounts", trade, "companies", [linkedin], 21);
  if (warehousing && meta && !(await audienceNamed("Warehouse leads, lookalike seed"))) ok(await createAudience(db, tamsin, { name: "Warehouse leads, lookalike seed", segmentId: warehousing, accountIds: [meta] }), "a draft audience");
  if (recent && meta && !(await audienceNamed("Spring open day retargeting"))) {
    const id = await live("Spring open day retargeting", recent, "people", [meta], 24);
    ok(await pauseAudience(db, tamsin, id, at(5, "17:30")), "pausing the open day audience");
  }
  // Under the preset's rule only a yes is sent, and the Midwest readers may hold none.
  const showSegment = recent ?? midwest;
  if (showSegment && linkedin && !(await audienceNamed("Autumn trade show visitors"))) {
    const id = await live("Autumn trade show visitors", showSegment, "people", [linkedin], 50);
    const removing = ok(await removeAudience(db, tamsin, id, null, at(30, "12:00")), "taking the trade show audience off LinkedIn");
    // The removal job, as the worker runs it a minute later.
    for (const acct of removing.removing) await removeDestination(db, id, acct, at(30, "12:01"));
  }
  // The one audience that changed since its release: names are no longer sent, and the new rules wait for
  // their release. Once: an audience that sends no names is left as it is.
  const [tradeAudience] = await db.select({ id: adAudiences.id, state: adAudiences.state, sendNames: adAudiences.sendNames }).from(adAudiences).where(eq(adAudiences.name, "Trade customers")).limit(1);
  if (tradeAudience?.state === "live" && tradeAudience.sendNames) ok(await updateAudience(db, tamsin, tradeAudience.id, { sendNames: false }), "no names with Trade customers");
  await db.execute(sql`DELETE FROM job_outbox WHERE status = 'pending' AND kind IN ('paid.audience_sync', 'paid.audience_remove_people', 'paid.audience_remove') AND created_at >= ${began}::timestamptz`);
  if (google) {
    const { createConversion, getConversion, startConversion, pauseConversion } = await import("@/lib/paid/conversions");
    const { adConversions } = await import("@/lib/db/schema");
    const named = async (name: string) => (await db.select({ id: adConversions.id }).from(adConversions).where(eq(adConversions.name, name)).limit(1)).length > 0;
    // A lead in Fennec is not a choice yet, so the valued one counts any form's sign-up.
    const quotes = { accountId: google, targetId: "practice-action-quote", targetName: "Any sign-up, valued (import from clicks)" };
    if (!(await named("Any sign-up, valued"))) {
      const made = ok(await createConversion(db, tamsin, { name: "Any sign-up, valued", source: "signup", valueRule: "fixed", fixedValue: "25.00", currency: "USD", destinations: [quotes] }, at(16, "10:00")), "Any sign-up, valued");
      ok(await startConversion(db, tamsin, made.id, { fingerprint: (await getConversion(db, made.id))!.fingerprint }, "screen", at(15, "09:00")), "starting Any sign-up, valued");
      ok(await pauseConversion(db, tamsin, made.id, at(4, "16:40")), "pausing Any sign-up, valued");
    }
    if (!(await named("Newsletter sign-up"))) ok(await createConversion(db, tamsin, { name: "Newsletter sign-up", source: "signup", destinations: [{ ...quotes, targetId: "practice-action-newsletter", targetName: "Newsletter sign-up (import from clicks)" }] }, at(1, "15:20")), "a draft conversion");
    await db.execute(sql`DELETE FROM job_outbox WHERE status = 'pending' AND kind IN ('paid.conversions_collect', 'paid.conversions_send')`);
  }
}
