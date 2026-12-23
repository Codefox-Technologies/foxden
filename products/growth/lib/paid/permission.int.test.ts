import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, { CODEFOX_AUTH_ISSUER: "https://admin.growth.test", EMAIL_BACKEND: "none" });
});
vi.mock("next/headers", async () => (await import("@/lib/test/next")).nextHeaders);
vi.mock("next/navigation", async () => (await import("@/lib/test/next")).nextNavigation);
vi.mock("next/cache", async () => (await import("@/lib/test/next")).nextCache);

const { eq, sql } = await import("drizzle-orm");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { adPermissionEvents, adPermissions, adSettings, auditEvents, topics } = await import("@/lib/db/schema");
const { POST } = await import("@/app/api/suite/tools/route");
const { gatewayFor, stubJwks } = await import("@/lib/journeys/testkit");
const { eraseContact, archiveContacts, filterFromParams, listContacts } = await import("@/lib/audience/contacts");
const { addSuppression } = await import("@/lib/audience/suppressions");
const { preferencesToken } = await import("@/lib/campaigns/tokens");
const preferencesRoute = await import("@/app/api/public/preferences/[token]/route");
const { adsAllowed, recordAdsNo, recordAdsPermission, recordAdsYes, updateAdsSettings, getAdsSettings } = await import("./permission");
const { currentQuestion, questionOfVersion } = await import("./question");
const { cid, mail, sayNo, sayYes, seedContacts, seedPeople, setAds } = await import("./testkit");
const { adsPreferenceOf } = await import("./preferences");
const { setAgentHold } = await import("@/lib/outward/hold");
const { createSession } = await import("@/lib/auth/session");
const { SESSION_COOKIE } = await import("@/lib/auth/cookies");
const { jar } = await import("@/lib/test/next");
const { adAccounts, adConnections } = await import("@/lib/db/schema");

const { gateway, call } = await gatewayFor(POST);
vi.stubGlobal("fetch", stubJwks(gateway));

let people: Awaited<ReturnType<typeof seedPeople>>;

beforeEach(async () => {
  await resetDb();
  people = await seedPeople();
  await seedContacts(1, 12);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await closeOwner();
  await closeDb();
});

const violated = async (write: Promise<unknown>): Promise<string | null> => {
  try {
    await write;
    return null;
  } catch (err) {
    const e = err as { constraint_name?: string; cause?: { constraint_name?: string } };
    return e.cause?.constraint_name ?? e.constraint_name ?? String(err);
  }
};
const byId = (m: Map<string, unknown>) => Object.fromEntries([...m].map(([id, a]) => [id, a]));

const answerOf = async (id: string) => (await getDb().select().from(adPermissions).where(eq(adPermissions.contactId, id)))[0] ?? null;
const eventsOf = async (id: string) => getDb().select().from(adPermissionEvents).where(eq(adPermissionEvents.contactId, id)).orderBy(adPermissionEvents.seq);

