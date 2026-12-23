import { rmSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { campaignRecipients, campaigns, contacts, enrolments, enrolmentSteps, formSignups, forms, linkBookings, outreachMailboxes, outreachMessages, pages, sequences, studioDrafts, studioRoutines, testimonials } from "@/lib/db/schema";
import { linkBooked, linkBookingChanged } from "@/lib/booking/booked";
import { bookingPageOf } from "@/lib/booking/http";
import { withRef } from "@/lib/booking/links";
import { blankDocument, blockId, type Block } from "@/lib/design/document";
import { addTestimonial } from "@/lib/feedback/testimonials";
import { connectPampasForm } from "@/lib/forms/pampas";
import { addPracticeDestination, practicePampasAddress, practicePampasRespond, writePracticePampasForms, type PracticePampasForm } from "@/lib/forms/practice-pampas";
import { confirmSignup } from "@/lib/forms/signup";
import { confirmToken } from "@/lib/forms/tokens";
import { newId } from "@/lib/ids";
import { bookingChanged, meetingBooked, withBookingRef } from "@/lib/outbound/arctic";
import { moveOn } from "@/lib/outbound/engine/advance";
import { bookingLinks, enrolmentNow } from "@/lib/outbound/enrol";
import { practiceArcticBook, practiceArcticChange, writePracticeArcticMembers } from "@/lib/outbound/practice-arctic";
import { startSequence } from "@/lib/outbound/release";
import { DEFAULT_RULE_VERSION_ID } from "@/lib/outbound/rules/default";
import { createSequence, sequenceWithVersions, updateSequence, workingVersion } from "@/lib/outbound/sequences";
import { PAGE_VERSION, pageSettings, type PageDocument } from "@/lib/pages/document";
import { pageFingerprint } from "@/lib/pages/fingerprint";
import { createPage, getPage } from "@/lib/pages/pages";
import { publishPage } from "@/lib/pages/publish";
import { checkRelease, releaseSettings, requestRelease, setReleaseSettings } from "@/lib/studio/corsac/releases";
import { practiceReleaseTemplate, writePracticeCorsacSigners, writePracticeCorsacTemplates, type PracticeSigner } from "@/lib/studio/corsac/practice";
import { inline } from "@/lib/studio/guard";
import { writePracticeLibraryPages, type PracticeLibraryPage } from "@/lib/studio/material/practice-library";
import { readStudioMaterial } from "@/lib/studio/material/read";
import { materialOn } from "@/lib/studio/settings";
import { type SeedCtx, ZONE } from "./ctx";

/**
 * Each part runs only with its switch (`PAMPAS_FAKE_DIR`, `ARCTIC_FAKE_DIR`, `CORSAC_FAKE_DIR`,
 * `LIBRARY_FAKE_DIR`), through the product's own functions, and is idempotent by name.
 */
export async function seedPracticeLinks(ctx: SeedCtx): Promise<void> {
  await seedPracticePampas(ctx);
  await seedPracticeArctic(ctx);
  await seedPracticeCampaignBookings(ctx);
  await seedPracticeCorsac(ctx);
  await seedOpenDayRegistration(ctx);
  await seedPracticeLibrary(ctx);
}

const DAY = 86_400_000;
const refused = <T,>(what: string, v: T | { error: string }): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`practice links seed, ${what}: ${(v as { error: string }).error}`);
  return v as T;
};

export const PAMPAS_SIGNUP_FORM = "Open day registrations";
const PAMPAS_FORMS: PracticePampasForm[] = [
  { key: "pf_practice_openday", title: "Spring open day: register", version: 3, kind: "signup", agreement: "Keep me posted about Larkmoor's open days and events." },
];
/** The first four confirmed, the fifth waiting, the last did not tick the box. */
const REGISTRANTS = [
  { first: "Hana", last: "Okoro", company: "Brightwater Events", email: "hana.okoro@brightwater-events.example", daysAgo: 4 },
  { first: "Luca", last: "Ferri", company: "Calder Joinery", email: "luca@calder-joinery.example", daysAgo: 3 },
  { first: "Mira", last: "Sato", company: "Greyfield Storage", email: "mira.sato@greyfield-storage.example", daysAgo: 3 },
  { first: "Owain", last: "Price", company: "Holloway Hardware", email: "owain@holloway-hardware.example", daysAgo: 2 },
  { first: "Rhea", last: "Das", company: "Fairway Print", email: "rhea.das@fairway-print.example", daysAgo: 1 },
  { first: "Sven", last: "Berg", company: "Ironbridge Cycles", email: "sven@ironbridge-cycles.example", daysAgo: 1, agreed: false },
];

