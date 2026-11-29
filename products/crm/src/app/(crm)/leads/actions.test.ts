import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The two places a lead source or company size is closed on the list this
 * workspace configured: the New Lead form and the lead page's inline editor.
 *
 * Each case is a pair that differs only in the value. "Please check the lead
 * details." is also what a malformed form gets, so a refusal alone proves
 * nothing; the half that is accepted is what shows the configured list was
 * read rather than the compiled-in one, which still offers "lusha" and
 * "micro_sme". The inline editor is the path that once offered the configured
 * options and refused them on save with no test failing. A lead source is
 * refused in the sentence every path uses, naming the list; the inline editor
 * adds that a reload shows the current one, which is why it fires there.
 */
const notALeadSource = (typed: string, noun = "lead", Noun = "Lead") =>
  `“${typed}” is not one of this workspace's ${noun} sources: trade_show, referral (Settings → Picklists → ${Noun} sources; list_settings → lead_sources for an agent). Use one of those or leave it blank.`;
const RELOAD = " Reload the page for the current list.";

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "usr_rep" }) }));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));
// Required fields (Corwin) are their own suite (required.test.ts, tests/integration/required-fields.test.ts).
vi.mock("@/modules/data-model/required", async (orig) => ({ ...(await orig<Record<string, unknown>>()), enforceRequired: async () => {} }));
// `getSettings` is one select over app_settings; a look-up by id (the lead, the
// task) narrows its select to `found`. Writes run inside a transaction, which
// here hands the callback a stand-in: `{}` to the spies' eyes, which reads the
// same way (Log activity's service reads through it).
const stored = vi.hoisted(() => ({ rows: [] as Array<{ key: string; value: string }>, found: [] as unknown[] }));
vi.mock("@/db/client", () => {
  const select = () => ({
    from: () =>
      Object.assign(Promise.resolve(stored.rows), { where: () => ({ limit: async () => stored.found, orderBy: async () => stored.found }) }),
  });
  return {
    db: { select, transaction: (write: (tx: unknown) => unknown) => write(Object.defineProperty({}, "select", { value: select })) },
  };
});
const spies = vi.hoisted(() => ({
  createInboundLead: vi.fn(),
  updateLead: vi.fn(),
  openWorkingLead: vi.fn(),
  advanceLeadStatus: vi.fn(),
  qualifyLead: vi.fn(async (..._args: unknown[]) => "dl_made"),
  reopenLead: vi.fn(),
}));
vi.mock("@/modules/leads/service", async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...spies }));
const meetingSpies = vi.hoisted(() => ({ recordDiscoveryHappened: vi.fn(), dropOutLead: vi.fn() }));
vi.mock("@/modules/meetings/service", async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...meetingSpies }));
vi.mock("@/modules/pipelines/service", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  defaultPipeline: async () => ({ id: "pl_1", brandId: "br_1" }),
}));
const sendAgentFeedback = vi.hoisted(() => vi.fn());
vi.mock("@/modules/outbound-agents/service", async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendAgentFeedback }));
vi.mock("@/modules/integrations/lusha/prospecting", () => ({
  importProspects: async () => ({
    ok: true,
    created: [{ contactId: "cnt_1", leadId: "lead_1", name: "Thabo Nkosi" }],
    skipped: 0,
    errors: 0,
    creditsCharged: 7,
  }),
}));

// The first import of the actions pays for the required-fields check and the forms' modules, past 5 s in the full suite.
// So do the two other action files tests below import.
beforeAll(() => Promise.all([import("./actions"), import("../task-actions"), import("./prospect/actions")]), 60_000);

beforeEach(() => {
  stored.rows = [
    { key: "lead_sources", value: "trade_show,referral" },
    { key: "company_sizes", value: "sme,enterprise" },
  ];
  stored.found = [];
  vi.clearAllMocks();
});

/** A New Lead submission that passes the schema, plus the one field under test. */
function newLead(field: string, value: string) {
  const form = new FormData();
  form.set("name", "Thandi Mokoena");
  form.set("email", "thandi@example.test");
  form.set(field, value);
  return form;
}

describe("the New Lead form takes this workspace's options, not the compiled-in ones", () => {
  it.each([
    ["leadSource", "lusha", "trade_show", notALeadSource("lusha")],
    ["companySize", "micro_sme", "sme", "Please check the lead details."],
  ])("refuses %s %s and creates the lead with %s", async (field, refused, offered, error) => {
    const { createLeadAction } = await import("./actions");

    expect(await createLeadAction({}, newLead(field, refused))).toMatchObject({ error });
    expect(spies.createInboundLead).not.toHaveBeenCalled();

    await createLeadAction({}, newLead(field, offered));
    expect(spies.createInboundLead).toHaveBeenCalledTimes(1);
    expect(spies.createInboundLead.mock.calls[0]![1]).toMatchObject({ [field]: offered });
  });
});

