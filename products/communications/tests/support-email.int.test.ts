import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lintEmail } from "@codefox/shared/email/lint";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";
import { sql } from "drizzle-orm";
import { dkimSign } from "mailauth/lib/dkim/sign.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { returnToAgent } from "@/lib/ai/agent";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { conn, inbox } from "@/lib/domain/notifications";
import { getConversation, getStaffAttachment, listConversations, sendStaffMessage, updateConversation } from "@/lib/domain/staff";
import { processReplyEmails } from "@/lib/email/reply-notifications";
import type { EmailMessage } from "@/lib/email/transport";
import { addLeadInFennec, fennecViewFor } from "@/lib/fennec";
import { supportForFennec } from "@/lib/fennec-support";
import { acceptMail, processMail, sweepMail } from "@/lib/mailbox/inbound";
import { processEmailReplies, type ReplySender } from "@/lib/mailbox/reply";
import { getObject } from "@/lib/storage";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/** Mail sent to an inbox's address is a conversation, and a person's reply is an email in the same thread. */
const SIGNING_KEY = "mailgun-signing-key-0123456789abcdef";
const PRIYA = "priya@quillbrook.example";
const storage = mkdtempSync(path.join(tmpdir(), "culpeo-mail-"));
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
let db: Database;
let close: () => Promise<void>;
let ada: StaffUser;
let dnsDown = false;