async function seedPracticePampas(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const dir = env().PAMPAS_FAKE_DIR;
  if (!dir) return;
  writePracticePampasForms(dir, PAMPAS_FORMS);
  let [form] = await db.select().from(forms).where(and(eq(forms.name, PAMPAS_SIGNUP_FORM), eq(forms.kind, "pampas"))).limit(1);
  form ??= refused("the Pampas form", await connectPampasForm(db, tamsin, { name: PAMPAS_SIGNUP_FORM, topicIds: [ctx.topics.events] }, "screen"));
  refused("the Pampas form's destination", await addPracticeDestination(db, "pf_practice_openday", form.publicKey, new Date(now.getTime() - 5 * DAY)));
  for (const [i, r] of REGISTRANTS.entries()) {
    const at = new Date(now.getTime() - r.daysAgo * DAY - (i + 1) * 3_600_000);
    await practicePampasRespond(db, "pf_practice_openday", { n: i + 1, at, email: r.email, agreed: r.agreed ?? true, firstName: r.first, lastName: r.last, company: r.company }, new Date(at.getTime() + 60_000));
  }
  const confirmed = REGISTRANTS.slice(0, 4).map((r) => r.email);
  const waiting = await db
    .select({ id: formSignups.id, expiresAt: formSignups.expiresAt })
    .from(formSignups)
    .innerJoin(contacts, eq(contacts.id, formSignups.contactId))
    .where(and(eq(formSignups.formId, form.id), eq(formSignups.state, "pending"), inArray(contacts.normalizedEmail, confirmed)));
  for (const s of waiting) if (s.expiresAt) await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()));
}

export const BOOKING_SEQUENCE = "Site visits, book a time";