describe("recording a yes or a no", () => {
  it("appends the event and moves the answer in one transaction, and the same answer again records nothing", async () => {
    await sayYes([cid(1)], ["google_ads", "linkedin_ads"]);
    const [event] = await eventsOf(cid(1));
    const now = await answerOf(cid(1));
    expect(now).toMatchObject({ answer: "yes", named: ["google_ads", "linkedin_ads"], eventId: event!.id });
    expect(now!.since.getTime()).toBe(event!.at.getTime());
    expect(event).toMatchObject({ source: "form", byTool: false, answer: "yes" });

    // A rollback after the write leaves neither the event nor the answer.
    await expect(
      getDb().transaction(async (tx) => {
        await recordAdsPermission(tx, [{ contactId: cid(2), answer: "yes", source: "form", named: ["google_ads"] }]);
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await answerOf(cid(2))).toBeNull();
    expect(await eventsOf(cid(2))).toEqual([]);

    await sayYes([cid(1)], ["google_ads", "linkedin_ads"]);
    expect(await eventsOf(cid(1))).toHaveLength(1);
    // A yes naming another platform is a new event: the person agreed to other words.
    await sayYes([cid(1)], ["google_ads", "linkedin_ads", "meta_ads"]);
    expect(await eventsOf(cid(1))).toHaveLength(2);
    expect(await getDb().select({ action: auditEvents.action, meta: auditEvents.meta }).from(auditEvents).where(eq(auditEvents.targetId, cid(1)))).toEqual([
      { action: "paid.permission_recorded", meta: { answer: "yes", source: "form" } },
      { action: "paid.permission_recorded", meta: { answer: "yes", source: "form" } },
    ]);
  });

  it("lets the runtime login append to the record but never rewrite or delete it", async () => {
    const asApp = /growth_app/.test(process.env.DATABASE_URL ?? "");
    await sayYes([cid(1)]);
    const update = getDb().execute(sql`UPDATE ad_permission_events SET answer = 'no'`);
    const remove = getDb().execute(sql`DELETE FROM ad_permission_events`);
    if (asApp) {
      await expect(update).rejects.toMatchObject({ cause: expect.objectContaining({ code: "42501" }) });
      await expect(remove).rejects.toMatchObject({ cause: expect.objectContaining({ code: "42501" }) });
    } else {
      await update.catch(() => {});
      await remove.catch(() => {});
    }
  });

  it("refuses a tool's yes in the code and in the table", async () => {
    await expect(getDb().transaction((tx) => recordAdsPermission(tx, [{ contactId: cid(1), answer: "yes", source: "tool" }]))).rejects.toThrow("A tool cannot agree for anyone");
    expect(await recordAdsYes(getDb(), people.manager, { contactId: cid(1), note: "Told us on a call" }, "tool")).toEqual({ error: expect.stringContaining("A tool cannot agree for anyone") });
    expect(await recordAdsYes(getDb(), people.agent, { contactId: cid(1), note: "Told us on a call" }, "screen")).toEqual({ error: expect.stringContaining("A tool cannot agree for anyone") });
    expect(await violated(getDb().execute(sql`INSERT INTO ad_permission_events (id, contact_id, answer, source, by_tool) VALUES ('ape_x1', ${cid(1)}, 'yes', 'tool', true)`))).toBe("ad_permission_events_tool_no");
    // Nor can a tool's answer pass as a person's.
    expect(await violated(getDb().execute(sql`INSERT INTO ad_permission_events (id, contact_id, answer, source, by_tool) VALUES ('ape_x2', ${cid(1)}, 'no', 'member', true)`))).toBe("ad_permission_events_tool_source");
    expect(await violated(getDb().execute(sql`INSERT INTO ad_permission_events (id, contact_id, answer, source) VALUES ('ape_x3', ${cid(1)}, 'yes', 'gpc')`))).toBe("ad_permission_events_gpc_no");
    expect(await answerOf(cid(1))).toBeNull();
  });

  it("refuses a member's yes without how they agreed, in the code and in the table, and keeps the words with one that says", async () => {
    expect(await recordAdsYes(getDb(), people.member, { contactId: cid(1), note: "  " }, "screen")).toEqual({ error: expect.stringContaining("Say how they agreed") });
    await expect(getDb().transaction((tx) => recordAdsPermission(tx, [{ contactId: cid(1), answer: "yes", source: "member", evidence: {} }]))).rejects.toThrow("Say how they agreed");
    expect(await violated(getDb().execute(sql`INSERT INTO ad_permission_events (id, contact_id, answer, source, evidence) VALUES ('ape_x4', ${cid(1)}, 'yes', 'member', '{"note":" "}')`))).toBe("ad_permission_events_member_note");

    expect(await recordAdsYes(getDb(), people.member, { contactId: cid(1), note: "Told us on a call on 3 December" }, "screen")).toEqual({ recorded: true });
    const q = await currentQuestion(getDb());
    const [event] = await eventsOf(cid(1));
    expect(event).toMatchObject({ source: "member", actorId: "usr_member", evidence: { note: "Told us on a call on 3 December", words: q.words, words_version: q.version }, named: ["google_ads", "meta_ads", "linkedin_ads", "microsoft_ads"].sort() });
    expect(await questionOfVersion(getDb(), q.version)).toEqual({ words: q.words, named: q.named });
  });

  it("lets a no from any source win over an earlier yes", async () => {
    const no = async (n: number, how: () => Promise<unknown>) => {
      await sayYes([cid(n)]);
      await how();
      expect((await answerOf(cid(n)))?.answer).toBe("no");
    };
    await no(1, () => recordAdsNo(getDb(), people.agent, { contactId: cid(1) }, "tool"));
    await no(2, () => recordAdsNo(getDb(), people.manager, { contactId: cid(2), note: "On the phone" }, "tool"));
    await no(3, () => recordAdsNo(getDb(), people.member, { contactId: cid(3) }, "screen"));
    await no(4, () => sayNo([cid(4)]));
    expect((await eventsOf(cid(1))).at(-1)).toMatchObject({ source: "tool", byTool: true, actorId: "usr_agent" });
    expect((await eventsOf(cid(2))).at(-1)).toMatchObject({ source: "tool", byTool: true, evidence: { note: "On the phone" } });
    expect((await eventsOf(cid(3))).at(-1)).toMatchObject({ source: "member", byTool: false });
    expect([...(await adsAllowed(getDb(), [1, 2, 3, 4].map(cid), "audiences")).values()]).toEqual(Array(4).fill({ allowed: false, why: "said_no" }));
    // A privacy signal is the one exception: it never replaces a yes; below.
  });

  it("lets a privacy signal posted for a typed address only tighten: no over a yes, and no click id taken (seams-2's re-read, R-L2)", async () => {
    const { adClicks } = await import("@/lib/db/schema");
    const seen = new Date();
    const gpc = (n: number) => getDb().transaction((tx) => recordAdsPermission(tx, [{ contactId: cid(n), answer: "no", source: "gpc" }]));
    const clicksOf = async (n: number) => (await getDb().select({ id: adClicks.id }).from(adClicks).where(eq(adClicks.contactId, cid(n)))).length;
    await getDb().insert(adClicks).values([
      { id: "acl_cust00000001", contactId: cid(6), kind: "gclid", value: "Cj0cust", seenAt: seen, source: "page" },
      { id: "acl_new000000001", contactId: cid(7), kind: "gclid", value: "Cj0new", seenAt: seen, source: "page" },
    ]);
    // A customer who said yes: someone posts a guide request with GPC on and the customer's address. Her yes stays.
    await sayYes([cid(6)]);
    await gpc(6);
    expect((await answerOf(cid(6)))?.answer).toBe("yes");
    expect(await clicksOf(6)).toBe(1);
    await gpc(7);
    expect((await answerOf(cid(7)))?.answer).toBe("no");
    expect(await clicksOf(7)).toBe(1);
    await sayNo([cid(7)]);
    expect([(await answerOf(cid(7)))?.answer, await clicksOf(7)]).toEqual(["no", 0]);
    await getDb().transaction((tx) => recordAdsPermission(tx, [{ contactId: cid(6), answer: "no", source: "preferences" }]));
    expect([(await answerOf(cid(6)))?.answer, await clicksOf(6)]).toEqual(["no", 0]);
  });

  it("takes the person's kept click ids away with their no, and keeps everyone else's (the lead's ruling on seams-2's M2)", async () => {
    const { adClicks } = await import("@/lib/db/schema");
    const seen = new Date();
    await getDb().insert(adClicks).values([
      { id: "acl_jo0000000001", contactId: cid(6), kind: "gclid", value: "Cj0jo", seenAt: seen, source: "page" },
      { id: "acl_jo0000000002", contactId: cid(6), kind: "fbc", value: "fb.1.jo", seenAt: seen, source: "hosted" },
      { id: "acl_pat000000001", contactId: cid(7), kind: "gclid", value: "Cj0pat", seenAt: seen, source: "page" },
    ]);
    await sayNo([cid(6)]);
    const left = await getDb().select({ contactId: adClicks.contactId }).from(adClicks);
    expect(left).toEqual([{ contactId: cid(7) }]);
  });
});

describe("who may be sent", () => {
  it("passes everyone who has not said no by default (P1), a live yes only with that rule, and names why each other person is left out", async () => {
    await sayYes([1, 2, 3, 4, 5, 6, 7, 8].map(cid));
    await getDb().execute(sql`INSERT INTO suppressions (normalized_email, reason, source) VALUES
      (${mail(2)}, 'unsubscribed', 'contact'), (${mail(3)}, 'bounced', 'provider'), (${mail(4)}, 'complained', 'provider'), (${mail(5)}, 'fennec', 'fennec')`);
    expect(await addSuppression(getDb(), people.manager, { email: mail(6) })).not.toHaveProperty("error");
    expect(await archiveContacts(getDb(), people.manager, [cid(7)], { via: "screen" })).not.toHaveProperty("error");
    await getDb().execute(sql`UPDATE contacts SET email = '' WHERE id = ${cid(8)}`);
    await sayNo([cid(9)]);
    // A lifted entry no longer counts.
    await getDb().execute(sql`INSERT INTO suppressions (normalized_email, reason, source, removed_at) VALUES (${mail(1)}, 'manual', 'member', now())`);
    const allowed = await adsAllowed(getDb(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 99].map(cid), "audiences");
    expect(Object.fromEntries([...allowed].map(([id, a]) => [id.slice(-2), a.allowed ? "yes" : a.why]))).toEqual({
      "01": "yes",
      "02": "do_not_mail",
      "03": "do_not_mail",
      "04": "do_not_mail",
      "05": "do_not_mail",
      "06": "do_not_mail",
      "07": "archived",
      "08": "no_address",
      "09": "said_no",
      "10": "yes",
    });
    // An erased contact is not in the answer at all.
    expect(allowed.has(cid(99))).toBe(false);
    await setAds({ audienceRule: "said_yes" });
    expect((await adsAllowed(getDb(), [cid(10)], "audiences")).get(cid(10))).toEqual({ allowed: false, why: "not_asked" });
  });

  it("sends a yes to every platform by default, and only to the platforms its words named with the setting on (P5)", async () => {
    await sayYes([cid(1)], ["google_ads"]);
    expect((await adsAllowed(getDb(), [cid(1)], "audiences", { platform: "linkedin" })).get(cid(1))).toEqual({ allowed: true });
    await setAds({ yesNamesOnly: true });
    expect((await adsAllowed(getDb(), [cid(1)], "audiences", { platform: "google" })).get(cid(1))).toEqual({ allowed: true });
    expect((await adsAllowed(getDb(), [cid(1)], "audiences", { platform: "linkedin" })).get(cid(1))).toEqual({ allowed: false, why: "not_named" });
  });

  it("keeps the wider rules away from Microsoft, and from the EEA, the UK and Switzerland with the setting on (P2)", async () => {
    await getDb().execute(sql`UPDATE contacts SET attributes = jsonb_build_object('country', 'Germany') WHERE id = ${cid(2)}`);
    await getDb().execute(sql`UPDATE contacts SET attributes = jsonb_build_object('country', 'GB') WHERE id = ${cid(3)}`);
    await getDb().execute(sql`UPDATE contacts SET attributes = jsonb_build_object('country', 'South Africa') WHERE id IN (${cid(1)}, ${cid(4)})`);
    await sayNo([cid(4)]);
    await setAds({ audienceRule: "unless_no" });
    expect(byId(await adsAllowed(getDb(), [1, 2, 3, 4].map(cid), "audiences"))).toEqual({
      [cid(1)]: { allowed: true },
      [cid(2)]: { allowed: true },
      [cid(3)]: { allowed: true },
      [cid(4)]: { allowed: false, why: "said_no" },
    });
    await setAds({ leaveOutEea: true });
    expect(byId(await adsAllowed(getDb(), [1, 2, 3, 4].map(cid), "audiences"))).toEqual({
      [cid(1)]: { allowed: true },
      [cid(2)]: { allowed: false, why: "region" },
      [cid(3)]: { allowed: false, why: "region" },
      [cid(4)]: { allowed: false, why: "said_no" },
    });
    expect((await adsAllowed(getDb(), [cid(1)], "audiences", { platform: "microsoft" })).get(cid(1))).toEqual({ allowed: false, why: "not_asked" });
    await getDb().update(adSettings).set({ audienceRule: "customers_unless_no" });
    await getDb().insert(topics).values({ id: "top_customers", name: "Customer news" });
    await getDb().execute(sql`INSERT INTO subscriptions (contact_id, topic_id, state, basis, event_id, since) VALUES (${cid(5)}, 'top_customers', 'subscribed', 'customer', 'cev_c5', now())`);
    expect(byId(await adsAllowed(getDb(), [cid(5), cid(6)], "audiences"))).toEqual({ [cid(5)]: { allowed: true }, [cid(6)]: { allowed: false, why: "not_asked" } });
  });
});

describe("the preferences page's Ads section", () => {
  const post = async (token: string, body: Record<string, string>) => {
    const form = new URLSearchParams(body);
    return preferencesRoute.POST(new Request(`https://growth.test/api/public/preferences/${token}`, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } }), { params: Promise.resolve({ token }) });
  };

  it("saves a yes and a no with the page as the evidence, and the words shown", async () => {
    const token = preferencesToken({ contactId: cid(1), campaignId: "cmp_000000000001" });
    const q = await adsPreferenceOf(getDb(), cid(1));
    expect((await post(token, { ads: "yes", ads_version: String(q.version) })).status).toBe(303);
    expect((await eventsOf(cid(1))).at(-1)).toMatchObject({ answer: "yes", source: "preferences", evidence: { via: "preferences", campaign_id: "cmp_000000000001", words: q.words, words_version: q.version } });
    expect((await post(token, { ads: "no", ads_version: String(q.version) })).status).toBe(303);
    expect(await answerOf(cid(1))).toMatchObject({ answer: "no", named: [] });
    expect((await eventsOf(cid(1))).at(-1)).toMatchObject({ answer: "no", source: "preferences", evidence: { via: "preferences", campaign_id: "cmp_000000000001" } });
    // Nothing chosen changes nothing.
    expect((await post(token, { ads_version: String(q.version) })).status).toBe(303);
    expect(await eventsOf(cid(1))).toHaveLength(2);
  });

  it("changes nothing for a link that does not verify", async () => {
    const token = preferencesToken({ contactId: cid(1), campaignId: "cmp_000000000001" });
    const broken = `${token.slice(0, -2)}${token.endsWith("aa") ? "bb" : "aa"}`;
    const res = await post(broken, { ads: "yes", ads_version: "1" });
    expect(res.status).not.toBe(303);
    expect(await answerOf(cid(1))).toBeNull();
  });
});

