import net from "node:net";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { lintEmail } from "@codefox/shared/email/lint.ts";
import { newId } from "@/common/ids";

const signedIn = vi.hoisted(() => ({ id: "", name: "Ruth Calder", email: "", role: "member" }));
vi.mock("@/lib/session", () => ({ requireUser: async () => signedIn }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const printed = vi.hoisted(() => [] as string[]);
vi.mock("@codefox/shared/render/client", async (original) => ({
  ...(await original<object>()),
  renderPdf: async (_url: string, job: { html: string }) => (printed.push(job.html), { ok: true, pdf: new TextEncoder().encode("%PDF-1.7 quote") }),
}));

const mails: string[] = [];
let refuse = false;
const server = net.createServer((socket) => {
  let data = "";
  let inMessage = false;
  socket.write("220 test\r\n");
  socket.on("data", (chunk) => {
    data += chunk.toString("utf8");
    if (inMessage) {
      if (!data.endsWith("\r\n.\r\n")) return;
      mails.push(data);
      inMessage = false;
      data = "";
      return void socket.write("250 taken\r\n");
    }
    for (let i = data.indexOf("\r\n"); i >= 0 && !inMessage; i = data.indexOf("\r\n")) {
      const line = data.slice(0, i);
      data = data.slice(i + 2);
      if (line.startsWith("RCPT") && refuse) socket.write("550 no\r\n");
      else if (line === "DATA") {
        inMessage = true;
        socket.write("354 go\r\n");
      } else socket.write("250 ok\r\n");
    }
  });
  socket.on("error", () => {});
});
const decoded = (mail: string) => mail.split(/\r\n--fennec-[^\r]*\r\n/).map((part) => {
  const [head, ...body] = part.split("\r\n\r\n");
  return /base64/.test(head!) ? Buffer.from(body.join("").replace(/\r\n\.\r\n$/, ""), "base64").toString("utf8") : "";
}).filter(Boolean);

describe("a quote sent from the opportunity", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let quotes: typeof import("@/modules/proposals/quotes");
  let mail: typeof import("@/modules/proposals/quote-mail");
  let value: typeof import("@/modules/proposals/deal-value");
  let words: import("@/modules/proposals/quote-print").Translate;
  const ids = { user: newId("usr"), brand: newId("brd"), pipeline: newId("pip"), open: newId("stg"), won: newId("stg"), company: newId("cmp"), ivo: newId("cnt"), dana: newId("cnt"), stranger: newId("cnt"), deal: newId("dl") };
  const ruth = { id: ids.user, name: "Ruth Calder", email: `ruth-${ids.user.toLowerCase()}@larkmoor.test` };
  let quoteId = "";

  const statusOf = async () => (await quotes.getQuote(db, quoteId))!.status;
  const dealNow = async () => (await db.select().from(s.deals).where(eq(s.deals.id, ids.deal)))[0]!;
  const send = (input: { contactId?: string; message?: string } = {}) => mail.sendQuote(db, { quoteId, contactId: ids.ivo, ...input }, ruth, words);

  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    process.env.SMTP_URL = `smtp://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    process.env.APP_ORIGIN = "https://crm.test.invalid";
    delete process.env.RESEND_API_KEY;
    process.env.FENNEC_RENDERER_URL = "http://renderer.test.invalid";
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    quotes = await import("@/modules/proposals/quotes");
    mail = await import("@/modules/proposals/quote-mail");
    value = await import("@/modules/proposals/deal-value");
    words = await (await import("@/mcp/quote-words")).quoteWords();
    const slug = ids.pipeline.toLowerCase();
    await db.insert(s.users).values({ id: ruth.id, email: ruth.email, name: ruth.name, role: "member" });
    await db.insert(s.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${slug}`, fromEmail: "sales@larkmoor.test" });
    await db.insert(s.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Sales", slug: `p-${slug}` });
    await db.insert(s.pipelineStages).values([
      { id: ids.open, pipelineId: ids.pipeline, name: "Negotiation", slug: "negotiation", position: 0 },
      { id: ids.won, pipelineId: ids.pipeline, name: "Won", slug: "won", position: 1, isWon: true },
    ]);
    await db.insert(s.optionListItems).values({ list: `milestone_step:${ids.pipeline}`, key: "quote_sent", label: "Quote sent", position: 0 });
    await db.insert(s.companies).values({ id: ids.company, name: "Santini Tiles" });
    await db.insert(s.contacts).values([
      { id: ids.ivo, companyId: ids.company, firstName: "Ivo", lastName: "Santini", email: "ivo@santini.test" },
      { id: ids.dana, companyId: ids.company, firstName: "Dana", lastName: "Rossi", email: "dana@santini.test" },
      { id: ids.stranger, firstName: "Not", lastName: "Theirs", email: "stranger@elsewhere.test" },
    ]);
    await db.insert(s.deals).values({ id: ids.deal, title: "Racking for two sites", pipelineId: ids.pipeline, stageId: ids.open, contactId: ids.ivo, companyId: ids.company, ownerId: ruth.id, valueCentimes: 1_500_000n, currency: "USD" });
    await db.insert(s.dealContacts).values({ id: newId("dc"), dealId: ids.deal, contactId: ids.dana });
    ({ quoteId } = await db.transaction((tx) => quotes.createQuote(tx, { dealId: ids.deal, taxPct: "20" }, ruth.id)));
  });
  afterAll(async () => {
    server.close();
    await sql.end();
  });

  it("goes to nobody while it has no lines, and never to somebody who is not on the opportunity", async () => {
    await expect(send()).rejects.toThrow("no lines");
    await db.transaction((tx) => quotes.addQuoteLine(tx, { quoteId, description: "Pallet racking", quantity: "2", unitPrice: "15200" }, ruth.id));
    await expect(send({ contactId: ids.stranger })).rejects.toThrow("Nobody on this opportunity");
    await db.update(s.contacts).set({ emailUnsubscribedAt: new Date() }).where(eq(s.contacts.id, ids.dana));
    await expect(send({ contactId: ids.dana })).rejects.toThrow("Dana Rossi unsubscribed");
    await db.update(s.contacts).set({ emailUnsubscribedAt: null }).where(eq(s.contacts.id, ids.dana));
    expect([mails.length, await statusOf()]).toEqual([0, "draft"]);
  });

  it("stays a draft when the mail service refuses it", async () => {
    refuse = true;
    await expect(send()).rejects.toThrow("not marked sent");
    refuse = false;
    expect(await statusOf()).toBe("draft");
    expect(await db.select().from(s.pipelineMilestones).where(eq(s.pipelineMilestones.dealId, ids.deal))).toEqual([]);
  });

  it("reaches the customer with its lines and total, answers go to the sender, and the opportunity knows", async () => {
    expect(await send({ message: "Hello Ivo,\r\n\r\nAs we discussed <b>on site</b>." })).toEqual({ to: "ivo@santini.test", name: "Ivo Santini" });
    const [text, html] = decoded(mails[0]!);
    expect(mails[0]).toContain(`Reply-To: ${ruth.email}`);
    expect(mails[0]).not.toMatch(/Auto-Submitted/i);
    for (const part of ["As we discussed", "2 x Pallet racking", "Net: 30 400.00 USD", "20%: 6 080.00 USD", "Total: 36 480.00 USD"]) expect(text!.replace(/[^\S\n]/g, " ")).toContain(part);
    // With the PDF, which is an offer and no longer a draft, though the row was one while it printed.
    expect(decoded(mails[0]!)[2]).toBe("%PDF-1.7 quote");
    expect(printed.at(-1)).toContain("Pallet racking");
    expect(printed.at(-1)).not.toContain("Draft");
    expect(html).toContain("&lt;b&gt;on site&lt;/b&gt;");
    expect(lintEmail({ subject: /Subject: (.*)\r/.exec(mails[0]!)![1]!, html: html!, text: text! })).toEqual([]);
    expect(await statusOf()).toBe("sent");
    expect(text).toMatch(/^Hello Ivo,$/m);
    // Counted on the day it was mailed, not the day it was drafted nor the day it is answered.
    const [sentRow] = await db.select().from(s.auditEvents).where(and(eq(s.auditEvents.entityId, ids.deal), eq(s.auditEvents.action, "quote.sent")));
    expect(sentRow!.after).toMatchObject({ quoteId });
    const { topOfFunnel } = await import("@/modules/reporting/service");
    const sentIn = async (from: number, to: number) => (await topOfFunnel(db, { from: new Date(Date.now() + from * 86_400_000), to: new Date(Date.now() + to * 86_400_000), ownerId: ruth.id })).stages.find((x) => x.key === "proposals")?.count;
    await db.update(s.proposals).set({ proposalDate: "2026-01-05" }).where(eq(s.proposals.id, quoteId));
    expect(await sentIn(-1, 1)).toBe(1);
    // An answer that arrived meanwhile is not undone by the mail's own bookkeeping.
    await db.update(s.proposals).set({ status: "accepted" }).where(eq(s.proposals.id, quoteId));
    await db.transaction((tx) => quotes.quoteWentOut(tx, { id: quoteId, dealId: ids.deal }, "manual"));
    expect(await statusOf()).toBe("accepted");
    await db.update(s.proposals).set({ status: "sent" }).where(eq(s.proposals.id, quoteId));
    // Sent a second time, to somebody else on it: one step proved, not two.
    await send({ contactId: ids.dana });
    expect(await db.select({ step: s.pipelineMilestones.step, proof: s.pipelineMilestones.proof }).from(s.pipelineMilestones).where(eq(s.pipelineMilestones.dealId, ids.deal))).toEqual([{ step: "quote_sent", proof: "email" }]);
    const timeline = await db.select().from(s.activities).where(eq(s.activities.dealId, ids.deal));
    expect(timeline.filter((a) => a.kind === "email_sent").map((a) => a.actorUserId)).toEqual([ruth.id, ruth.id]);
  });

  it("carries a file beside the words over SMTP", async () => {
    const { sendMail } = await import("@/modules/messaging/transport");
    await sendMail({ from: "a@larkmoor.test", to: "b@santini.test", subject: "x", html: "<p>x</p>", text: "x", attachments: [{ filename: 'Q"\r\n1.pdf', content: new TextEncoder().encode("%PDF-1.7 test"), contentType: "application/pdf" }] });
    expect(mails.at(-1)).toContain('Content-Disposition: attachment; filename="Q_1.pdf"');
    expect(decoded(mails.at(-1)!)).toEqual(["x", "<p>x</p>", "%PDF-1.7 test"]);
  });

  it("says when its total and the opportunity's value differ, asks before a win, and changes nothing by itself", async () => {
    const asked = { quoteId, accepted: false, totalCentimes: "3040000", valueCentimes: "1500000" };
    expect(await value.readQuoteBesideValue(db, ids.deal)).toMatchObject(asked);
    expect(await value.quoteValueOnWin(db, { dealId: ids.deal, toStageId: ids.open })).toBeNull();
    await db.transaction((tx) => quotes.updateQuote(tx, quoteId, { status: "accepted" }, ruth.id));
    const question = await value.quoteValueOnWin(db, { dealId: ids.deal, toStageId: ids.won });
    expect(question).toMatchObject({ ...asked, accepted: true });
    expect((await dealNow()).valueCentimes).toBe(1_500_000n);
    await expect(send()).rejects.toThrow("answered already");

    // A win that is refused leaves the value as it was, and a figure other than the one they read is asked
    // about again.
    signedIn.id = ruth.id;
    const { moveDealAction } = await import("@/app/(crm)/deals/actions");
    const win = (quoteValue?: string) => moveDealAction({ dealId: ids.deal, toStageId: ids.won, quoteValue });
    expect(await win()).toMatchObject({ ok: false, quoteValue: { totalCentimes: "3040000" } });
    expect(await win("2990000 USD")).toMatchObject({ ok: false, quoteValue: { totalCentimes: "3040000" } });
    expect(await win("3040000 USD")).toMatchObject({ ok: false, error: expect.stringContaining("before marking the opportunity won") });
    expect(await dealNow()).toMatchObject({ valueCentimes: 1_500_000n, status: "open" });

    await db.transaction((tx) => value.takeQuoteValue(tx, ids.deal, question!, ruth.id));
    expect(await value.quoteValueOnWin(db, { dealId: ids.deal, toStageId: ids.won })).toBeNull();
    expect((await dealNow()).valueCentimes).toBe(3_040_000n);
  });
});