async function seedPracticeArctic(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const dir = env().ARCTIC_FAKE_DIR;
  if (!dir) return;
  if ((await db.select({ id: sequences.id }).from(sequences).where(eq(sequences.name, BOOKING_SEQUENCE)).limit(1)).length) return;
  const [box] = await db.select().from(outreachMailboxes).where(eq(outreachMailboxes.address, "tamsin@larkmoor-mail.example")).limit(1);
  if (!box) return;
  // What the practice Arctic knows, written fresh with the story.
  rmSync(join(dir, "book.json"), { force: true });
  writePracticeArcticMembers(dir, { [tamsin.email.toLowerCase()]: { slug: "tamsin-reed/site-visit", title: "Site visit with Tamsin, 30 minutes" } });
  const day = (n: number) => new Date(now.getTime() - n * DAY);

  const s = refused(BOOKING_SEQUENCE, await createSequence(db, tamsin, { starter: "new_site_openings", name: BOOKING_SEQUENCE, timeZone: ZONE }, day(12)));
  const def = structuredClone(workingVersion((await sequenceWithVersions(db, s.id))!)!.definition);
  def.mailbox_ids = [box.id];
  const emails = def.steps.filter((step) => step.kind === "email").slice(0, 2);
  const first = emails[0] as { body: string; subject: string | null };
  first.subject = "A site visit for your new store?";
  first.body = "Hi {{first_name|there}},\n\nI hear {{company|you}} is opening a new site. We measure up for racking in a morning, free.\n\nPick a time that suits you: {{booking_link|reply and I will find one}}\n\n{{sender_name}}";
  def.steps = emails;
  const saved = refused("its steps", await updateSequence(db, tamsin, s.id, { definition: def, description: "Operators opening a new site, offered a site visit through Tamsin's booking link.", via: "screen" }, day(12)));
  refused("its start", await startSequence(db, tamsin, s.id, { fingerprint: saved.version.fingerprint, via: "screen" }, day(11)));
  const live = (await sequenceWithVersions(db, s.id))!.live!;
  const step = live.definition.steps[0]!;
  // Asked of the practice Arctic as a release asks it.
  const link = (await bookingLinks(db, [box.id])).get(box.id) ?? null;
  if (!link) return;

  const people = await db
    .select({ id: contacts.id, email: contacts.normalizedEmail, firstName: contacts.firstName, company: contacts.company })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), isNotNull(contacts.firstName), isNotNull(contacts.company), sql`NOT EXISTS (SELECT 1 FROM enrolments e WHERE e.contact_id = ${contacts.id}) AND NOT EXISTS (SELECT 1 FROM prospects p WHERE p.contact_id = ${contacts.id} AND p.decided_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM suppressions x WHERE x.normalized_email = ${contacts.normalizedEmail})`))
    .orderBy(sql`md5(${contacts.normalizedEmail})`)
    .offset(80)
    .limit(7);
  const linkOf = new Map<number, string>();
  for (const [i, p] of people.entries()) {
    const entered = new Date(day(10).getTime() + i * 47 * 60_000);
    const enrolmentId = newId("enr");
    const booking = withBookingRef(link, enrolmentId);
    linkOf.set(i, booking);
    await db.insert(enrolments).values({ id: enrolmentId, sequenceId: s.id, versionId: live.id, contactId: p.id, mailboxId: box.id, state: "active", basis: "cold", region: "US", ruleVersionId: DEFAULT_RULE_VERSION_ID, addressKind: "named", subscriber: "corporate", address: p.email, frozen: { sender_name: "Tamsin Reed", signature: box.signature ?? "Tamsin Reed", reason: `${p.company} is opening a new site`, booking_link: booking }, stepId: step.id, enteredBy: tamsin.id, enteredVia: "screen", releasedBy: tamsin.id, releasedAt: entered, createdAt: entered });
    const text = `Hi ${p.firstName},\n\nI hear ${p.company} is opening a new site. We measure up for racking in a morning, free.\n\nPick a time that suits you: ${booking}\n\nTamsin Reed`;
    const stepRowId = newId("esr");
    const messageId = `<${stepRowId}@larkmoor-mail.example>`;
    await db.insert(enrolmentSteps).values({ id: stepRowId, enrolmentId, stepId: step.id, kind: "email", state: "sent", variant: "a", dueAt: entered, doneAt: entered, doneVia: "system", messageId, providerId: `seed-${stepRowId}`, text, tracked: false, createdAt: entered });
    await db.insert(outreachMessages).values({ id: newId("oms"), mailboxId: box.id, enrolmentId, contactId: p.id, stepRowId, direction: "out", messageId, providerId: `seed-${stepRowId}`, providerThread: `thr-visit-${i}`, fromAddress: box.address, toAddress: p.email!, subject: first.subject!, text, at: entered });
    await db.update(enrolments).set({ thread: { message_id: messageId, provider_thread: `thr-visit-${i}`, subject: first.subject! } }).where(eq(enrolments.id, enrolmentId));
    const [row] = await db.select().from(enrolments).where(eq(enrolments.id, enrolmentId));
    await moveOn(db, row!, live.definition, s.timeZone, entered);
    const seen = await enrolmentNow(db, row!, live.fingerprint);
    await db.update(enrolments).set({ frozen: { ...seen.frozen, booking_link: booking }, print: seen.print, releasedPrint: seen.print }).where(eq(enrolments.id, enrolmentId));
  }
  // The moved one still counts under "Meetings booked", at its new time; the cancelled one no longer does.
  const booked: string[] = [];
  for (const [i, after] of [[0, 1.2], [2, 2.5], [3, 3.1], [5, 6.4]] as const) {
    const madeAt = new Date(day(10).getTime() + i * 47 * 60_000 + after * DAY);
    const made = await practiceArcticBook(db, linkOf.get(i)!, { madeAt, startsAt: new Date(madeAt.getTime() + 4 * DAY) }, meetingBooked);
    if (typeof made === "string") booked.push(made);
  }
  // Ten in the morning, London, three days on.
  const movedTo = new Date(Date.UTC(day(-3).getUTCFullYear(), day(-3).getUTCMonth(), day(-3).getUTCDate(), 10));
  if (booked[1]) await practiceArcticChange(db, booked[1], { movedTo, at: day(4) }, bookingChanged);
  if (booked[2]) await practiceArcticChange(db, booked[2], { cancelledAt: day(2), by: "guest" }, bookingChanged);
}