describe("Settings, Privacy", () => {
  it("takes a stricter rule through a tool and refuses widening there; on the screen a person widens, a note optional (P1)", async () => {
    expect(await getAdsSettings(getDb())).toMatchObject({ audienceRule: "unless_no", conversionRule: "unless_no", ruleReason: null });
    expect((await call("usr_manager", "get_ads_settings", {})).data.rules_offered).toEqual(["said_yes", "customers_unless_no", "unless_no"]);
    await setAds({ audienceRule: "unless_no", conversionRule: "unless_no", ruleReason: "An earlier note" });
    const stricter = await call("usr_manager", "update_ads_settings", { audience_rule: "said_yes" });
    expect(stricter.error).toBe(false);
    expect(stricter.data.settings.audience_rule).toBe("said_yes");
    const wider = await call("usr_manager", "update_ads_settings", { audience_rule: "unless_no" });
    expect([wider.error, wider.text]).toEqual([true, "Who may be sent is widened by a person, on Settings, Privacy."]);
    expect((await call("usr_member", "update_ads_settings", { sync_at: "06:00" })).error).toBe(true);
    expect((await call("usr_agent", "update_ads_settings", { sync_at: "06:00" })).error).toBe(true);

    // On the screen a person widens without a word; a note, when given, is kept with the change, and a change
    // without one leaves no earlier note beside it.
    expect(await updateAdsSettings(getDb(), people.manager, { audienceRule: "customers_unless_no" }, "screen")).toEqual({ changed: ["audiences_rule"] });
    expect(await getAdsSettings(getDb())).toMatchObject({ audienceRule: "customers_unless_no", ruleReason: null, ruleSetBy: "Tamsin Reed" });
    expect(await updateAdsSettings(getDb(), people.manager, { audienceRule: "unless_no", reason: "We run our ads to our own customers and sign-ups" }, "screen")).toEqual({ changed: ["audiences_rule"] });
    expect(await getAdsSettings(getDb())).toMatchObject({ audienceRule: "unless_no", ruleReason: "We run our ads to our own customers and sign-ups" });
    expect(await updateAdsSettings(getDb(), people.manager, { audienceRule: "said_yes", reason: "x".repeat(1001) }, "screen")).toEqual({ error: "Keep the note under 1,000 characters." });
    const lines = await getDb().select({ action: auditEvents.action, meta: auditEvents.meta }).from(auditEvents).where(eq(auditEvents.action, "paid.rules_changed"));
    expect(lines.map((l) => l.meta)).toEqual([
      { purpose: "audiences", from: "unless_no", to: "said_yes" },
      { purpose: "audiences", from: "said_yes", to: "customers_unless_no" },
      { purpose: "audiences", from: "customers_unless_no", to: "unless_no" },
    ]);
  });

  it("versions the question, keeps each version's words, and puts the default back when blank", async () => {
    const before = await currentQuestion(getDb());
    expect(before).toMatchObject({ version: 1, isDefault: true });
    expect(await updateAdsSettings(getDb(), people.manager, { question: "Larkmoor may use my email address for ads on Google and LinkedIn." }, "screen")).toEqual({ changed: ["question"] });
    expect(await currentQuestion(getDb())).toEqual({ version: 2, words: "Larkmoor may use my email address for ads on Google and LinkedIn.", named: ["google_ads", "linkedin_ads"], isDefault: false });
    expect(await questionOfVersion(getDb(), 2)).toEqual({ words: "Larkmoor may use my email address for ads on Google and LinkedIn.", named: ["google_ads", "linkedin_ads"] });
    expect(await updateAdsSettings(getDb(), people.manager, { question: "We may show you our ads." }, "tool")).toEqual({ error: expect.stringContaining("names no ad platform") });
    // On the screen; through a tool, with the hold on, new words wait for a person.
    expect(await updateAdsSettings(getDb(), people.manager, { question: "" }, "screen")).toEqual({ changed: ["question"] });
    expect(await currentQuestion(getDb())).toMatchObject({ version: 3, isDefault: true });
    // Saving the default words as they read is no change: they stay the default, so a rename still reaches them.
    expect(await updateAdsSettings(getDb(), people.manager, { question: (await currentQuestion(getDb())).words }, "screen")).toEqual({ changed: [] });
    expect(await updateAdsSettings(getDb(), people.manager, { syncAt: "25:00" }, "screen")).toEqual({ error: expect.stringContaining("HH:MM") });
    expect(await updateAdsSettings(getDb(), people.manager, { syncAt: "06:30", syncZone: "Mars/Olympus" }, "screen")).toEqual({ error: expect.stringContaining("time zone") });
    expect(await updateAdsSettings(getDb(), people.manager, { syncAt: "06:30", syncZone: "Africa/Johannesburg" }, "screen")).toEqual({ changed: ["sync"] });
  });
});