describe("the lead page's inline editor takes the same options", () => {
  it.each([
    ["leadSource", "lusha", "trade_show", notALeadSource("lusha") + RELOAD],
    [
      "companySize",
      "micro_sme",
      "sme",
      "That is not one of this workspace's company sizes; reload the page for the current list.",
    ],
  ] as const)("refuses %s %s and saves %s", async (field, refused, offered, error) => {
    const { patchLeadFieldAction } = await import("./actions");

    expect(await patchLeadFieldAction("lead_1", field, refused)).toEqual({ error });
    expect(spies.updateLead).not.toHaveBeenCalled();

    expect(await patchLeadFieldAction("lead_1", field, offered)).toEqual({});
    expect(spies.updateLead).toHaveBeenCalledWith({}, "lead_1", { [field]: offered }, "usr_rep");
  });
});

describe("createLeadAction", () => {
  // The form has three numbers (Mobile, Direct line, HQ / switchboard) and a
  // direct line alone is not enough, so the refusal names the ones that are in
  // the form's own words — "phone" told a rep who typed a direct line it was.
  it("tells a rep with only a direct line which numbers count", async () => {
    const { createLeadAction } = await import("./actions");
    const form = new FormData();
    form.set("name", "Jane Doe");
    form.set("directPhone", "+44 20 7946 0123");
    expect((await createLeadAction({}, form)).error).toBe(
      "Add a name and at least an email, a mobile or the HQ / switchboard number.",
    );
    expect(spies.createInboundLead).not.toHaveBeenCalled();
  });

  // The refusal is the form's only live region, and it read "(person company)":
  // the code with its underscore swapped out. The form still branches on the
  // code, so `duplicate` keeps it.
  it("says why a person is already held in words, and keeps the code for the form", async () => {
    const { DuplicateContactError } = await import("@/modules/contacts/dedup");
    const match = { contactId: "cnt_9", name: "Harriet Cole", reason: "person_company" as const };
    spies.createInboundLead.mockRejectedValueOnce(new DuplicateContactError(match));
    const { createLeadAction } = await import("./actions");
    expect(await createLeadAction({}, newLead("leadSource", "trade_show"))).toMatchObject({
      error: "Harriet Cole already exists (same person at a matching company).",
      duplicate: match,
    });
  });
});

/**
 * The lead's stage bar posts its "Was the earlier move a mistake?" answer in a
 * hidden field (`[id]/stage-bar.tsx`, whose side `stage-move-screens.test.ts`
 * pins), and the action turns it back into what the service records. A name
 * that drifted on either side, or a parse that misread "false", would record
 * every answer given on the bar as null or wrong, and nothing else would fail.
 */
describe("advanceLeadStatusAction", () => {
  it.each([
    ["true", true],
    ["false", false],
    // A forward move clears the field; a form posted without script never fills it.
    ["", null],
    [null, null],
  ] as const)("records the stage bar's answer %j as %j", async (sent, recorded) => {
    const { advanceLeadStatusAction } = await import("./actions");
    const form = new FormData();
    form.set("leadId", "lead_1");
    form.set("to", "new");
    if (sent !== null) form.set("earlierMoveWasMistake", sent);
    await advanceLeadStatusAction(form);
    expect(spies.advanceLeadStatus).toHaveBeenCalledWith(
      {},
      { leadId: "lead_1", to: "new", actorUserId: "usr_rep", earlierMoveWasMistake: recorded },
    );
  });
});

/**
 * The day a discovery happened (Bastian's PRD of 5 October, section 4): the
 * stage bar's Discovery sat dialog posts it to its own action, and the
 * Disqualify form asks it at Discovery booked. Each reaches the meetings
 * service as the start of that business day, which writes the Sat meeting; the
 * bar posted without script is the plain move, and a Yes with no day is
 * refused rather than dropped. A refusal comes back to be shown, not swallowed.
 */