/** Each is told to Growth as Arctic tells the suite, and read by the booking links' own handlers. */
async function seedPracticeCampaignBookings(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  if (!env().ARCTIC_FAKE_DIR) return;
  if ((await db.select({ id: linkBookings.meetingId }).from(linkBookings).where(eq(linkBookings.sourceKind, "campaign")).limit(1)).length) return;
  const page = await bookingPageOf(tamsin.email);
  if (page === "off" || page === "wait" || !page.url) return;
  const [campaign] = await db.select({ id: campaigns.id, finishedAt: campaigns.finishedAt }).from(campaigns).where(and(eq(campaigns.state, "sent"), isNull(campaigns.journeyId), isNotNull(campaigns.finishedAt))).orderBy(sql`${campaigns.finishedAt} DESC`, campaigns.id).limit(1);
  if (!campaign) return;
  const readers = await db
    .select({ id: contacts.id })
    .from(campaignRecipients)
    .innerJoin(contacts, eq(contacts.id, campaignRecipients.contactId))
    .where(and(eq(campaignRecipients.campaignId, campaign.id), inArray(campaignRecipients.state, ["sent", "delivered"]), isNull(contacts.archivedAt)))
    .orderBy(sql`md5(${contacts.id})`)
    .limit(3);
  const from = Math.min(campaign.finishedAt!.getTime(), now.getTime() - 3 * DAY);
  const booked: string[] = [];
  for (const [i, reader] of readers.entries()) {
    const madeAt = new Date(from + (i + 1) * 9 * 3_600_000);
    const made = await practiceArcticBook(db, withRef(page.url, { campaignId: campaign.id, contactId: reader.id }), { madeAt, startsAt: new Date(madeAt.getTime() + 5 * DAY) }, linkBooked);
    if (typeof made === "string") booked.push(made);
  }
  if (booked[2]) await practiceArcticChange(db, booked[2], { cancelledAt: new Date(from + 2 * DAY), by: "guest" }, linkBookingChanged);
}

const RELEASES: Array<{ author: string; detail: string; email: string; text: string; plan: PracticeSigner }> = [
  { author: "Nina Hale", detail: "Operations, Velmora Logistics", email: "nina.hale@velmora-logistics.example", text: "Larkmoor handed our bay back a day early, and the racking has not moved an inch since.", plan: "sign" },
  { author: "Arjun Mehta", detail: "Site lead, Quayside Cold Store", email: "arjun@quayside-cold.example", text: "They measured up in a morning and fitted forty cold-rated bays without closing the store.", plan: "sign" },
  { author: "Olga Brandt", detail: "Harnwick Events", email: "olga@harnwick-events.example", text: "Tidy fitters, fair price, and they came back to tighten the anchors after the first frost.", plan: "decline" },
  { author: "Pia Lund", detail: "Facilities, Hartwell Foods", email: "pia.lund@hartwell-foods.example", text: "The yearly inspection found two bent uprights before they became a problem.", plan: "wait" },
];

async function seedPracticeCorsac(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const dir = env().CORSAC_FAKE_DIR;
  if (!dir) return;
  writePracticeCorsacTemplates(dir, [practiceReleaseTemplate.document]);
  writePracticeCorsacSigners(dir, Object.fromEntries(RELEASES.map((r) => [r.email, r.plan])));
  if ((await releaseSettings(db)).templateId !== practiceReleaseTemplate.settings.templateId) refused("the release template", await setReleaseSettings(db, tamsin, practiceReleaseTemplate.settings));
  for (const r of RELEASES) {
    if ((await db.select({ id: testimonials.id }).from(testimonials).where(and(eq(testimonials.authorName, r.author), eq(testimonials.text, r.text))).limit(1)).length) continue;
    const t = refused(`${r.author}'s words`, await addTestimonial(db, tamsin, { text: r.text, authorName: r.author, nameAs: "full", detail: r.detail }));
    refused(`${r.author}'s release`, await requestRelease(db, tamsin, t.id, { name: r.author, email: r.email }));
    // Read back from Corsac as the poll reads it: signed, declined, or still out.
    await checkRelease(db, t.id);
  }
}

export const OPEN_DAY_REGISTRATION_PAGE = "Spring open day: register";