describe("the tools and the list", () => {
  it("records a no through a tool, reads the answer back, and never records a yes", async () => {
    await sayYes([cid(1)]);
    const got = await call("usr_member", "get_ads_permission", { contact_id: cid(1) });
    expect(got.data).toMatchObject({ contact_id: cid(1), answer: "yes", source: "form" });
    const no = await call("usr_agent", "record_ads_no", { contact_id: cid(1), note: "Said so in a reply" });
    expect(no.data).toEqual({ contact_id: cid(1), answer: "no", recorded: true });
    expect((await call("usr_member", "get_ads_permission", { contact_id: cid(1) })).data).toMatchObject({ answer: "no", source: "tool" });
    expect((await call("usr_member", "get_ads_permission", { contact_id: "con_nobody000000" })).error).toBe(true);
    expect((await call("usr_member", "get_ads_settings")).data).toMatchObject({ audience_rule: "unless_no", rules_offered: ["said_yes", "customers_unless_no", "unless_no"], question_version: 1 });
  });

  it("filters the contacts list by the answer", async () => {
    await sayYes([cid(1), cid(2)]);
    await sayNo([cid(3)]);
    const listed = async (ads: string) => {
      const page = await listContacts(getDb(), { filter: filterFromParams({ ads }).filter, sort: "email" });
      if ("error" in page) throw new Error(page.error);
      return page.rows.map((r) => r.id).sort();
    };
    expect(await listed("yes")).toEqual([cid(1), cid(2)]);
    expect(await listed("no")).toEqual([cid(3)]);
    expect(await listed("not_asked")).toHaveLength(9);
    expect((await call("usr_member", "list_contacts", { ads: "no" })).data.contacts.map((c: { contact_id: string }) => c.contact_id)).toEqual([cid(3)]);
  });
});