describe("the day a discovery happened", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };

  it("Discovery sat with its day records the meeting; the bar without script only moves", async () => {
    const { advanceLeadStatusAction, discoverySatAction } = await import("./actions");
    const { businessWallClock } = await import("@/common/business-days");
    expect(await discoverySatAction({}, form({ leadId: "lead_1", meetingHappenedOn: "2026-08-19" }))).toEqual({ ok: true });
    expect(meetingSpies.recordDiscoveryHappened).toHaveBeenCalledWith(
      {},
      { leadId: "lead_1", happenedAt: businessWallClock("2026-08-19", "00:00"), actorUserId: "usr_rep" },
    );
    expect(spies.advanceLeadStatus).not.toHaveBeenCalled();
    expect(await discoverySatAction({}, form({ leadId: "lead_1", meetingHappenedOn: "" }))).toEqual({
      error: "Give the date the meeting happened.",
    });

    await advanceLeadStatusAction(form({ leadId: "lead_1", to: "discovery_completed" }));
    expect(meetingSpies.recordDiscoveryHappened).toHaveBeenCalledTimes(1);
    expect(spies.advanceLeadStatus.mock.calls.map((c) => (c[1] as { to: string }).to)).toEqual(["discovery_completed"]);
  });

  it("Discovery sat hands back the refusal of a meeting later today instead of doing nothing", async () => {
    const { discoverySatAction } = await import("./actions");
    const { MeetingError } = await import("@/modules/meetings/service");
    const refusal = "This meeting hasn't started yet; mark it Sat or No-show once it has.";
    meetingSpies.recordDiscoveryHappened.mockRejectedValueOnce(new MeetingError(refusal));
    expect(await discoverySatAction({}, form({ leadId: "lead_1", meetingHappenedOn: "2026-08-19" }))).toEqual({ error: refusal });
  });

  // K4: Reopen on a disqualified lead's page calls the service reopen_lead calls, and shows its refusal.
  it("Reopen sends what changed and the step it goes back to, and shows a refusal", async () => {
    const { reopenLeadAction } = await import("./actions");
    expect(await reopenLeadAction({}, form({ leadId: "lead_1", reason: "New mobile from Lusha", to: "attempted" }))).toEqual({ ok: true });
    expect(spies.reopenLead).toHaveBeenLastCalledWith({}, { leadId: "lead_1", reason: "New mobile from Lusha", to: "attempted", actorUserId: "usr_rep" });
    spies.reopenLead.mockRejectedValueOnce(new Error("Its contact is flagged do-not-call, so this lead stays closed."));
    expect((await reopenLeadAction({}, form({ leadId: "lead_1", reason: "x" }))).error).toBe("Its contact is flagged do-not-call, so this lead stays closed.");
  });

  it("Disqualify sends the day of a Yes with the drop-out, refuses a Yes with no day, and takes the new reasons", async () => {
    const { disqualifyLeadAction } = await import("./actions");
    const { businessWallClock } = await import("@/common/business-days");
    expect(await disqualifyLeadAction({}, form({ leadId: "lead_1", reasonCode: "no_urgency", discoveryHappened: "yes" }))).toEqual({
      error: "Give the date the meeting happened.",
    });
    expect(meetingSpies.dropOutLead).not.toHaveBeenCalled();

    const yes = { leadId: "lead_1", reasonCode: "no_urgency", discoveryHappened: "yes", discoveryHappenedOn: "2026-08-19" };
    expect(await disqualifyLeadAction({}, form(yes))).toEqual({ ok: true });
    expect(meetingSpies.dropOutLead).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ leadId: "lead_1", reasonCode: "no_urgency", discoveryHappenedAt: businessWallClock("2026-08-19", "00:00") }),
    );

    await disqualifyLeadAction({}, form({ leadId: "lead_1", reasonCode: "no_show_twice", discoveryHappened: "no", discoveryHappenedOn: "2026-08-19" }));
    expect(meetingSpies.dropOutLead).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ reasonCode: "no_show_twice", discoveryHappenedAt: null }),
    );
  });
});

/**
 * The convert dialog's choices (Bastian: three people from one meeting
 * became three opportunities). `target` is the open opportunity to join or
 * "new"; each ticked `bring` is another person from the same meeting.
 */