async function seedOpenDayRegistration(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  if (!env().PAMPAS_FAKE_DIR) return;
  if ((await db.select({ id: pages.id }).from(pages).where(eq(pages.name, OPEN_DAY_REGISTRATION_PAGE)).limit(1)).length) return;
  const signed = env().CORSAC_FAKE_DIR
    ? (await db.select({ id: testimonials.id }).from(testimonials).where(and(inArray(testimonials.text, RELEASES.filter((r) => r.plan === "sign").map((r) => r.text)), eq(testimonials.state, "agreed")))).map((t) => t.id)
    : [];
  const t = (text: string) => ({ type: "text" as const, text });
  const document: PageDocument = {
    version: PAGE_VERSION,
    blocks: [
      { type: "heading", id: "regohead", align: "left", level: 1, content: [t("Register for the spring open day")] },
      { type: "text", id: "regotext", align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [t("Thursday 19 March, 10:00 to 15:00, at the Columbus showroom. Tell us who is coming and what you would like to see.")] }] } },
      { type: "pampas_form", id: "regoform", url: practicePampasAddress("pf_practice_openday"), title: "Spring open day: register", height: 720 },
      ...(signed.length ? [{ type: "testimonials" as const, id: "regowall", heading: "What our customers say", testimonialIds: signed, layout: "grid" as const, showDetail: true }] : []),
    ],
    settings: pageSettings({ title: OPEN_DAY_REGISTRATION_PAGE, description: "Register for Larkmoor's spring open day.", footer: { words: "", privacyUrl: "https://larkmoor-supply.example/privacy", address: true } }),
  } as PageDocument;
  const made = refused(OPEN_DAY_REGISTRATION_PAGE, await createPage(db, tamsin, { name: OPEN_DAY_REGISTRATION_PAGE, slug: "spring-open-day-register", document }));
  refused(`${OPEN_DAY_REGISTRATION_PAGE}, published`, await publishPage(db, tamsin, made.id, { via: "screen", fingerprint: pageFingerprint((await getPage(db, made.id))!) }));
  // Visited every day since, so no page the demo opens reads 0 views.
  const liveAt = new Date(ctx.now.getTime() - 5 * DAY + 2 * 3_600_000);
  const at = liveAt.toISOString();
  await db.execute(sql`UPDATE page_versions SET made_at = ${at}, published_at = CASE WHEN published_at IS NULL THEN NULL ELSE ${at}::timestamptz END WHERE page_id = ${made.id}`);
  await db.execute(sql`UPDATE pages SET created_at = ${at}, published_at = ${at}, draft_updated_at = ${at}, updated_at = ${at} WHERE id = ${made.id}`);
  await db.execute(sql`UPDATE audit_events SET at = ${at} WHERE target_id = ${made.id} AND action IN ('page.created', 'page.updated', 'page.published')`);
  for (let n = 0, day = Date.UTC(liveAt.getUTCFullYear(), liveAt.getUTCMonth(), liveAt.getUTCDate()); day <= ctx.now.getTime(); day += DAY, n++) {
    for (const [source, views] of [["direct", 11 + ((n * 7) % 9)], ["linkedin.com", 3 + ((n * 5) % 6)]] as const) {
      await db.execute(sql`INSERT INTO page_visits (page_id, day, source, views) VALUES (${made.id}, ${new Date(day).toISOString().slice(0, 10)}, ${source}, ${views}) ON CONFLICT (page_id, day, source) DO NOTHING`);
    }
  }
}