describe("erasing a contact", () => {
  it("leaves nothing of the area holding its id or its address", async () => {
    await sayYes([cid(1)]);
    await sayNo([cid(1)]);
    expect(await eraseContact(getDb(), people.manager, cid(1))).toMatchObject({ erased: true });
    expect(await getDb().select().from(adPermissionEvents).where(eq(adPermissionEvents.contactId, cid(1)))).toEqual([]);
    expect(await answerOf(cid(1))).toBeNull();
    // Nothing of the area's tables carries the id or the address anywhere.
    const tables = (await getDb().execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'ad\\_%'`)) as unknown as Array<{ tablename: string }>;
    expect(tables.length).toBeGreaterThanOrEqual(4);
    for (const { tablename } of tables) {
      const [hit] = (await getDb().execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(tablename)} t WHERE t::text LIKE ${`%${cid(1)}%`} OR t::text LIKE ${`%${mail(1)}%`}`)) as unknown as Array<{ n: number }>;
      expect([tablename, hit!.n]).toEqual([tablename, 0]);
    }
  });
});

const prefsPost = async (token: string, body: Record<string, string>) => {
  const form = new URLSearchParams(body);
  return preferencesRoute.POST(new Request(`https://growth.test/api/public/preferences/${token}`, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } }), { params: Promise.resolve({ token }) });
};
const ALL_FOUR = "Larkmoor may use my email address to show me ads on Google, Facebook, LinkedIn and Bing.";

