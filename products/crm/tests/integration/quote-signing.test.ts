import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

vi.mock("@codefox/shared/render/client", async (original) => ({
  ...(await original<object>()),
  renderPdf: async (_url: string, job: { html: string }) => (printed.push(job.html), { ok: true, pdf: Buffer.from("%PDF-1.7 quote"), pages: 3 }),
}));
const printed = vi.hoisted(() => [] as string[]);

process.env.CORSAC_ORIGIN = "https://sign.test.invalid";
process.env.CORSAC_API_KEY = "csk_quote-signing-0123456789abcdef";
process.env.FENNEC_RENDERER_URL = "http://renderer.test.invalid";
process.env.APP_ORIGIN = "https://crm.test.invalid";

interface Doc { id: string; title: string; status: string; source: unknown; recipients: Array<{ id: string; name: string; email: string; role: string }>; fields: Array<Record<string, unknown>>; mail: Record<string, unknown> | null }
const docs = new Map<string, Doc>();
/** The call Corsac fails next, and how: refused, or done with the answer lost on its way. */
let breaks: { at: string; how: "refuse" | "lost" } | null = null;
let made = 0;

const corsac = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin !== process.env.CORSAC_ORIGIN) return new Response(null, { status: 404 });
  if (req.headers.get("authorization") !== `Bearer ${process.env.CORSAC_API_KEY}`) return new Response(null, { status: 401 });
  const [, id, what] = url.pathname.replace("/api/v1", "").split("/").slice(1);
  const doc = id ? docs.get(id) : undefined;
  const step = `${req.method} ${what ?? (id ? "document" : "documents")}`;
  const answer = (d: Doc) => Response.json({ ...d, kind: "document", sentAt: null, completedAt: null, recipients: d.recipients.map((r) => ({ ...r, roleName: null, orderIndex: null })), fields: [] });
  if (breaks?.at === step && breaks.how === "refuse") return Response.json({ title: "Validation failed", detail: "Not today" }, { status: 422 });
  switch (step) {
    case "POST documents": {
      const form = await req.formData();
      expect((form.get("file") as File).type).toBe("application/pdf");
      const fresh: Doc = { id: `doc_${++made}_${Date.now()}`, title: String(form.get("title")), status: "draft", source: [form.get("source_app"), form.get("source_kind"), form.get("source_id")], recipients: [], fields: [], mail: null };
      docs.set(fresh.id, fresh);
      return answer(fresh);
    }
    case "POST recipients": {
      const recipient = { id: `rcp_${doc!.recipients.length + 1}`, ...((await req.json()) as { name: string; email: string; role: string }) };
      doc!.recipients.push(recipient);
      return Response.json(recipient, { status: 201 });
    }
    case "POST fields":
      doc!.fields.push((await req.json()) as Record<string, unknown>);
      return Response.json({}, { status: 201 });
    case "POST send":
      Object.assign(doc!, { status: "pending", mail: await req.json() });
      if (breaks?.at === step) throw new TypeError("fetch failed");
      return Response.json({ ...(await answer(doc!).json()), emailed: true }, { status: 202 });
    case "DELETE document":
      docs.delete(id!);
      return new Response(null, { status: 204 });
    default:
      return doc ? answer(doc) : new Response(null, { status: 404 });
  }
};