describe("qualifyLeadAction", () => {
  const form = (fields: Record<string, string | string[]>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) for (const one of [value].flat()) data.append(name, one);
    return data;
  };

  it("joins the picked opportunity with the ticked people, and asks for no new opportunity's terms", async () => {
    const { qualifyLeadAction } = await import("./actions");
    await qualifyLeadAction({}, form({ leadId: "lead_1", target: "dl_open", bring: ["lead_2", "lead_3"] }));
    expect(spies.qualifyLead).toHaveBeenCalledTimes(1);
    expect(spies.qualifyLead).toHaveBeenCalledWith(
      {},
      { leadId: "lead_1", dealId: "dl_open", bringLeadIds: ["lead_2", "lead_3"], actorUserId: "usr_rep" },
    );
  });

  it("creates a new opportunity only when asked, and says so to the service", async () => {
    const { qualifyLeadAction } = await import("./actions");
    const fields = { leadId: "lead_1", contactId: "cnt_1", title: "Acme — inquiry", pipelineId: "pip_1" };
    await qualifyLeadAction({}, form({ ...fields, target: "new", bring: "lead_2" }));
    expect(spies.qualifyLead).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ leadId: "lead_1", newOpportunity: true, bringLeadIds: ["lead_2"], deal: expect.objectContaining({ title: "Acme — inquiry" }) }),
    );
    expect(spies.qualifyLead.mock.lastCall?.[1]).not.toHaveProperty("dealId");
  });

  it("shows a refused join on the dialog with what was picked", async () => {
    const { LeadError } = await import("@/modules/leads/service");
    spies.qualifyLead.mockRejectedValueOnce(new LeadError("That opportunity is won; only an open one can be joined."));
    const { qualifyLeadAction } = await import("./actions");
    expect(await qualifyLeadAction({}, form({ leadId: "lead_1", target: "dl_won" }))).toEqual({
      error: "That opportunity is won; only an open one can be joined.",
      values: { leadId: "lead_1", target: "dl_won" },
    });
  });
});

describe("sendAgentFeedbackAction", () => {
  it("refreshes the lead page on a refusal too, so a post Slack did not confirm shows its note at once", async () => {
    const unconfirmed = "Slack did not confirm the post: check the channel before sending it again.";
    sendAgentFeedback.mockRejectedValueOnce(new Error(unconfirmed));
    const { sendAgentFeedbackAction } = await import("./actions");
    const form = new FormData();
    form.set("text", "Go for ops, not the CEO.");
    expect(await sendAgentFeedbackAction("lead_1", {}, form)).toEqual({
      error: unconfirmed,
      values: { text: "Go for ops, not the CEO." },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/leads/lead_1");
  });
});

/**
 * The same actions on a workspace that calls its leads enquiries. Each of these
 * sentences said "lead" there, under a sidebar that says Enquiries: they are
 * written here rather than read from the catalogue the rename reaches.
 * Production keeps the default word and reads the cases above.
 */
describe("on a workspace that calls its leads enquiries", () => {
  beforeEach(() => {
    stored.rows.push({ key: "lead_noun", value: "Enquiry,Enquiries" });
  });

  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };

  it("names the record in its own word in every refusal a rep reads", async () => {
    const { createLeadAction, logLeadCommAction, patchLeadFieldAction, qualifyLeadAction } = await import("./actions");
    const { sendRebookEmailAction } = await import("../task-actions");

    expect((await createLeadAction({}, newLead("email", "not-an-address"))).error).toBe("Please check the enquiry details.");
    expect((await createLeadAction({}, newLead("leadSource", "lusha"))).error).toBe(
      notALeadSource("lusha", "enquiry", "Enquiry"),
    );
    expect((await patchLeadFieldAction("lead_1", "leadSource", "lusha")).error).toBe(
      notALeadSource("lusha", "enquiry", "Enquiry") + RELOAD,
    );
    expect((await qualifyLeadAction({}, form({}))).error).toBe("Missing enquiry");
    // Deleted under an open page; then a stage that moved under it.
    expect((await logLeadCommAction({}, form({ leadId: "lead_1", body: "Rang them" }))).error).toBe("Enquiry not found.");
    // The lead, then the channel and the outcome, each read as an active option (the outcome
    // offered at discovery only), and the lead stages as this one, the start.
    stored.found = [{ id: "lead_1", status: "new", contactId: "cnt_1", ownerId: null, active: true, label: "Call", offeredAt: "discovery", key: "new", role: "start" }];
    expect(
      (await logLeadCommAction({}, form({ leadId: "lead_1", body: "Rang them", channel: "call", outcome: "nurture" })))
        .error,
    ).toBe("That outcome isn't available for this enquiry's stage.");
    // A rebook task left open after its lead was converted.
    stored.found = [{ contactId: "cnt_1", slaKind: "rebook", completedAt: null }];
    expect((await sendRebookEmailAction("tsk_1")).message).toBe("This contact has no enquiry being worked.");
  });

  it("says what a database failure stopped, and what an import made", async () => {
    // What postgres.js throws, so the form shows the fallback, not the driver.
    spies.createInboundLead.mockRejectedValueOnce(
      Object.assign(new Error("terminating connection"), { code: "57P01", severity: "FATAL" }),
    );
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const { createLeadAction } = await import("./actions");
    expect((await createLeadAction({}, newLead("leadSource", "trade_show"))).error).toBe("Could not create enquiry");

    const { importProspectsAction } = await import("./prospect/actions");
    expect((await importProspectsAction({}, form({ requestId: "req_1", contactId: "lsh_1" }))).message).toBe(
      "1 enquiry created · 7 credits",
    );
  });
});