describe("review 1, M3: the preferences page", () => {
  it("M3: records the answer only when the person changed it, and offers no yes beside words it was not given to", async () => {
    await sayYes([cid(1)], ["google_ads"]);
    const ok1 = await updateAdsSettings(getDb(), people.manager, { question: ALL_FOUR }, "screen");
    expect(ok1).not.toHaveProperty("error");
    const token = preferencesToken({ contactId: cid(1), campaignId: "cmp_000000000001" });
    const shown = await adsPreferenceOf(getDb(), cid(1));
    expect(shown.answer).toBeNull();
    // A person who only changed a topic posts what the page showed; an older page's chosen yes, posted back unchanged.
    await prefsPost(token, { ads_shown: "", ads_version: String(shown.version) });
    await prefsPost(token, { ads: "yes", ads_shown: "yes", ads_version: String(shown.version) });
    expect((await answerOf(cid(1)))!.named).toEqual(["google_ads"]);
    expect(await eventsOf(cid(1))).toHaveLength(1);
    // Their own yes to the new words is recorded.
    await prefsPost(token, { ads: "yes", ads_shown: "", ads_version: String(shown.version) });
    expect([...(await answerOf(cid(1)))!.named].sort()).toEqual(["google_ads", "linkedin_ads", "meta_ads", "microsoft_ads"]);
  });
});

describe("review 1, M6: the question's words from a tool", () => {
  it("M6: a tool's new words for the question wait for a manager's release; a manager on the screen applies them at once", async () => {
    await setAgentHold(getDb(), people.manager, true, "screen");
    const before = await currentQuestion(getDb());
    const asked = await call("usr_manager", "update_ads_settings", { question: ALL_FOUR });
    expect(asked.error).toBe(false);
    expect(asked.data).toMatchObject({ changed: [], waiting: ["question"] });
    expect((await currentQuestion(getDb())).words).toBe(before.words);
    const { releaseAdsQuestion } = await import("./permission");
    const fingerprint = (await getAdsSettings(getDb())).questionAsked!.fingerprint;
    expect(await releaseAdsQuestion(getDb(), people.member, fingerprint)).toHaveProperty("error");
    expect(await releaseAdsQuestion(getDb(), people.manager, fingerprint)).not.toHaveProperty("error");
    expect((await currentQuestion(getDb())).words).toBe(ALL_FOUR);
    expect(await updateAdsSettings(getDb(), people.manager, { question: "" }, "screen")).toEqual({ changed: ["question"] });
  });
});

describe("review 1, L3: the words stay true", () => {
  it("L3: Settings, Privacy names the connected platforms, and says which the words do not name, offering the default", async () => {
    await getDb().insert(adConnections).values({ id: "acn_practice000001", platform: "practice", kind: "sign_in", label: "Practice", credentialBox: "x" });
    await getDb().insert(adAccounts).values({ id: "aac_meta000000000", connectionId: "acn_practice000001", platform: "meta", remoteId: "practice-meta", name: "Larkmoor (Meta)" });
    // The warning matters only while a yes covers just the platforms it named (a setting, off by default).
    await setAds({ yesNamesOnly: true });
    expect(await updateAdsSettings(getDb(), people.manager, { question: "Larkmoor may use my email address to show me ads on Google." }, "screen")).toEqual({ changed: ["question"] });
    const { token } = await createSession(getDb(), people.manager.id, {});
    jar.clear();
    jar.cookies.set(SESSION_COOKIE, token);
    const { AdsConsent } = await import("@/app/(app)/settings/privacy/AdsConsent");
    // The page's tree as data (its frame loads the menu as it renders): every word it draws is in it.
    const seen = new WeakSet<object>();
    const html = JSON.stringify(await AdsConsent({ user: people.manager }), (key, value) => {
      if (key.startsWith("_") || typeof value === "function") return undefined;
      if (value && typeof value === "object") {
        if (seen.has(value)) return undefined;
        seen.add(value);
      }
      return value;
    });
    expect(html).toContain("Connected: Meta");
    expect(html).toMatch(/do not name Meta/);
    expect(html).toContain("Use the default words");
  });
});