beforeAll(async () => {
  Object.assign(process.env, {
    APP_SECRET: "a-communications-test-secret-long-enough", DATABASE_URL: TEST_DATABASE_URL, BASE_URL: "https://chat.example.test", ORG_NAME: "Example team",
    STORAGE_DIR: storage, COMMUNICATIONS_INBOUND_EMAIL_DOMAIN: "in.example.test", COMMUNICATIONS_MAILGUN_SIGNING_KEY: SIGNING_KEY,
    COMMUNICATIONS_RESEND_API_KEY: "re_test", COMMUNICATIONS_EMAIL_FROM: "support@example.test",
    CULPEO_FENNEC_SECRET: "culpeo-fennec-pair-secret-0123456789abcdef", FENNEC_ORIGIN: "https://crm.test.invalid",
  });
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());
beforeEach(async () => {
  await resetTestDatabase();
  dnsDown = false;
  ada = await provisionUser(db, { email: "ada@example.test", password: "member-password-12", name: "Ada", role: "member" });
});

/** The key of quillbrook.example, and nobody else's. */
const resolver = async (name: string) => {
  if (dnsDown) throw Object.assign(new Error("queryTxt ETIMEOUT"), { code: "ETIMEOUT" });
  if (name === "s1._domainkey.quillbrook.example" || name === "s1._domainkey.attacker.example") return [[`v=DKIM1; k=rsa; p=${publicKey.toString("base64")}`]];
  throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
};

type Draft = { from?: string; subject?: string; id?: string; text?: string; headers?: string[]; signedBy?: string | null; attach?: string; bodyLength?: number; prefix?: string };
async function mime({ from = `Priya Nand <${PRIYA}>`, subject = "Where is my order?", id = `${randomUUID()}@quillbrook.example`, text = "Hello, it has not arrived.", headers = [], signedBy = "quillbrook.example", attach, bodyLength, prefix = "" }: Draft = {}): Promise<string> {
  const head = [`From: ${from}`, "To: support@example.test", `Subject: ${subject}`, `Message-ID: <${id}>`, "Date: Wed, 23 Dec 2026 09:00:00 +0000", "MIME-Version: 1.0", ...headers.filter((h) => !h.startsWith("Content-Type"))];
  const type = headers.find((h) => h.startsWith("Content-Type")) ?? "Content-Type: text/plain; charset=utf-8";
  const raw = attach === undefined
    ? [...head, type, "", text, ""].join("\r\n")
    : [...head, 'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", "Content-Type: text/plain; charset=utf-8", "", text, "--b1",
        'Content-Type: text/html; name="invoice.html"', 'Content-Disposition: attachment; filename="invoice.html"', "Content-Transfer-Encoding: base64", "", Buffer.from(attach).toString("base64"), "--b1--", ""].join("\r\n");
  if (!signedBy) return raw;
  const signed = await dkimSign(raw, { signatureData: [{ signingDomain: signedBy, selector: "s1", privateKey, algorithm: "rsa-sha256", canonicalization: "relaxed/relaxed", ...(bodyLength === undefined ? {} : { maxBodyLength: bodyLength }) }] });
  return prefix + signed.signatures + raw;
}

function post(body: string, over: { recipient?: string; token?: string; key?: string; at?: number; field?: string } = {}): Promise<Response> {
  const token = over.token ?? randomUUID();
  const timestamp = String(Math.floor((over.at ?? Date.now()) / 1000));
  const form = new FormData();
  form.set("recipient", over.recipient ?? "general@in.example.test");
  form.set("timestamp", timestamp);
  form.set("token", token);
  form.set("signature", createHmac("sha256", over.key ?? SIGNING_KEY).update(timestamp + token).digest("hex"));
  form.set(over.field ?? "body-mime", body);
  return acceptMail(db, new Request("https://chat.example.test/api/email/inbound/mailgun/mime", { method: "POST", body: form }));
}
const receive = async (draft?: Draft) => {
  expect((await post(await mime(draft))).status).toBe(200);
  await processMail(db, { resolver });
};
const conversations = async () => (await listConversations(db, ada, {})).items;
const bell = async () => (await inbox.list(conn(db), ada.id)).map((n) => n.title);
const reply = async (id: string, body: string, actor = ada) => sendStaffMessage(db, actor, id, { body, kind: "outgoing", requestId: randomUUID(), expectedVersion: (await getConversation(db, actor, id)).version });
const outcome = async () => (await db.execute(sql`select state, outcome from email_inbound order by received_at desc limit 1`))[0];

describe("a mail to the support address", () => {
  it("is a waiting conversation that people answer, and nobody else is told", async () => {
    await receive();
    const [one] = await conversations();
    expect(one).toMatchObject({ contactName: "Priya Nand", contactEmail: PRIYA, subject: "Where is my order?", preview: "Hello, it has not arrived.", channel: "email", handledBy: "people", status: "open" });
    expect(one!.waitingSince).not.toBeNull();
    expect(await bell()).toEqual(["Priya Nand started a conversation"]);
    // The mail itself is gone once it is read.
    expect(readdirSync(storage, { recursive: true }).filter((name) => String(name).includes("inbound-email/"))).toEqual([]);
  });

  it("is refused with a wrong signature, an old one, a token already used, or an address no inbox has", async () => {
    const body = await mime();
    expect((await post(body, { key: "another-key" })).status).toBe(403);
    expect((await post(body, { at: Date.now() - 10 * 60_000 })).status).toBe(403);
    expect((await post(body, { recipient: "nobody@in.example.test" })).status).toBe(406);
    expect((await post(body, { recipient: "general@elsewhere.test" })).status).toBe(406);
    expect((await post(body, { field: "body-plain" })).status).toBe(406);
    expect((await post(body, { token: "one-token" })).status).toBe(200);
    // The signature covers neither the body nor the recipient: the same signed pair with other words must not get in.
    expect((await post(await mime({ text: "Forged" }), { token: "one-token" })).status).toBe(406);
    expect(await db.execute(sql`select 1 from email_inbound`)).toHaveLength(1);
  });

  it("outlasts a file store that is down for hours, and after a day a conversation says a mail came", async () => {
    expect((await post(await mime())).status).toBe(200);
    const [{ id }] = (await db.execute(sql`select id from email_inbound`)) as unknown as [{ id: string }];
    const kept = readdirSync(storage, { recursive: true }).map(String).find((name) => name.endsWith(id))!;
    const away = path.join(storage, "away");
    renameSync(path.join(storage, kept), away);
    const due = () => db.execute(sql`update email_inbound set next_attempt_at = now()`);
    for (let n = 0; n < 8; n++) { await processMail(db, { resolver }); await due(); }
    expect(await outcome()).toEqual({ state: "pending", outcome: "not_filed" });
    expect(await conversations()).toEqual([]);
    renameSync(away, path.join(storage, kept));
    await processMail(db, { resolver });
    expect(await conversations()).toMatchObject([{ subject: "Where is my order?" }]);

    expect((await post(await mime({ subject: "Second" }))).status).toBe(200);
    await db.execute(sql`update email_inbound set received_at = now() - interval '25 hours' where state = 'pending'`);
    const [second] = (await db.execute(sql`select id from email_inbound where state = 'pending'`)) as unknown as [{ id: string }];
    rmSync(path.join(storage, readdirSync(storage, { recursive: true }).map(String).find((name) => name.endsWith(second.id))!));
    await processMail(db, { resolver });
    expect((await conversations()).map((one) => one.subject)).toContain("An email that could not be read");
    expect(await bell()).toContain("Unknown sender started a conversation");
  });

  it("answers nothing while email is off", async () => {
    delete process.env.COMMUNICATIONS_MAILGUN_SIGNING_KEY;
    expect((await post(await mime())).status).toBe(404);
    process.env.COMMUNICATIONS_MAILGUN_SIGNING_KEY = SIGNING_KEY;
  });

  it("lands once however often it comes, and joins its thread by what it answers", async () => {
    await receive({ id: "first@quillbrook.example" });
    await receive({ id: "first@quillbrook.example" });
    expect(await outcome()).toEqual({ state: "ignored", outcome: "already_applied" });
    await receive({ headers: ["References: <something@else> <first@quillbrook.example>"], text: "Any news?\n\nOn Wed, 23 Dec 2026 at 09:12, Ada wrote:\n> We are looking.\n> \n> Ada" });
    await receive({ subject: "Something else" });
    const all = await conversations();
    expect(all).toHaveLength(2);
    const thread = all.find((one) => one.subject === "Where is my order?")!;
    expect((await getConversation(db, ada, thread.id)).messages.map((m) => m.body)).toEqual(["Hello, it has not arrived.", "Any news?"]);
  });

  it.each([
    ["Hi Ada,\nplease cancel order 1234.\nOn Wed, 23 Dec 2026 at 09:12, Ada wrote:\n> Hello", "Hi Ada,\nplease cancel order 1234."],
    ["Yes please\n\nOn Wed, 23 Dec 2026 at 09:12, Ada from the support team\n<support@example.test> wrote:\n\n> Shall we?\n", "Yes please"],
    ["Hi Ada,\nI want a refund.\nThe page shows this:\n> error 500", "Hi Ada,\nI want a refund.\nThe page shows this:\n> error 500"],
    ["Hi\nOn order 1234 I was refused a refund.\nYour colleague wrote:\n> No refunds.", "Hi\nOn order 1234 I was refused a refund.\nYour colleague wrote:\n> No refunds."],
    ["Hallo,\nja bitte\nAm 23.12.2026 um 09:12 schrieb Ada:\n> Sollen wir?", "Hallo,\nja bitte"],
  ])("trims a quoted reply and never the customer's own words: %j", async (text, kept) => {
    await receive({ id: "a@quillbrook.example" });
    await receive({ headers: ["In-Reply-To: <a@quillbrook.example>"], text });
    expect((await conversations())[0]!.preview).toBe(kept);
  });

  it("answers the person behind a group or a contact form, and never loses a mail that names nobody", async () => {
    await receive({ from: '"\'Priya Nand\' via Support" <support@example.test>', headers: [`Reply-To: Priya Nand <${PRIYA}>`], signedBy: null });
    const [one] = await conversations();
    expect(one).toMatchObject({ contactName: "Priya Nand", contactEmail: PRIYA });
    await receive({ from: "undisclosed", signedBy: null, text: "Who am I?" });
    const nameless = (await conversations()).find((c) => c.preview === "Who am I?")!;
    expect(nameless).toMatchObject({ contactName: "Unknown sender", contactEmail: null });
    await expect(reply(nameless.id, "Hello")).rejects.toMatchObject({ code: "email_no_address" });
  });

  it("answers the customer, not the group a mail came through", async () => {
    await receive({ headers: ["Reply-To: support@example.test"] });
    await receive({ from: "Bo Lind <bo@quillbrook.example>", headers: ["Reply-To: support@example.test"] });
    await receive({ from: '"\'Cy\' via Support" <support@example.test>', headers: ["Reply-To: support@example.test", "X-Original-From: Cy Ode <cy@strict.example>"], signedBy: null });
    expect((await conversations()).map((one) => one.contactEmail).sort()).toEqual(["bo@quillbrook.example", "cy@strict.example", PRIYA]);
  });

  it("reaches every inbox it was sent to", async () => {
    await db.execute(sql`insert into inboxes (id, name, slug) values (${randomUUID()}, 'Sales', 'sales')`);
    expect((await post(await mime(), { recipient: "general@in.example.test, sales@in.example.test" })).status).toBe(200);
    await processMail(db, { resolver });
    expect(await db.execute(sql`select 1 from conversations`)).toHaveLength(2);
  });

  it("does not hold the app up over a huge HTML mail: the page is a file", async () => {
    const started = Date.now();
    await receive({ headers: ["Content-Type: text/html"], signedBy: null, text: `<table>${"<tr><td>a</td></tr>".repeat(200_000)}` });
    expect(Date.now() - started).toBeLessThan(5_000);
    const [one] = await conversations();
    expect(one!.preview).toBe("(The message is in message.html.)");
    expect((await getConversation(db, ada, one!.id)).messages[0]!.attachments).toMatchObject([{ filename: "message.html", contentType: "application/octet-stream" }]);
  });

  it("counts every HTML part of a mail, and keeps the page beside a short text part", async () => {
    const part = `--b\r\nContent-Type: text/html\r\n\r\n<table>${"<tr><td>a</td></tr>".repeat(10_000)}\r\n`;
    const started = Date.now();
    await receive({ headers: ['Content-Type: multipart/mixed; boundary="b"'], signedBy: null, attach: undefined, text: `--b\r\nContent-Type: text/plain\r\n\r\nSent from my phone\r\n${part.repeat(20)}--b--` });
    expect(Date.now() - started).toBeLessThan(5_000);
    const [one] = await conversations();
    const [message] = (await getConversation(db, ada, one!.id)).messages;
    expect(message!.body).toContain("Sent from my phone");
    expect(message!.attachments.map((file) => file.filename)).toEqual(["message.html"]);
  });

  it("keeps an answer written between the quoted lines", async () => {
    await receive({ id: "a@quillbrook.example" });
    await receive({ headers: ["In-Reply-To: <a@quillbrook.example>"], text: "> Which size?\nLarge\n> Which colour?\nBlue" });
    expect((await conversations())[0]!.preview).toBe("> Which size?\nLarge\n> Which colour?\nBlue");
  });

  it("reopens a resolved conversation", async () => {
    await receive({ id: "a@quillbrook.example" });
    const [one] = await conversations();
    await updateConversation(db, ada, one!.id, { status: "resolved", expectedVersion: one!.version });
    await receive({ headers: ["In-Reply-To: <a@quillbrook.example>"], text: "Still broken" });
    expect(await conversations()).toMatchObject([{ id: one!.id, status: "open", preview: "Still broken" }]);
  });

  it("keeps its files, and one that is not an image is only ever saved", async () => {
    await receive({ attach: "<script>alert(1)</script>" });
    const [one] = await conversations();
    const [file] = (await getConversation(db, ada, one!.id)).messages[0]!.attachments;
    expect(file).toMatchObject({ contentType: "application/octet-stream", filename: "invoice.html" });
    const { storageKey } = await getStaffAttachment(db, ada, file!.id);
    expect((await getObject(storageKey)).toString()).toBe("<script>alert(1)</script>");
  });

  it("keeps a long mail whole", async () => {
    await receive({ text: "word ".repeat(4000) });
    const [one] = await conversations();
    const [message] = (await getConversation(db, ada, one!.id)).messages;
    expect(message!.body.length).toBeLessThanOrEqual(10_000);
    expect(message!.attachments).toMatchObject([{ filename: "whole-message.txt" }]);
  });
});

describe("who sent it", () => {
  const card = async (id: string) => fennecViewFor(db, ada, id, { fetchImpl: (async () => Response.json({ matches: [] }, { headers: { [SUITE_DOOR_HEADER]: "1" } })) as typeof fetch });

  it("shows the customer card only when the sender's own domain signed the whole mail", async () => {
    await receive();
    const [one] = await conversations();
    expect(await card(one!.id)).toMatchObject({ state: "known", unverified: false });
    expect((await supportForFennec(db, ada.email, [PRIYA])).conversations).toHaveLength(1);
  });

  it.each([
    ["with no signature", { signedBy: null }],
    ["signed by another domain, with the provider's own pass written in by the sender", { signedBy: "attacker.example", headers: ["X-Mailgun-Dkim-Check-Result: Pass", "X-Mailgun-Spf: Pass"] }],
    ["signed only over the start of the body", { bodyLength: 5 }],
    ["with a second From line", { prefix: "From: someone@attacker.example\r\n" }],
    ["really signed by them, with another subject written on top", { prefix: "Subject: Refund to a new account\r\n" }],
    ["really signed by them, with an answer address somebody else put in", { prefix: "Reply-To: thief@attacker.example\r\n" }],
  ] as const)("never opens a customer's card or their conversation to a mail %s", async (_name, draft) => {
    await receive({ id: "real@quillbrook.example" });
    await receive({ ...draft, headers: [...("headers" in draft ? draft.headers : []), "In-Reply-To: <real@quillbrook.example>"], text: "Send the refund to this account" } as Draft);
    const all = await conversations();
    const forged = all.find((one) => one.preview === "Send the refund to this account");
    const real = all.find((one) => one.preview === "Hello, it has not arrived.")!;
    expect((await getConversation(db, ada, real.id)).messages).toHaveLength(1);
    expect(await card(forged!.id)).toEqual({ state: "unchecked" });
    await expect(addLeadInFennec(db, ada, forged!.id)).rejects.toMatchObject({ code: "fennec_sender_unchecked" });
    expect((await supportForFennec(db, ada.email, [PRIYA])).conversations.map((c) => c.id)).toEqual([real.id]);
    // Nor is the person who looks after that customer told that they wrote.
    expect((await db.execute(sql`select conversation_id from owner_lookups`)).map((row) => row.conversation_id)).toEqual([real.id]);
  });

  it("lets the real mail in when a forged one used its id first", async () => {
    await receive({ id: "known@quillbrook.example", signedBy: null, text: "Forged" });
    await receive({ id: "known@quillbrook.example" });
    expect((await conversations()).map((one) => one.preview).sort()).toEqual(["Forged", "Hello, it has not arrived."]);
  });

  it("waits while the sender's key cannot be looked up, and lets it in unchecked in the end", async () => {
    dnsDown = true;
    await receive();
    expect(await conversations()).toEqual([]);
    expect(await outcome()).toEqual({ state: "pending", outcome: "lookup_failed" });
    for (let i = 0; i < 4; i++) {
      await db.execute(sql`update email_inbound set next_attempt_at = now()`);
      await processMail(db, { resolver });
    }
    const [one] = await conversations();
    expect(await card(one!.id)).toEqual({ state: "unchecked" });
  });
});

describe("a machine's mail", () => {
  it("is kept and never answered: no notice, nobody waiting, a reply refused", async () => {
    await receive({ headers: ["Auto-Submitted: auto-replied"], subject: "Out of office" });
    const [one] = await conversations();
    expect(one!.waitingSince).toBeNull();
    expect(await bell()).toEqual([]);
    await expect(reply(one!.id, "Thanks")).rejects.toMatchObject({ code: "email_automatic" });
    expect(await db.execute(sql`select 1 from email_deliveries`)).toHaveLength(0);
  });

  it("does not reopen the conversation it answers, whose person can still be written to", async () => {
    await receive({ id: "a@quillbrook.example" });
    const [one] = await conversations();
    await updateConversation(db, ada, one!.id, { status: "resolved", expectedVersion: one!.version });
    await receive({ headers: ["In-Reply-To: <a@quillbrook.example>", "Precedence: auto_reply"], text: "I am away" });
    expect(await conversations()).toMatchObject([{ status: "resolved", preview: "Hello, it has not arrived." }]);
    await reply(one!.id, "One more thing");
    expect(await db.execute(sql`select 1 from email_deliveries`)).toHaveLength(1);
  });

  it("is not a customer who writes to a group address", async () => {
    await receive({ headers: ["List-Id: <support.example.test>", "Precedence: list", "List-Unsubscribe: <mailto:leave@example.test>"] });
    expect(await bell()).toEqual(["Priya Nand started a conversation"]);
  });

  it("is dropped when it is our own reply come back, and only then", async () => {
    await receive({ id: `reply.${randomUUID()}@in.example.test`, signedBy: null });
    expect(await outcome()).toEqual({ state: "ignored", outcome: "own_mail" });
    expect(await conversations()).toEqual([]);
  });
});

describe("the reply", () => {
  const out: Array<EmailMessage & { key: string }> = [];
  const send: ReplySender = async (message, _name, options) => void out.push({ ...message, key: options.idempotencyKey });
  beforeEach(() => void (out.length = 0));

  it("leaves as an email in the customer's thread, and their answer comes back to it", async () => {
    await receive({ id: "a@quillbrook.example" });
    const [one] = await conversations();
    await reply(one!.id, "It leaves today.\n\nSorry for the wait.");
    await processEmailReplies(db, send);
    await processEmailReplies(db, send);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ to: PRIYA, subject: "Re: Where is my order?", replyTo: "general@in.example.test", headers: { "In-Reply-To": "<a@quillbrook.example>", References: "<a@quillbrook.example>" } });
    expect(out[0]!.text).toContain("It leaves today.");
    // "Re:" is true here: it answers their mail.
    expect(lintEmail(out[0]!).map((issue) => issue.rule)).toEqual(["subject.fake-reply"]);
    // Nothing else mails them about it.
    await db.execute(sql`update messages set created_at = created_at - interval '1 hour'`);
    expect(await processReplyEmails(db, async () => undefined)).toBe(0);

    const ownId = out[0]!.headers!["Message-ID"]!;
    await receive({ headers: [`In-Reply-To: ${ownId}`], text: "Thank you" });
    expect(await conversations()).toMatchObject([{ id: one!.id, preview: "Thank you" }]);
  });

  it("is a person's: an agent is refused, a note stays inside, and the agent cannot be given the conversation", async () => {
    await receive();
    const [one] = await conversations();
    const robot = await provisionUser(db, { email: "robot@example.test", password: "member-password-12", name: "Robot", role: "member" });
    await db.execute(sql`update users set kind = 'agent' where id = ${robot.id}`);
    await expect(reply(one!.id, "Hello from a machine", robot)).rejects.toMatchObject({ code: "email_needs_a_person" });
    await sendStaffMessage(db, ada, one!.id, { body: "Check the courier", kind: "note", requestId: randomUUID(), expectedVersion: one!.version });
    await expect(returnToAgent(db, ada, one!.id, one!.version + 1)).rejects.toMatchObject({ code: "email_needs_a_person" });
    await processEmailReplies(db, send);
    expect(out).toEqual([]);
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(0);
  });

  it("is refused before it is written on a server that cannot send mail", async () => {
    await receive();
    const [one] = await conversations();
    delete process.env.COMMUNICATIONS_RESEND_API_KEY;
    await expect(reply(one!.id, "Hello")).rejects.toMatchObject({ code: "email_unconfigured" });
    process.env.COMMUNICATIONS_RESEND_API_KEY = "re_test";
    expect((await getConversation(db, ada, one!.id)).messages).toHaveLength(1);
  });

  it("counts as sent when the mail service says it already took it", async () => {
    await receive();
    const [one] = await conversations();
    await reply(one!.id, "Hello");
    await processEmailReplies(db, async () => { throw new Error("email_rejected_409"); });
    expect(await db.execute(sql`select state from email_deliveries`)).toMatchObject([{ state: "sent" }]);
  });

  it("is tried again after an outage under the same key, and one that is refused says so where people look", async () => {
    await receive({ id: "first@quillbrook.example" });
    const [one] = await conversations();
    await reply(one!.id, "First");
    await reply(one!.id, "Second");
    const keys: string[] = [];
    const tries: EmailMessage[] = [];
    const failing = (code: string): ReplySender => async (message, _name, options) => { tries.push(message); keys.push(options.idempotencyKey); throw new Error(code); };
    await processEmailReplies(db, failing("email_rejected_503"));
    // The second waits behind the first, so they arrive in the order they were written.
    expect(keys).toHaveLength(1);
    // What the customer writes meanwhile does not change the mail that is tried again: the service refuses one key for two.
    await receive({ headers: ["In-Reply-To: <first@quillbrook.example>"], text: "Hello?" });
    await db.execute(sql`update email_deliveries set next_attempt_at = now()`);
    await processEmailReplies(db, failing("email_rejected_422"), 1);
    expect(keys[1]).toBe(keys[0]);
    expect(tries[1]).toEqual(tries[0]);
    const after = await getConversation(db, ada, one!.id);
    expect(after.messages.at(-1)).toMatchObject({ kind: "note", authorName: "Culpeo" });
    expect(after.waitingSince).not.toBeNull();
    await processEmailReplies(db, send);
    expect(out.map((mail) => mail.text!.includes("Second"))).toEqual([true]);
  });
});

it("forgets a settled mail after thirty days", async () => {
  await receive();
  expect(await sweepMail(db)).toBe(0);
  await db.execute(sql`update email_inbound set processed_at = now() - interval '31 days'`);
  expect(await sweepMail(db)).toBe(1);
  expect(await conversations()).toHaveLength(1);
});

it("reads a mail with a very long line as quickly as any other", async () => {
  const started = performance.now();
  await receive({ id: "long@quillbrook.example", headers: ["In-Reply-To: <x@quillbrook.example>"], text: `on ${"2020 ".repeat(40_000)}.\r\nPriya wrote:\r\n> q` });
  await receive({ from: "Support <support@example.test>", signedBy: null, headers: [`X-Original-From: ${"a".repeat(60_000)}`] });
  expect(performance.now() - started).toBeLessThan(3_000);
  expect(await conversations()).toHaveLength(2);
});