export const LIBRARY_ROUTINE = "Product news from the Library";
export const LIBRARY_DRAFT = "The 2027 range, from the Library";
const LIBRARY_PAGES = (now: Date): PracticeLibraryPage[] => [
  {
    id: "pge_practiceRange2027",
    title: "Racking range 2027",
    at: new Date(now.getTime() - 3 * DAY).toISOString(),
    summary: ["Cold-rated bays to minus 30", "A 40-bay kit that ships in a week", "Prices hold until March"],
    paragraphs: ["The 2027 range adds cold-rated bays for stores down to minus 30, with galvanised beams and anchors rated for frost heave.", "A 40-bay kit for a new cold store ships within a week of the site visit.", "Prices hold until 31 March; from April the steel surcharge applies."],
  },
  {
    id: "pge_practiceFittingGuide",
    title: "Fitting guide for site leads",
    at: new Date(now.getTime() - 9 * DAY).toISOString(),
    summary: ["What to measure before a fit", "What we need on the day"],
    paragraphs: ["Measure clear height, floor load and aisle width before the site visit.", "On the day we need the aisle clear, power for the drill, and someone who can sign off the floor anchors."],
  },
  {
    id: "pge_practiceOpenDayNotes",
    title: "Spring open day: what to show",
    at: new Date(now.getTime() - 14 * DAY).toISOString(),
    summary: ["The cold-store bay demo", "Inspection clinic"],
    paragraphs: ["A cold-store bay built in the yard, loaded to its rating, with the fitters on hand.", "An inspection clinic: bring a photo of a damaged upright and we will say whether it needs replacing."],
  },
];

async function seedPracticeLibrary(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, now } = ctx;
  const dir = env().LIBRARY_FAKE_DIR;
  if (!dir || !materialOn()) return;
  const libraryPages = LIBRARY_PAGES(now);
  writePracticeLibraryPages(dir, libraryPages);
  const ids = libraryPages.map((p) => `library:page/${p.id}`);
  const [had] = await db.select({ id: studioRoutines.id }).from(studioRoutines).where(and(eq(studioRoutines.ownerId, tamsin.id), eq(studioRoutines.name, LIBRARY_ROUTINE))).limit(1);
  if (!had) {
    // Written as the routines' own tick would find it: `createRoutine` makes none while AI is off, as in a
    // preview.
    await db.insert(studioRoutines).values({ id: newId("srt"), name: LIBRARY_ROUTINE, brief: "A short email to customers about what is new in the range, from the Library's product pages.", schedule: { kind: "weekly", day: 1, time: "09:00" }, timeZone: ZONE, material: { calls: false, meetings: false, pages: ids.slice(0, 2) }, startFrom: null, ownerId: tamsin.id, nextRunAt: new Date(now.getTime() + 4 * DAY), createdBy: tamsin.id, createdAt: new Date(now.getTime() - 20 * DAY) } as never);
  }
  if ((await db.select({ id: studioDrafts.id }).from(studioDrafts).where(and(eq(studioDrafts.madeFor, tamsin.id), eq(studioDrafts.name, LIBRARY_DRAFT))).limit(1)).length) return;
  // As a draft reads it: only ids, titles, times and addresses are kept on the draft.
  const read = refused("the Library's pages", await readStudioMaterial({ id: tamsin.id }, ids.slice(0, 2)));
  const text = (...lines: string[]): Block => ({ type: "text", id: blockId(), align: "left", content: { type: "doc", content: lines.map((l) => ({ type: "paragraph" as const, content: inline(l) })) } });
  const base = blankDocument();
  await db.insert(studioDrafts).values({
    id: newId("sdr"),
    name: LIBRARY_DRAFT,
    madeFor: tamsin.id,
    madeBy: tamsin.id,
    madeVia: "screen",
    how: "ai",
    brief: "Tell trade customers about the 2027 range and how a fit works, from the Library's pages.",
    document: { ...base, blocks: [{ type: "heading", id: blockId(), align: "left", level: 1, content: [{ type: "text", text: "The 2027 range is here" }] }, text("Hello {first_name},", "Our 2027 range adds cold-rated bays for stores down to minus 30, and a 40-bay kit ships within a week of a site visit.", "Before we come, measure clear height, floor load and aisle width: our fitting guide says how.", "Prices hold until 31 March."), text("The Larkmoor team")], settings: { ...base.settings, preheader: "Cold-rated bays, a 40-bay kit, and prices held until March" } },
    subjects: [{ subject: "The 2027 range is here", preview: "Cold-rated bays and a 40-bay kit" }],
    explanation: "From two Library pages: the range from Racking range 2027, the measuring from the fitting guide. Nothing outside them is claimed.",
    read: read.material.map((m) => ({ material_id: m.id, kind: m.kind, title: m.title, at: m.at, url: m.url })),
    leftOut: read.leftOut,
    materialIds: ids.slice(0, 2),
    createdAt: new Date(now.getTime() - 2 * DAY),
    updatedAt: new Date(now.getTime() - 2 * DAY),
  } as never);
}