describe("review 1, N5: the sync's zone", () => {
  it("N5: is unset until a person saves one, and runs on UTC meanwhile", async () => {
    await getDb().insert(adSettings).values({ id: "default" }).onConflictDoNothing();
    expect(await getAdsSettings(getDb())).toMatchObject({ syncZone: "UTC", syncZoneSet: false });
    expect(await updateAdsSettings(getDb(), people.manager, { syncAt: "06:00", syncZone: "Europe/London" }, "screen")).toEqual({ changed: ["sync"] });
    expect(await getAdsSettings(getDb())).toMatchObject({ syncAt: "06:00", syncZone: "Europe/London", syncZoneSet: true });
  });
});

describe("review 2, H1: the question's release is bound to the words looked at", () => {
  it("H1: a second ask withdraws the first and tells its asker; a release of the first look is refused", async () => {
    const { users } = await import("@/lib/db/schema");
    await getDb().insert(users).values({ id: "usr_manager2", email: "ola@growth.test", name: "Ola", role: "admin" });
    await setAgentHold(getDb(), people.manager, true, "screen");
    const before = await currentQuestion(getDb());
    const A = "Larkmoor may use my email address to show me ads on Google.";
    expect((await call("usr_manager2", "update_ads_settings", { question: A })).data).toMatchObject({ waiting: ["question"] });
    const seen = (await getAdsSettings(getDb())).questionAsked!;
    expect(seen.words).toBe(A);
    // The same tool, or another, asks again with other words while Tamsin reads the first.
    expect((await call("usr_manager", "update_ads_settings", { question: ALL_FOUR })).data).toMatchObject({ waiting: ["question"] });
    const titles = (await getDb().execute(sql`SELECT title FROM inbox_notices WHERE user_id = 'usr_manager2'`)) as unknown as Array<{ title: string }>;
    expect(titles.map((t) => t.title)).toContainEqual(expect.stringContaining("withdrawn"));
    const { releaseAdsQuestion } = await import("./permission");
    expect(await releaseAdsQuestion(getDb(), people.manager, seen.fingerprint)).toEqual({ error: expect.stringContaining("changed after you looked") });
    expect((await currentQuestion(getDb())).words).toBe(before.words);
    // She looks again: the words now asked for are what she releases.
    const now = (await getAdsSettings(getDb())).questionAsked!;
    expect(now.words).toBe(ALL_FOUR);
    expect(await releaseAdsQuestion(getDb(), people.manager, now.fingerprint)).not.toHaveProperty("error");
    expect((await currentQuestion(getDb())).words).toBe(ALL_FOUR);
  });
});

describe("review 2, N1: the default words after a rename", () => {
  it("N1: a version a rename makes is written in the activity log", async () => {
    const { drawnQuestion } = await import("./question");
    const first = await drawnQuestion(getDb());
    await getDb().execute(sql`INSERT INTO instance_settings (id, org_name) VALUES ('default', 'Larkmoor Supply Co.') ON CONFLICT (id) DO UPDATE SET org_name = EXCLUDED.org_name`);
    const second = await drawnQuestion(getDb());
    expect(second.version).toBe(first.version + 1);
    const entries = await getDb().select().from(auditEvents).where(eq(auditEvents.action, "paid.question_changed"));
    expect(entries.map((e) => [e.actorType, e.meta])).toEqual([["system", { version: second.version, because: "company_name" }]]);
  });
});

describe("review 2, N2: a manager's own words replace a waiting ask", () => {
  it("N2: the asker is told their words were replaced", async () => {
    const { users } = await import("@/lib/db/schema");
    await getDb().insert(users).values({ id: "usr_manager2", email: "ola@growth.test", name: "Ola", role: "admin" });
    await setAgentHold(getDb(), people.manager, true, "screen");
    expect((await call("usr_manager2", "update_ads_settings", { question: ALL_FOUR })).data).toMatchObject({ waiting: ["question"] });
    expect(await updateAdsSettings(getDb(), people.manager, { question: "Larkmoor may use my email address to show me ads on Google." }, "screen")).toEqual({ changed: ["question"] });
    expect((await getAdsSettings(getDb())).questionAsked).toBeNull();
    const titles = (await getDb().execute(sql`SELECT title FROM inbox_notices WHERE user_id = 'usr_manager2'`)) as unknown as Array<{ title: string }>;
    expect(titles.map((t) => t.title)).toContainEqual(expect.stringContaining("replaced"));
  });
});

