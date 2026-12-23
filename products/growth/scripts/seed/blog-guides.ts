import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { contacts, formSignups, guideRequests, guides, type GuideVia } from "@/lib/db/schema";
import { imagePath, listImages } from "@/lib/design/images";
import { getForm, listForms } from "@/lib/forms/forms";
import { confirmSignup, liveTopicsOf, recordSignup } from "@/lib/forms/signup";
import { confirmToken } from "@/lib/forms/tokens";
import { createGuide, setGuideFile, type GuideRow } from "@/lib/guides/guides";
import { GUIDE_COPY } from "@/lib/guides/words";
import { newId } from "@/lib/ids";
import { growthHost } from "@/lib/pages/domains";
import type { SeedCtx } from "./ctx";

/** Run first: the posts and the site offer the guide. Made by name, so a second run changes nothing. */
const NAME = "Racking guide 2027";

export async function seedGuides(ctx: SeedCtx): Promise<void> {
  const { db, tamsin } = ctx;
  const [known] = await db.select().from(guides).where(eq(guides.name, NAME)).limit(1);
  if (known) return seedRequests(ctx, known);
  const newsletter = (await listForms(db)).find((f) => f.name === "Newsletter sign-up");
  const aisle = (await listImages(db)).find((i) => i.originalName === "aisle.jpg");
  const made = await createGuide(
    db,
    tamsin,
    {
      name: NAME,
      title: "The 2027 racking guide",
      description: "How to plan a warehouse floor, choose racking that fits it and keep it safe: the notes our fitters use on every job. Eight pages.",
      cover: aisle ? imagePath(aisle.name) : "",
      fields: [
        { field: "first_name", label: "First name", required: false },
        { field: "company", label: "Company", required: false },
      ],
      formId: newsletter?.id ?? "",
      delivery: "email",
    },
    { via: "screen" },
  );
  if ("error" in made) throw new Error(`guides: ${made.error}`);
  const file = await setGuideFile(db, tamsin, made.id, { bytes: readFileSync(resolve("scripts/seed/files/racking-guide.pdf")), name: "The 2027 racking guide.pdf" }, { via: "screen" });
  if ("error" in file) throw new Error(`guides: ${file.error}`);
  // Made a day before its 21 days of requests begin.
  const added = new Date(ctx.now.getTime() - 22 * 86_400_000);
  await db.update(guides).set({ createdAt: added, updatedAt: added }).where(eq(guides.id, made.id));
  await seedRequests(ctx, file.guide);
}

const FIRST = ["Hana", "Omar", "Priya", "Theo", "Grace", "Nina", "Sam", "Ade", "Lena", "Kofi", "Mei", "Jonah", "Ruth", "Idris", "Clara", "Tomasz", "Aisha", "Felix", "Ines", "Rory"];
const LAST = ["Sato", "Haddad", "Nand", "Marsh", "Oduya", "Hale", "Pryce", "Bello", "Vogel", "Mensah", "Lin", "Pell", "Quill", "Rahman", "Okafor", "Nowak", "Siddiqui", "Brandt", "Costa", "Doyle"];
const COMPANIES = ["Fallowfield Logistics", "Brightwater Foods", "Calder Cold Store", "Northgate Parts", "Holloway Print", "Meridian Pharma Supply", "Saltmarsh Beverages", "Kestrel Fulfilment", "Ashby Timber", "Greyfriars Retail"];
const domainOf = (company: string) => `${company.toLowerCase().replace(/[^a-z]+/g, "")}.example`;

/** Once, straight into the tables: the demo runs no worker, so no delivery is queued. */
async function seedRequests(ctx: SeedCtx, guide: GuideRow): Promise<void> {
  const { db, now } = ctx;
  const [had] = await db.select({ n: sql<number>`count(*)::int` }).from(guideRequests).where(eq(guideRequests.guideId, guide.id));
  if ((had?.n ?? 0) > 0 || !guide.fileId) return;
  const form = guide.formId ? await getForm(db, guide.formId) : null;
  const topicNames = form ? (await liveTopicsOf(db, form)).map((t) => t.name) : [];
  const site = "www.larkmoor-supply.example";
  const vias: GuideVia[] = [{ kind: "post", host: growthHost() }, { kind: "page", host: growthHost() }, { kind: "popup", host: site }];
  for (let i = 0; i < 212; i++) {
    const first = FIRST[i % FIRST.length]!;
    const last = LAST[(i * 7 + Math.floor(i / FIRST.length)) % LAST.length]!;
    const company = COMPANIES[(i * 3) % COMPANIES.length]!;
    const email = `${first}.${last}${i >= 40 ? i : ""}@${domainOf(company)}`.toLowerCase();
    const at = new Date(now.getTime() - (21 * 86_400_000 * (212 - i)) / 213 - ((i * 37) % 60) * 60_000);
    await db.insert(contacts).values({ id: newId("con"), email, normalizedEmail: email, source: "guide", sourceDetail: guide.id, createdAt: at, updatedAt: at }).onConflictDoNothing();
    const [contact] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, email)).limit(1);
    if (!contact) continue;
    // Spread evenly over the days: 171 of the 212 downloaded, and so joined.
    const downloaded = (i * 41) % 212 >= 41;
    const downloads = downloaded ? 1 + (i % 7 === 0 ? 1 : 0) + (i % 19 === 0 ? 1 : 0) : 0;
    const firstDownload = downloaded ? new Date(at.getTime() + (4 + (i % 50)) * 60_000) : null;
    // The newsletter came with the guide: confirmed by the download from the guide's email.
    let signupId: string | null = null;
    if (form) {
      const values = new FormData();
      values.set("email", email);
      values.set("consent", "yes");
      for (const t of form.topicIds) values.append("topic", t);
      values.set("first_name", first);
      const answer = await recordSignup(db, form, { values, ip: null, userAgent: null, page: vias[i % 3]!.kind, confirmMail: "caller", wording: GUIDE_COPY.alsoGet(topicNames) }, at);
      signupId = answer.kind === "done" ? (answer.signupId ?? null) : null;
      if (signupId) {
        const [s] = await db.select().from(formSignups).where(eq(formSignups.id, signupId)).limit(1);
        if (downloaded && firstDownload && s?.expiresAt && s.state === "pending") await confirmSignup(db, confirmToken(s.id, s.expiresAt.getTime()), firstDownload, { via: "guide_download" });
        await db.update(formSignups).set({ createdAt: at, lastMailedAt: at }).where(eq(formSignups.id, signupId));
      }
    }
    await db.insert(guideRequests).values({
      id: newId("grq"),
      guideId: guide.id,
      contactId: contact.id,
      fileId: guide.fileId,
      via: vias[i % 10 < 5 ? 0 : i % 10 < 8 ? 1 : 2]!,
      signupId,
      answers: downloaded ? {} : { first_name: first, company },
      state: "mailed",
      mailsSent: 1,
      lastMailedAt: new Date(at.getTime() + 60_000),
      downloads,
      firstDownloadAt: firstDownload,
      lastDownloadAt: firstDownload,
      createdAt: at,
    });
    if (downloaded) await db.update(contacts).set({ firstName: first, lastName: last, company }).where(and(eq(contacts.id, contact.id), sql`${contacts.firstName} IS NULL`));
  }
}