describe("a quote sent to be signed", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let quotes: typeof import("@/modules/proposals/quotes");
  let signing: typeof import("@/modules/proposals/quote-sign");
  let papers: typeof import("@/modules/paper/send");
  let t: import("@/modules/proposals/quote-print").Translate;
  const stamp = Date.now().toString(36);
  const ids = { user: newId("usr"), brand: newId("brd"), pipeline: newId("pip"), open: newId("stg"), ana: newId("cnt"), stranger: newId("cnt") };
  const ruth = { id: ids.user, name: "Ruth Calder" };
  let dealId = "";
  let quoteId = "";

  const send = (over: object = {}) => signing.sendQuoteToSign(db, { quoteId, contactId: ids.ana, ...over }, ruth, t);
  const quote = async () => (await quotes.getQuote(db, quoteId))!;
  const paper = async () => (await db.select().from(s.dealPapers).where(eq(s.dealPapers.proposalId, quoteId)))[0];
  const deal = async () => (await db.select().from(s.deals).where(eq(s.deals.id, dealId)))[0]!;
  const signed = async (over: object = {}) => {
    const { processCorsacDocument, parseCorsacDocument } = await import("@/modules/capture/corsac-document");
    const id = (await paper())!.corsacDocumentId!;
    const event = parseCorsacDocument({ v: 1, id, type: "document.completed", source: "corsac", orgId: "org_test", emittedAt: new Date().toISOString(), title: "Quote 1 from Larkmoor", completedAt: new Date().toISOString(),
      signers: [{ name: "Ana Test", email: `ana-${stamp}@santini.test`, signedAt: new Date().toISOString() }], sealed: null, sourceUrl: null, verifyUrl: null, ...over });
    return db.transaction((tx) => processCorsacDocument(tx, event));
  };

  beforeAll(async () => {
    vi.stubGlobal("fetch", corsac);
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    quotes = await import("@/modules/proposals/quotes");
    signing = await import("@/modules/proposals/quote-sign");
    papers = await import("@/modules/paper/send");
    t = await (await import("@/mcp/quote-words")).quoteWords();
    const slug = ids.pipeline.toLowerCase();
    await db.insert(s.users).values({ id: ruth.id, email: `ruth-${stamp}@larkmoor.test`, name: ruth.name, role: "member" });
    await db.insert(s.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${slug}`, fromEmail: "sales@larkmoor.test" });
    await db.insert(s.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Sales", slug: `p-${slug}` });
    await db.insert(s.pipelineStages).values({ id: ids.open, pipelineId: ids.pipeline, name: "Negotiation", slug: "negotiation", position: 0 });
    const contact = (id: string, who: string) => ({ id, firstName: who === "ana" ? "Ana" : "Not", lastName: "Test", email: `${who}-${stamp}@santini.test`, normalizedEmail: `${who}-${stamp}@santini.test` });
    await db.insert(s.contacts).values([contact(ids.ana, "ana"), contact(ids.stranger, "stranger")]);
  });
  beforeEach(async () => {
    breaks = null;
    docs.clear();
    printed.length = 0;
    dealId = newId("dl");
    await db.insert(s.deals).values({ id: dealId, title: "Racking", pipelineId: ids.pipeline, stageId: ids.open, contactId: ids.ana, ownerId: ruth.id, currency: "GBP" });
    ({ quoteId } = await db.transaction((tx) => quotes.createQuote(tx, { dealId, taxPct: "20" }, ruth.id)));
    await db.transaction((tx) => quotes.addQuoteLine(tx, { quoteId, description: "Pallet racking", quantity: "2", unitPrice: "5000" }, ruth.id));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await sql.end();
  });

  it("is drawn with its signer and their boxes on the last page, and then stands as sent", async () => {
    expect(await send()).toMatchObject({ name: "Ana Test", emailed: true });
    const [doc] = [...docs.values()];
    const no = (await quote()).quoteNo;
    expect(doc).toMatchObject({ title: `Quote ${no} from Larkmoor`, status: "pending", source: ["fennec", "deal", dealId], recipients: [{ name: "Ana Test", role: "signer" }] });
    expect(doc!.fields.map((f) => [f.type, f.page, f.recipientId])).toEqual([["name", 3, "rcp_1"], ["signature", 3, "rcp_1"], ["date", 3, "rcp_1"]]);
    for (const f of doc!.fields) expect((f.x as number) + (f.w as number) < 1 && (f.y as number) + (f.h as number) < 1).toBe(true);
    expect(doc!.mail).toMatchObject({ emailMessage: expect.stringContaining("Hello Ana,") });
    expect(printed[0]).toContain(`Acceptance of quote ${no}`);
    expect(printed[0]).toContain("12 000.00 GBP");
    expect((await quote()).status).toBe("sent");
    expect(await paper()).toMatchObject({ kind: `quote_${no}`, status: "sent", sentBy: ruth.id, corsacDocumentId: doc!.id, counterpartyRecipientId: "rcp_1" });
    const { paperKindLabel } = await import("@/modules/paper/kinds");
    expect(await paperKindLabel(db, `quote_${no}`, dealId)).toBe(`quote ${no}`);
  });

  it("cannot change, or go out twice, while the customer has it", async () => {
    const both = await Promise.allSettled([send(), send()]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(docs.size).toBe(1);
    await expect(send()).rejects.toThrow("already out");
    await expect(db.transaction((tx) => quotes.addQuoteLine(tx, { quoteId, description: "More", unitPrice: "1" }, ruth.id))).rejects.toThrow("out to be signed");
    await expect(db.transaction((tx) => quotes.updateQuote(tx, quoteId, { discountPct: "10" }, ruth.id))).rejects.toThrow("out to be signed");
    await expect(send({ contactId: ids.stranger })).rejects.toThrow("Nobody on this opportunity");
  });

  it("signed, is accepted, tells the seller, and stands for the closing agreement where the pipeline draws none", async () => {
    await send();
    await signed();
    expect((await quote()).status).toBe("accepted");
    expect((await paper())!.status).toBe("completed");
    expect((await deal()).sowSignedAt).not.toBeNull();
    const { closingPaperName } = await import("@/modules/paper/kinds");
    expect(await closingPaperName(db, dealId)).toBe(`quote ${(await quote()).quoteNo}`);
    const told = await sql`select 1 from inbox_notices where title = ${`Quote ${(await quote()).quoteNo} was signed`}`;
    expect(told.length).toBeGreaterThan(0);
    // The stage is a person's to move: the signature proposes, by the same rule as a signed agreement.
    expect((await deal()).stageId).toBe(ids.open);
    const [rule] = await db.select().from(s.jobOutbox).where(eq(s.jobOutbox.idempotencyKey, `sow-signed:${dealId}`));
    expect(rule?.payload).toMatchObject({ trigger: "sow_signed", dealId, signers: ["Ana Test"] });
    await expect(db.transaction((tx) => quotes.updateQuote(tx, quoteId, { name: "Other" }, ruth.id))).rejects.toThrow("signed this quote");
    // Heard again, nothing moves.
    await signed();
    expect((await quote()).status).toBe("accepted");
  });

  it("signed, leaves the closing to the agreement the pipeline does draw", async () => {
    const list = `paper_kind:${ids.pipeline}`;
    await db.insert(s.optionListItems).values({ list, key: "contract", label: "Contract", position: 1, role: "closes", templateId: "doc_template" });
    await send();
    await signed();
    expect((await quote()).status).toBe("accepted");
    expect((await deal()).sowSignedAt).toBeNull();
    await db.delete(s.optionListItems).where(and(eq(s.optionListItems.list, list), eq(s.optionListItems.key, "contract")));
  });

  it("declined, is still a quote sent, and can go out again", async () => {
    await send();
    const [first] = [...docs.values()];
    first!.status = "declined";
    expect(await papers.syncOpenPapers(db, new Date(), (await paper())!.id)).toBe(1);
    expect((await paper())!.status).toBe("declined");
    expect((await quote()).status).toBe("sent");
    await db.transaction((tx) => quotes.updateQuote(tx, quoteId, { discountPct: "10" }, ruth.id));
    await send();
    expect(await paper()).toMatchObject({ status: "sent" });
    expect((await paper())!.corsacDocumentId).not.toBe(first!.id);
  });

  it("refused halfway, leaves nothing in Corsac and the quote as it was", async () => {
    for (const at of ["POST documents", "POST recipients", "POST fields", "POST send"]) {
      breaks = { at, how: "refuse" };
      await expect(send(), at).rejects.toThrow("Not today");
      expect(docs.size, at).toBe(0);
      expect((await quote()).status).toBe("draft");
      expect(await paper()).toMatchObject({ status: "failed", corsacDocumentId: null });
    }
    breaks = null;
    await send();
    expect((await quote()).status).toBe("sent");
  });

  it("sent, with the answer lost on its way, is known to be out", async () => {
    breaks = { at: "POST send", how: "lost" };
    await send();
    expect(docs.size).toBe(1);
    expect(await paper()).toMatchObject({ status: "sent" });
  });
});