describe("defaults pass, P5: a yes covers every connected platform unless the setting says otherwise", () => {
  it("L7: a refused change writes nothing to the activity log, not even for the part read before the refusal", async () => {
    expect(await updateAdsSettings(getDb(), people.manager, { leaveOutEea: true }, "screen")).toEqual({ changed: ["leave_out_eea"] });
    const off = await call("usr_manager", "update_ads_settings", { yes_names_only: true, leave_out_eea: false });
    expect(off.error).toBe(true);
    const lines = await getDb().select({ meta: auditEvents.meta }).from(auditEvents).where(eq(auditEvents.action, "paid.rules_changed"));
    expect(lines.map((l) => l.meta)).toEqual([{ setting: "leave_out_eea", on: true }]);
    expect((await getAdsSettings(getDb())).yesNamesOnly).toBe(false);
  });

  it("P5: the setting is off by default; a tool may turn it on and never off; a person turns it off on the screen", async () => {
    expect((await getAdsSettings(getDb())).yesNamesOnly).toBe(false);
    const read = await call("usr_manager", "get_ads_settings", {});
    expect(read.data.yes_names_only).toBe(false);
    const on = await call("usr_manager", "update_ads_settings", { yes_names_only: true });
    expect([on.error, on.data.changed, on.data.settings.yes_names_only]).toEqual([false, ["yes_names_only"], true]);
    const off = await call("usr_manager", "update_ads_settings", { yes_names_only: false });
    expect([off.error, off.text]).toEqual([true, "Who may be sent is widened by a person, on Settings, Privacy."]);
    expect(await updateAdsSettings(getDb(), people.manager, { yesNamesOnly: "yes" }, "screen")).toEqual({ error: "Give true or false." });
    expect(await updateAdsSettings(getDb(), people.manager, { yesNamesOnly: false }, "screen")).toEqual({ changed: ["yes_names_only"] });
    const lines = await getDb().select({ meta: auditEvents.meta }).from(auditEvents).where(eq(auditEvents.action, "paid.rules_changed"));
    expect(lines.map((l) => l.meta)).toEqual([
      { setting: "yes_names_only", on: true },
      { setting: "yes_names_only", on: false },
    ]);
  });

  it("P5: Settings, Privacy draws no warning for a platform the words do not name while a yes covers every platform", async () => {
    await getDb().insert(adConnections).values({ id: "acn_practice000001", platform: "practice", kind: "sign_in", label: "Practice", credentialBox: "x" });
    await getDb().insert(adAccounts).values({ id: "aac_meta000000000", connectionId: "acn_practice000001", platform: "meta", remoteId: "practice-meta", name: "Larkmoor (Meta)" });
    expect(await updateAdsSettings(getDb(), people.manager, { question: "Larkmoor may use my email address to show me ads on Google." }, "screen")).toEqual({ changed: ["question"] });
    const { token } = await createSession(getDb(), people.manager.id, {});
    jar.clear();
    jar.cookies.set(SESSION_COOKIE, token);
    const { AdsConsent } = await import("@/app/(app)/settings/privacy/AdsConsent");
    const seen = new WeakSet<object>();
    const html = JSON.stringify(await AdsConsent({ user: people.manager }), (key, value) => {
      if (key.startsWith("_") || typeof value === "function") return undefined;
      if (value && typeof value === "object") {
        if (seen.has(value)) return undefined;
        seen.add(value);
      }
      return value;
    });
    expect(html).toContain("A yes covers only the platforms its words named");
    expect(html).not.toMatch(/do not name Meta/);
  });
});

describe("defaults pass, P2: the EEA, the UK and Switzerland under a wider rule", () => {
  it("P2: the setting is off by default; a tool may turn it on and never off; a yes is sent with it on", async () => {
    expect((await getAdsSettings(getDb())).leaveOutEea).toBe(false);
    expect((await call("usr_manager", "get_ads_settings", {})).data.leave_out_eea).toBe(false);
    const on = await call("usr_manager", "update_ads_settings", { leave_out_eea: true });
    expect([on.error, on.data.changed, on.data.settings.leave_out_eea]).toEqual([false, ["leave_out_eea"], true]);
    const off = await call("usr_manager", "update_ads_settings", { leave_out_eea: false });
    expect([off.error, off.text]).toEqual([true, "Who may be sent is widened by a person, on Settings, Privacy."]);
    await setAds({ audienceRule: "unless_no", conversionRule: "unless_no" });
    await getDb().execute(sql`UPDATE contacts SET attributes = jsonb_build_object('country', 'France') WHERE id IN (${cid(1)}, ${cid(2)})`);
    await sayYes([cid(1)]);
    expect(byId(await adsAllowed(getDb(), [cid(1), cid(2)], "conversions"))).toEqual({ [cid(1)]: { allowed: true }, [cid(2)]: { allowed: false, why: "region" } });
    expect(await updateAdsSettings(getDb(), people.manager, { leaveOutEea: false }, "screen")).toEqual({ changed: ["leave_out_eea"] });
    expect(byId(await adsAllowed(getDb(), [cid(1), cid(2)], "conversions"))).toEqual({ [cid(1)]: { allowed: true }, [cid(2)]: { allowed: true } });
  });
});

describe("defaults pass, P1: Meta's Limited Data Use", () => {
  it("P1: is off by default; a tool may turn it on and never off", async () => {
    expect((await call("usr_manager", "get_ads_settings", {})).data.meta_limited_data_use).toBe(false);
    const on = await call("usr_manager", "update_ads_settings", { meta_limited_data_use: true });
    expect([on.error, on.data.changed, on.data.settings.meta_limited_data_use]).toEqual([false, ["meta_limited_data_use"], true]);
    const off = await call("usr_manager", "update_ads_settings", { meta_limited_data_use: false });
    expect([off.error, off.text]).toEqual([true, "Turning off Meta's Limited Data Use is a person's choice, on Settings, Privacy."]);
    expect(await updateAdsSettings(getDb(), people.manager, { metaLimitedDataUse: false }, "screen")).toEqual({ changed: ["meta_limited_data_use"] });
  });
});
