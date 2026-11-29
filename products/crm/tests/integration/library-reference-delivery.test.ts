import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import { buildLibraryLookup, signLibraryToFennec } from "@codefox/shared/contracts/library-fennec.ts";
import { buildOutsiderDeliveryRequest, readOutsiderDeliveryAnswer, type OutsiderDeliveryRequest } from "@codefox/shared/contracts/outsider-delivery.ts";
import { newId } from "@/common/ids";

// Before anything reads env(): the pair, and this instance's organisation (its first sign-in domain).
const SECRET = "library-reference-delivery-secret-0123456789abcdef";
const ORG = "org_codefox_test";
process.env.LIBRARY_FENNEC_SECRET = SECRET;
process.env.LIBRARY_ORIGIN = "https://library.reference.test";
process.env.ALLOWED_EMAIL_DOMAINS = "codefox.test";

const fixture = JSON.parse(readFileSync(new URL("../../packages/shared/src/contracts/fixtures/outsider-delivery-view-fennec.json", import.meta.url), "utf8"));

/**
 * A Library room showing a Fennec document by reference (phase 4, the
 * outsider-delivery purpose `view`), against the real database: Fennec hands
 * over the address of one pinned version only while it keeps its own
 * documents, the version is that document's and still hashes to the pin, and
 * the document is for the client, not confidential and not retired. The
 * address it hands over is its file route, which serves Library the very
 * bytes that were pinned, hash checked by the shared `fetchFile`.
 */
