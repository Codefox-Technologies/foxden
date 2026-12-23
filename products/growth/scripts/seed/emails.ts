import { and, eq, isNull } from "drizzle-orm";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/campaigns";
import { setCampaignTest } from "@/lib/campaigns/subject-test";
import { getVersions, saveVersion } from "@/lib/campaigns/versions";
import { campaigns, emailArchives, templates } from "@/lib/db/schema";
import { blankDocument, type EmailDocument } from "@/lib/design/document";
import { createTemplate, updateTemplate } from "@/lib/design/templates";
import { setArchiveChoice, signUpForms, updateArchive } from "@/lib/emails/archive";
import type { SeedCtx } from "./ctx";
import { seedEmailStates } from "./emails-states";

/** Made by name, so a second run changes nothing. */

const ok = <T>(v: T | { error: string }, what: string): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error(`emails seed, ${what}: ${(v as { error: string }).error}`);
  return v as T;
};

const para = (id: string, words: string, show?: EmailDocument["blocks"][number]["show"]) =>
  ({ type: "text", id, align: "left", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] }, ...(show ? { show } : {}) }) as EmailDocument["blocks"][number];

const HOURS = `<table role="presentation" cellpadding="6" cellspacing="0" border="0" width="100%"><tr><th align="left">Trade counter</th><th align="left">Hours</th></tr><tr><td>Monday to Friday</td><td>07:00 to 17:30</td></tr><tr><td>Saturday</td><td>08:00 to 12:00</td></tr><tr><td>Sunday</td><td>Closed</td></tr></table>`;

function springDocument(): EmailDocument {
  const doc = blankDocument();
  return {
    ...doc,
    settings: {
      ...doc.settings,
      preheader: "The trade counter's spring hours, and an offer for our customers.",
      conditions: [{ id: "c1", name: "Customers", when: { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: "customer" }] } } }],
    },
    blocks: [
      { type: "heading", id: "sprg0001", align: "left", level: 1, content: [{ type: "text", text: "The trade counter this spring" }] },
      para("sprg0002", "From March the counter opens an hour earlier on weekdays, so you can collect before your first shift."),
      para("sprg0003", "As a customer, take 10% off anything you collect from the counter in March: say your account number at the till.", { when: "matches", condition: "c1" }),
      para("sprg0004", "Not a customer yet? Open a trade account at the counter in two minutes, and the March offer is yours too.", { when: "does_not_match", condition: "c1" }),
      { type: "html", id: "sprg0005", html: HOURS } as unknown as EmailDocument["blocks"][number],
      para("sprg0006", "Thank you for reading this far: reply to this email if anything here is unclear.", { when: "email_only" }),
    ],
  } as EmailDocument;
}

export async function seedEmails(ctx: SeedCtx): Promise<void> {
  await seedRest(ctx);
  await seedEmailStates(ctx);
}

async function seedRest(ctx: SeedCtx): Promise<void> {
  const { db, tamsin, agent } = ctx;
  // Once: the archive already on is the first run's work, and a second run shows nothing sent since.
  const [archive] = await db.select({ on: emailArchives.isOn }).from(emailArchives).where(eq(emailArchives.topicId, ctx.topics.newsletter)).limit(1);
  const form = (await signUpForms(db, ctx.topics.newsletter))[0];
  if (!archive?.on) ok(await updateArchive(db, tamsin, ctx.topics.newsletter, { on: true, showNew: true, ...(form ? { formId: form.id } : {}) }), "the archive");
  const sent = archive?.on
    ? []
    : await db
        .select({ id: campaigns.id, name: campaigns.name })
        .from(campaigns)
        .where(and(eq(campaigns.topicId, ctx.topics.newsletter), eq(campaigns.state, "sent"), isNull(campaigns.journeyId)));
  for (const c of sent) {
    if (c.name === "2027 price book, newsletter readers") {
      const asked = await setArchiveChoice(db, agent, c.id, true, "tool", "It did well: worth keeping where trade customers can find it.");
      if ("error" in asked && !asked.error.includes("already waits")) throw new Error(`emails seed, the archive ask: ${asked.error}`);
    } else ok(await setArchiveChoice(db, tamsin, c.id, true, "screen"), `showing ${c.name}`);
  }

  const [newsletter] = await db.select().from(templates).where(eq(templates.name, "November newsletter")).limit(1);
  if (newsletter && !newsletter.document.settings.webCopy?.show) {
    ok(await updateTemplate(db, tamsin, newsletter.id, { document: { ...newsletter.document, settings: { ...newsletter.document.settings, webCopy: { show: true, words: "View this email in your browser" } } } }), "the template's web copy");
  }
  const [digest] = await db.select({ id: templates.id }).from(templates).where(eq(templates.name, "Larkmoor digest")).limit(1);
  if (!digest) ok(await createTemplate(db, tamsin, { name: "Larkmoor digest", starter: "digest" }), "the digest template");

  const [spring] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, "Spring trade counter")).limit(1);
  if (!spring) {
    const made = ok(await createCampaign(db, tamsin, {}), "Spring trade counter");
    ok(await updateCampaign(db, tamsin, made.id, { name: "Spring trade counter", subject: "Earlier hours at the trade counter", document: springDocument(), topicId: ctx.topics.newsletter, audience: "topic" }), "Spring trade counter");
  }

  const [twoWays] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.name, "Spring range, two ways")).limit(1);
  if (!twoWays) {
    const made = ok(await createCampaign(db, tamsin, { from: { kind: "starter", starter: "announcement" } }), "Spring range, two ways");
    ok(await updateCampaign(db, tamsin, made.id, { name: "Spring range, two ways", subject: "The spring range is in", topicId: ctx.topics.product, audience: "topic" }), "Spring range, two ways");
    ok(await setCampaignTest(db, tamsin, made.id, { what: "body", versions: 2, sharePercent: 20, waitMinutes: 240, pick: "auto" }), "the body test");
    const b = (await getVersions(db, made.id)).b;
    if (b && (await getCampaign(db, made.id))) {
      await saveVersion(db, tamsin, made.id, "b", { ...b, blocks: [{ type: "heading", id: "twob0001", align: "left", level: 1, content: [{ type: "text", text: "New this spring: the Ridgeway range" }] }, ...b.blocks.slice(1)] } as EmailDocument);
    }
  }
}

