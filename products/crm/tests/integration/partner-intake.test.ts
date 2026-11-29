import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

// The referral mail's provider, stubbed: a test says what Resend answers, and
// nothing leaves the machine.
const resendSend = vi.hoisted(() => vi.fn());
vi.mock("@codefox/shared/email/resend.ts", async (real) => ({
  ...(await real<typeof import("@codefox/shared/email/resend.ts")>()),
  // The SDK-shaped double these tests were written against, behind the shared driver's signature.
  sendResendEmail: async (email: unknown) => {
    const { data, error } = (await resendSend(email)) as { data: { id: string } | null; error: { message: string } | null };
    if (error) throw new Error(error.message);
    return { id: data?.id ?? "" };
  },
}));
// The mail port sends through Resend while its key is set (INT-04); the client is the mock above.
process.env.RESEND_API_KEY = "re_test";

/**
 * Phase 3, S-3: a lead born credited to the partner who submitted it, through
 * the real service/DB stack.
 *
 * The guarantee under test is narrow and load-bearing: **partner B cannot, by
 * any input available to them, cause a lead to be credited to partner A.** The
 * rest of the phase is plumbing; this is the part with money attached.
 */
describe("partner lead intake", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let processWebsiteLead: typeof import("@/modules/capture/service").processWebsiteLead;
  let resolvePartnerIntake: typeof import("@/modules/capture/validation").resolvePartnerIntake;
  let websiteLeadSchema: typeof import("@/modules/capture/validation").websiteLeadSchema;
  let mintIntakeToken: typeof import("@/modules/portal/intake-token").mintIntakeToken;
  let verifyIntakeToken: typeof import("@/modules/portal/intake-token").verifyIntakeToken;
  let PER_HOUR: number;
  let createPartner: typeof import("@/modules/partners/service").createPartner;
  let createOrMergeContact: typeof import("@/modules/contacts/service").createOrMergeContact;
  let findOrCreateCompany: typeof import("@/modules/contacts/service").findOrCreateCompany;

  let userId: string;
  let brandId: string;

  let stratix: string;
  let stratixUser: string;
  let rival: string;
  let delivery: string;
  let ended: string;

  /** The whole door: a signed body arrives, the token is traded, the lead is made. */
  const submit = async (body: Record<string, unknown>) => {
    const stored = resolvePartnerIntake(body, verifyIntakeToken);
    const lead = websiteLeadSchema.parse(stored);
    return db.transaction((tx) => processWebsiteLead(tx, lead));
  };

  const leadRow = async (leadId: string) =>
    (
      await db
        .select({
          partnerId: schema.leads.partnerId,
          conflict: schema.leads.partnerAttributionConflict,
          source: schema.leads.source,
          sourceDetail: schema.leads.sourceDetail,
          vertical: schema.leads.vertical,
          location: schema.leads.location,
        })
        .from(schema.leads)
        .where(eq(schema.leads.id, leadId))
    )[0];

  /** A real partner, through the real service — a partner has a contact and a company. */
  const partner = async (tag: string, kind: "referral" | "delivery", status: "active" | "ended") => {
    const id = await db.transaction(async (tx) => {
      const companyId = await findOrCreateCompany(tx, `PCo ${tag} ${newId("x")}`);
      const { contactId } = await createOrMergeContact(
        tx,
        {
          firstName: "P",
          lastName: tag,
          email: `p-${tag}-${newId("x")}@ex.com`,
          preferredLanguage: "en",
          source: "manual",
        } as never,
        { actorUserId: userId },
      );
      const res = await createPartner(tx, {
        contactId,
        companyId,
        brandId,
        name: `Partner ${tag} ${newId("x")}`,
        kind,
        actorUserId: userId,
      } as never);
      return res.partnerId;
    });
    if (status !== "active") {
      await db.update(schema.partners).set({ status }).where(eq(schema.partners.id, id));
    }
    return id;
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ processWebsiteLead } = await import("@/modules/capture/service"));
    ({ resolvePartnerIntake, websiteLeadSchema } = await import("@/modules/capture/validation"));
    ({ mintIntakeToken, verifyIntakeToken } = await import("@/modules/portal/intake-token"));
    ({ PER_HOUR } = await import("@/modules/portal/intake-quota"));
    ({ createPartner } = await import("@/modules/partners/service"));
    ({ createOrMergeContact, findOrCreateCompany } = await import("@/modules/contacts/service"));

    userId = newId("usr");
    brandId = newId("br");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Intake Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Intake Brand" });

    stratix = await partner("stratix", "referral", "active");
    rival = await partner("rival", "referral", "active");
    delivery = await partner("delivery", "delivery", "active");
    ended = await partner("ended", "referral", "ended");
    // A real portal account: `audit_events.actor_partner_user_id` is a foreign
    // key into it, and the resolve guard that stops a stale id destroying the
    // referral only proves anything against a row that actually exists.
    stratixUser = newId("pu");
    await db.insert(schema.partnerUsers).values({
      id: stratixUser,
      partnerId: stratix,
      email: `karim-${stratixUser}@stratix.example`,
      name: "Karim",
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const referral = (email: string, extra: Record<string, unknown> = {}) => ({
    name: "Thabo Nkosi",
    firstName: "Thabo",
    lastName: "Nkosi",
    email,
    company: `Vantage ${newId("c")}`,
    phone: `+2782${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`,
    jobTitle: "Chief Technology Officer",
    vertical: "Logistics",
    location: "South Africa",
    message: "Replacing a paper job card system.",
    ...extra,
  });

  it("(a) a valid token credits the partner, forces source=referral, and files every field in its own column", async () => {
    const token = mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser });
    const res = await submit(referral(`thabo-${newId("e")}@vantage.example`, { submissionToken: token }));
    const row = await leadRow(res.leadId);
    expect(row?.partnerId).toBe(stratix);
    expect(row?.conflict).toBe(false);
    // Forced on our side, never offered on the form: a picker is a way to
    // mislabel where business came from.
    expect(row?.source).toBe("referral");
    expect(row?.vertical).toBe("Logistics");
    expect(row?.location).toBe("South Africa");
  });

  it("(b) a token edited by one character yields an UNATTRIBUTED, flagged lead — never a differently-attributed one", async () => {
    // The test that matters most in the phase.
    const token = mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser });
    const tampered = token.slice(0, -1) + (token.endsWith("a") ? "b" : "a");
    const res = await submit(referral(`tamper-${newId("e")}@vantage.example`, { submissionToken: tampered }));
    const row = await leadRow(res.leadId);
    expect(row?.partnerId).toBeNull();
    expect(row?.conflict).toBe(true);
    expect(row?.sourceDetail).toContain("bad_signature");
    // And the lead still exists: dropping it would punish the referred company
    // for something the referrer did.
    expect(res.createdLead).toBe(true);
  });

  it("(c) partner B cannot credit partner A by posting partnerId directly", async () => {
    // A sender that posts the resolved field is making exactly the claim the
    // token exists to stop, so the field is stripped unconditionally before the
    // token is even looked at.
    const res = await submit(
      referral(`direct-${newId("e")}@vantage.example`, { partnerId: rival, partnerUserId: "pu_forged" }),
    );
    const row = await leadRow(res.leadId);
    expect(row?.partnerId).toBeNull();
    // No token at all means no claim, so nothing to flag — this is an ordinary
    // website lead that happened to carry a field it had no business carrying.
    expect(row?.conflict).toBe(false);
    expect(row?.source).toBe("website");
  });

  it("(d) a token whose signature is valid but whose partner is not attributable is refused, by the SAME guard the picker runs", async () => {
    for (const [partnerId, why] of [
      [delivery, "partner_not_referral"],
      [ended, "partner_not_attributable"],
      ["ptr_does_not_exist", "partner_not_found"],
    ] as const) {
      const token = mintIntakeToken({ partnerId, partnerUserId: stratixUser });
      const res = await submit(referral(`guard-${newId("e")}@vantage.example`, { submissionToken: token }));
      const row = await leadRow(res.leadId);
      expect(row?.partnerId, why).toBeNull();
      expect(row?.conflict, why).toBe(true);
      expect(row?.sourceDetail, why).toContain(why);
    }
  });

  it("(e) a submission onto a person we are already working folds, and is flagged rather than auto-credited", async () => {
    const email = `repeat-${newId("e")}@vantage.example`;
    const first = await submit(referral(email, { submissionToken: mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser }) }));
    expect(first.createdLead).toBe(true);

    // A different partner now claims the same person, through their own real
    // portal account.
    const rivalUser = newId("pu");
    await db.insert(schema.partnerUsers).values({
      id: rivalUser,
      partnerId: rival,
      email: `rival-${rivalUser}@rival.example`,
      name: "Rival rep",
    });
    const second = await submit(
      referral(email, { submissionToken: mintIntakeToken({ partnerId: rival, partnerUserId: rivalUser }) }),
    );
    // No second lead.
    expect(second.createdLead).toBe(false);
    expect(second.leadId).toBe(first.leadId);

    const row = await leadRow(first.leadId);
    // The first partner keeps the credit; the claim is raised for a human.
    expect(row?.partnerId).toBe(stratix);
    expect(row?.conflict).toBe(true);
  });

  it("(f) the audit row names the partner USER, not 'nobody'", async () => {
    const token = mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser });
    const res = await submit(referral(`audit-${newId("e")}@vantage.example`, { submissionToken: token }));
    const rows = await db
      .select({
        action: schema.auditEvents.action,
        actorPartnerUserId: schema.auditEvents.actorPartnerUserId,
        actorUserId: schema.auditEvents.actorUserId,
      })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, res.leadId));
    const credited = rows.find((r) => r.action === "lead.partner_credited");
    expect(credited?.actorPartnerUserId).toBe(stratixUser);
    expect(credited?.actorUserId).toBeNull();
  });

  it("(f2) a partner-user id that no longer exists loses the byline, never the lead", async () => {
    // `actor_partner_user_id` is a foreign key. An id that names no row raises
    // 23503 and rolls the whole transaction back — so a token minted against an
    // account since revoked would cost us the referral rather than the byline.
    const token = mintIntakeToken({ partnerId: stratix, partnerUserId: "pu_revoked_yesterday" });
    const res = await submit(referral(`revoked-${newId("e")}@vantage.example`, { submissionToken: token }));
    expect(res.createdLead).toBe(true);
    expect((await leadRow(res.leadId))?.partnerId).toBe(stratix);
    const [audit] = await db
      .select({ actorPartnerUserId: schema.auditEvents.actorPartnerUserId })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, res.leadId));
    expect(audit?.actorPartnerUserId).toBeNull();
  });

  it("(h) a created referral queues exactly one alert; a folded one queues none", async () => {
    // A referral that did NOT create a lead must not read like one that did —
    // the fold already fires the quieter repeat-inbound notification, and a
    // second "Stratix referred somebody" mail would be a lie with a name on it.
    const email = `alert-${newId("e")}@vantage.example`;
    const first = await submit(
      referral(email, { submissionToken: mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser }) }),
    );
    const alerts = async (leadId: string) =>
      db
        .select({ id: schema.jobOutbox.id })
        .from(schema.jobOutbox)
        .where(eq(schema.jobOutbox.idempotencyKey, `referral-alert:${leadId}`));
    expect(await alerts(first.leadId)).toHaveLength(1);

    const second = await submit(
      referral(email, { submissionToken: mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser }) }),
    );
    expect(second.createdLead).toBe(false);
    // Still one — the key is the LEAD's, so a fold onto it adds nothing.
    expect(await alerts(first.leadId)).toHaveLength(1);
  });

  it("(i) a plain website lead queues no referral alert at all", async () => {
    const res = await submit({
      name: "Ada Lovelace",
      email: `ada-alert-${newId("e")}@example.com`,
      message: "How do I pair Corsac?",
    });
    const queued = await db
      .select({ id: schema.jobOutbox.id })
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `referral-alert:${res.leadId}`));
    expect(queued).toHaveLength(0);
  });

  it("(j) past the hourly cap, nothing reaches the funnel and the sender is told nothing", async () => {
    // Set to be invisible to a real partner and obstructive to a list import: a
    // partner introducing fifty companies at once is not a referral scheme, it
    // is a list purchase, and it arrives with none of the consent story the
    // one-at-a-time form has.
    const bulk = await partner("bulk", "referral", "active");
    const bulkUser = newId("pu");
    await db.insert(schema.partnerUsers).values({
      id: bulkUser,
      partnerId: bulk,
      email: `bulk-${bulkUser}@bulk.example`,
      name: "Scripted",
    });
    const token = () => mintIntakeToken({ partnerId: bulk, partnerUserId: bulkUser });

    for (let i = 0; i < PER_HOUR; i += 1) {
      const res = await submit(referral(`bulk-${i}-${newId("e")}@vantage.example`, { submissionToken: token() }));
      expect(res.createdLead, `submission ${i + 1} of ${PER_HOUR}`).toBe(true);
    }
    const before = await db.$count(schema.leads);
    // The next one creates nothing at all — not an unattributed lead, nothing.
    await expect(
      submit(referral(`bulk-over-${newId("e")}@vantage.example`, { submissionToken: token() })),
    ).rejects.toThrow("partner_over_quota");
    expect(await db.$count(schema.leads)).toBe(before);
  });

  it("(k) one partner's cap is their own — it never blocks anybody else", async () => {
    // The limit belongs to the partner, and a busy week for one firm must not
    // close the door on another.
    const token = mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser });
    const res = await submit(referral(`unblocked-${newId("e")}@vantage.example`, { submissionToken: token }));
    expect(res.createdLead).toBe(true);
  });

  it("(g) a plain website lead with no token is untouched by any of this", async () => {
    // The regression that matters: the marketing site's contact form must behave
    // exactly as it did.
    const res = await submit({
      name: "Ada Lovelace",
      email: `ada-${newId("e")}@example.com`,
      company: "Analytical Engines",
      message: "How do I pair Corsac?",
    });
    const row = await leadRow(res.leadId);
    expect(row?.partnerId).toBeNull();
    expect(row?.conflict).toBe(false);
    expect(row?.source).toBe("website");
    expect(row?.sourceDetail).toBe("contact-form");
  });

  it("(l) a referral carrying the partner's own email is filed on a new person, credited, and the partner is untouched", async () => {
    // Bastian: Rania referred Elsie with only an office number, the
    // form carried Rania's own email, and the lead landed on her own record.
    const [own] = await db
      .select({ contactId: schema.partners.contactId, email: schema.contacts.email })
      .from(schema.partners)
      .innerJoin(schema.contacts, eq(schema.contacts.id, schema.partners.contactId))
      .where(eq(schema.partners.id, stratix));
    const token = mintIntakeToken({ partnerId: stratix, partnerUserId: stratixUser });
    const res = await submit(referral(own!.email!, { name: "Elsie Prentice", firstName: "Elsie", lastName: "Prentice", submissionToken: token }));
    expect(res.contactId).not.toBe(own!.contactId);
    const row = await leadRow(res.leadId);
    expect(row?.partnerId).toBe(stratix);
    expect(row?.conflict).toBe(false);
    const [partnerPerson] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, own!.contactId!));
    expect(partnerPerson?.firstName).toBe("P");
    expect(partnerPerson?.normalizedPhone).toBeNull();
  });

  describe("the referral alert job", () => {
    let dispatchJob: typeof import("@/worker/handlers").dispatchJob;
    let setSetting: typeof import("@/modules/settings/registry").setSetting;
    let features: typeof import("@/config/env").features;
    let and: typeof import("drizzle-orm").and;
    /** Drizzle's `sql`, renamed because `sql` here is the client `afterAll` closes. */
    let dsql: typeof import("drizzle-orm").sql;
    let alerting: string;
    let alertingUser: string;
    const inbox = "sales@client.example";

    beforeAll(async () => {
      ({ dispatchJob } = await import("@/worker/handlers"));
      ({ setSetting } = await import("@/modules/settings/registry"));
      ({ features } = await import("@/config/env"));
      ({ and, sql: dsql } = await import("drizzle-orm"));
      // A partner of its own, so these referrals spend nobody else's hourly cap.
      alerting = await partner("alerting", "referral", "active");
      alertingUser = newId("pu");
      await db.insert(schema.partnerUsers).values({
        id: alertingUser,
        partnerId: alerting,
        email: `alerts-${alertingUser}@alerting.example`,
        name: "Alerting rep",
      });
      await db.transaction((tx) => setSetting(tx, "referral_alert_email", inbox, userId));
    });

    beforeEach(() => resendSend.mockReset());
    afterEach(() => vi.restoreAllMocks());
    // The inbox is instance-wide; put the default back for whatever runs next.
    afterAll(async () => {
      await db.transaction((tx) => setSetting(tx, "referral_alert_email", "", userId));
    });

    /** A referral captured with a phone already subscribed, so its pop-ups can be counted. */
    const captured = async () => {
      const subscriptionId = newId("psh");
      await db.insert(schema.pushSubscriptions).values({
        id: subscriptionId,
        userId,
        endpoint: `https://push.test.invalid/${subscriptionId}`,
        p256dh: "p256dh",
        auth: "auth",
      });
      const token = mintIntakeToken({ partnerId: alerting, partnerUserId: alertingUser });
      const res = await submit(referral(`alerted-${newId("e")}@vantage.example`, { submissionToken: token }));
      return { leadId: res.leadId, subscriptionId };
    };

    /** The job the capture queued, run as the worker runs it; `attempts` is what its lease counted. */
    const runAlert = async (leadId: string, attempts: number) => {
      const [job] = await db
        .select()
        .from(schema.jobOutbox)
        .where(eq(schema.jobOutbox.idempotencyKey, `referral-alert:${leadId}`));
      return dispatchJob({
        id: job!.id,
        kind: job!.kind,
        payload: job!.payload as Record<string, unknown>,
        attempts,
        maxAttempts: job!.maxAttempts,
        lockedBy: "partner-intake-test",
        leaseGeneration: attempts,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      });
    };

    /** The referral pop-ups on that phone. The generic "New inbound lead" one is the capture's own. */
    const referralPushes = async (subscriptionId: string) => {
      const rows = await db
        .select({ payload: schema.jobOutbox.payload })
        .from(schema.jobOutbox)
        .where(
          and(
            eq(schema.jobOutbox.kind, "push.send"),
            dsql`${schema.jobOutbox.payload}->>'subscriptionId' = ${subscriptionId}`,
          ),
        );
      return rows
        .map((r) => (r.payload as { payload: { title: string; tag?: string } }).payload)
        .filter((p) => p.title.includes(" referred "));
    };

    it("(l) with no mail provider and an inbox set, the job ends instead of retrying", async () => {
      vi.spyOn(features, "email").mockReturnValue(false);
      const { leadId, subscriptionId } = await captured();
      // The worker completes a job whose run resolves and retries only one that
      // throws, so resolving is "no retry". This used to throw on all five
      // attempts and end as a dead job, for a mail that could never be sent.
      await expect(runAlert(leadId, 1)).resolves.toBeUndefined();
      expect(resendSend).not.toHaveBeenCalled();
      // The pop-up went out all the same, once.
      expect(await referralPushes(subscriptionId)).toHaveLength(1);
    });

    it("(m) a provider failure retries the mail, never the pop-up", async () => {
      vi.spyOn(features, "email").mockReturnValue(true);
      resendSend
        .mockResolvedValueOnce({ data: null, error: { name: "application_error", message: "Resend is down" } })
        .mockResolvedValueOnce({ data: { id: "re_sent" }, error: null });
      const { leadId, subscriptionId } = await captured();

      await expect(runAlert(leadId, 1)).rejects.toThrow("was not accepted");
      await expect(runAlert(leadId, 2)).resolves.toBeUndefined();
      expect(resendSend).toHaveBeenCalledTimes(2);
      expect(resendSend.mock.calls[1]?.[0]).toMatchObject({ to: inbox });

      // One pop-up per phone across both runs — it used to be one per run.
      const pushes = await referralPushes(subscriptionId);
      expect(pushes).toHaveLength(1);
      expect(pushes[0]?.tag).toBe(`referral:${leadId}`);
    });
  });
});