describe("a Fennec document shown in a Library room by reference", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let settings: typeof import("@/modules/settings/registry");
  let docs: typeof import("@/modules/client-record/documents");
  let delivery: typeof import("@/modules/library/delivery");
  let viewing: typeof import("@/modules/library/document-delivery");
  let GET: typeof import("@/app/api/files/[objectId]/route").GET;

  const adminId = newId("usr");
  const admin = { userId: adminId, role: "admin" };
  const companyId = newId("cmp");
  type Pinned = { documentId: string; versionId: string; sha256: string };
  const pins = {} as Record<"proposal" | "internal" | "secret" | "flagged" | "retired" | "other", Pinned>;
  const PROPOSAL = "# Apex proposal\n\nThe data platform, in three phases.\n";

  async function add(title: string, text: string, extra: { audience?: string; confidential?: boolean } = {}): Promise<Pinned> {
    const made = await docs.addDocument(db, admin, { companyId, title, text, audience: "client", ...extra });
    const [v] = await db.select({ sha256: schema.documentVersions.sha256 }).from(schema.documentVersions).where(eq(schema.documentVersions.id, made.versionId));
    return { documentId: made.id, versionId: made.versionId, sha256: v!.sha256 };
  }

  /** The fixture's request, for this pin. */
  const view = (pin: Pinned, over: Partial<Pinned> = {}): OutsiderDeliveryRequest =>
    buildOutsiderDeliveryRequest({ ...fixture.request, item: { app: "fennec", type: "document-version", ...pin, ...over } });

  const decide = (raw: unknown, now = new Date()) => delivery.decideOutsiderDelivery(db, raw, now);
  const fileRoute = (objectId: string): typeof fetch => async (url, init) => GET(new Request(String(url), init), { params: Promise.resolve({ objectId }) });

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    settings = await import("@/modules/settings/registry");
    docs = await import("@/modules/client-record/documents");
    delivery = await import("@/modules/library/delivery");
    viewing = await import("@/modules/library/document-delivery");
    ({ GET } = await import("@/app/api/files/[objectId]/route"));
    await db.insert(schema.users).values({ id: adminId, email: `${adminId}@codefox.test`, name: "Ada Admin", role: "admin" });
    await db.insert(schema.companies).values({ id: companyId, name: "Apex Rigging Technologies" });
    pins.proposal = await add("Apex proposal", PROPOSAL);
    pins.internal = await add("Pricing notes", "Our side only.", { audience: "internal" });
    pins.secret = await add("Pricing floor", "The floor.", { confidential: true });
    // A credential on arrival makes it confidential; marked open again by hand, its version still holds the finding.
    pins.flagged = await add("Handover", "Handover\npassword: Tr0ub4dor&3xq\n");
    await db.update(schema.documents).set({ confidential: false, audience: "client" }).where(eq(schema.documents.id, pins.flagged.documentId));
    pins.retired = await add("Old brief", "Old.");
    await db.update(schema.documents).set({ status: "retired" }).where(eq(schema.documents.id, pins.retired.documentId));
    pins.other = await add("Another document", "Something else.");
  });

  afterAll(async () => {
    await db.transaction((tx) => settings.setSetting(tx, "client_documents_in", "fennec", adminId));
    const ids = Object.values(pins).map((p) => p.documentId);
    await db.delete(schema.documents).where(inArray(schema.documents.id, ids));
    for (const id of ids) await rm(path.join("uploads", "documents", id), { recursive: true, force: true });
    await db.delete(schema.companies).where(eq(schema.companies.id, companyId));
    await db.delete(schema.users).where(eq(schema.users.id, adminId));
  });

  it("hands over the pinned version's file address, and the file route serves exactly the pinned bytes", async () => {
    const now = new Date("2026-11-02T09:00:00.000Z");
    const answer = await decide(view(pins.proposal), now);
    expect(answer).toEqual({
      allow: true,
      url: `http://localhost:3000/api/files/${pins.proposal.versionId}`,
      expiresAt: new Date(now.getTime() + viewing.DOCUMENT_VIEW_VOUCHED_MS).toISOString(),
    });
    // Library reads the answer, then fetches the address signed with the pair's secret, checking the pin.
    const read = readOutsiderDeliveryAnswer(answer, now);
    expect("allow" in read && read.url).toBe(answer && "url" in answer ? answer.url : null);
    const ref = { orgId: ORG, app: "fennec" as const, objectId: pins.proposal.versionId, filename: "x", contentType: "text/markdown", bytes: Buffer.byteLength(PROPOSAL), sha256: pins.proposal.sha256, href: (answer as { url: string }).url };
    const got = await fetchFile({ ref, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: fileRoute(pins.proposal.versionId) });
    expect(got.ok && Buffer.from(got.bytes).toString("utf8")).toBe(PROPOSAL);
    // A swapped pin is refused by Library's own check of the bytes, too.
    expect(await fetchFile({ ref: { ...ref, sha256: pins.other.sha256 }, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: fileRoute(pins.proposal.versionId) })).toMatchObject({ ok: false });
  });

  it("answers through the pair's lookup door, signed and for this organisation", async () => {
    const { POST } = await import("@/app/api/suite/library/route");
    const lookup = buildLibraryLookup({ type: "library.outsider.delivery", orgId: ORG, id: newId("lku"), delivery: view(pins.proposal) });
    const body = JSON.stringify(lookup);
    const res = await POST(new Request("https://crm.reference.test/api/suite/library", { method: "POST", headers: signLibraryToFennec(body, SECRET), body }));
    expect(res.status).toBe(200);
    expect(readOutsiderDeliveryAnswer(await res.json())).toMatchObject({ allow: true, url: `http://localhost:3000/api/files/${pins.proposal.versionId}` });
  });

  it("refuses a document that is not for anyone outside: internal, confidential, carrying a credential, or retired", async () => {
    for (const name of ["internal", "secret", "flagged", "retired"] as const) {
      expect(await decide(view(pins[name])), name).toEqual({ deny: true, reason: "not_deliverable" });
    }
  });

  it("refuses a pin whose hash no longer matches as changed", async () => {
    expect(await decide(view(pins.proposal, { sha256: pins.other.sha256 }))).toEqual({ deny: true, reason: "changed" });
  });

  it("refuses a version that does not exist, one of another document, and a Corsac document, as not found", async () => {
    expect(await decide(view(pins.proposal, { versionId: "dcv_doesnotexist" }))).toEqual({ deny: true, reason: "not_found" });
    expect(await decide(view(pins.proposal, { versionId: pins.other.versionId, sha256: pins.other.sha256 }))).toEqual({ deny: true, reason: "not_found" });
    const corsac = buildOutsiderDeliveryRequest({ ...fixture.request, item: { app: "corsac", type: "signed-document", documentId: "doc_apexnda", sha256: pins.proposal.sha256 } });
    expect(await decide(corsac)).toEqual({ deny: true, reason: "not_found" });
  });

  it("refuses everything while client documents are kept in Library, or the documents module is off", async () => {
    await db.transaction((tx) => settings.setSetting(tx, "client_documents_in", "library", adminId));
    try {
      expect(await decide(view(pins.proposal))).toEqual({ deny: true, reason: "not_configured" });
    } finally {
      await db.transaction((tx) => settings.setSetting(tx, "client_documents_in", "fennec", adminId));
    }
    const before = process.env.DISABLED_MODULES;
    process.env.DISABLED_MODULES = "documents";
    try {
      expect(await decide(view(pins.proposal))).toEqual({ deny: true, reason: "not_configured" });
    } finally {
      if (before === undefined) delete process.env.DISABLED_MODULES;
      else process.env.DISABLED_MODULES = before;
    }
    expect(await decide(view(pins.proposal))).toMatchObject({ allow: true });
  });

  it("reads a request it cannot parse, or an item of another purpose, as unreadable", async () => {
    expect(await decide("show me")).toEqual({ deny: true, reason: "unreadable" });
    expect(await decide({ ...view(pins.proposal), purpose: "signing" })).toEqual({ deny: true, reason: "unreadable" });
    expect(await decide({ ...view(pins.proposal), item: { app: "fennec", type: "deal-document", dealId: "dl_apex", kind: "nda" } })).toEqual({ deny: true, reason: "unreadable" });
  });
});
