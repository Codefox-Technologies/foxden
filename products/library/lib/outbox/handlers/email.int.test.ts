/**
 * The mail handler (./email.ts) against a stand-in for Resend on a local port: never a real one. A share's
 * mail carries a link that opens it, a code's mail a code that checks, each once (Resend's idempotency
 * key is the job's id); a mail whose reason has gone is not sent; a refusal is thrown, so the lane tries
 * again; and the sweep clears what is a day past its end.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { jobOutbox, pages, shareCodes, spaces, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { checkCode, requestCode } from "@/lib/outsiders/verify";
import { shareByToken } from "@/lib/shares/share";
import { visitLink } from "@/lib/shares/visit";
import { createShare, revokeShare } from "@/lib/shares/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import type { DeliveryKind } from "../jobs";
import { emailHandlers } from "./email";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

interface Received {
  headers: IncomingHttpHeaders;
  body: { from: string; to: string[]; subject: string; text: string; html: string };
}
const received: Received[] = [];
let failing = false;
let server: Server;
let apiUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/emails") return void res.writeHead(404).end();
      received.push({ headers: req.headers, body: JSON.parse(raw) });
      if (failing) return void res.writeHead(500, { "content-type": "application/json" }).end('{"message":"down"}');
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: `email_${received.length}` }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const db = () => getDb();
const handlers = () => emailHandlers({ apiUrl });
let editor: Awaited<ReturnType<typeof seedPerson>>;
let pageId: string;

beforeEach(async () => {
  received.length = 0;
  failing = false;
  const org = await seedOrg();
  editor = await seedPerson(org, { name: "Ada <b>Lovelace</b>" });
  const space = await seedSpace(org, { members: [[editor.id, "manage"]] });
  await db().update(spaces).set({ allowOutsideSharing: true }).where(eq(spaces.id, space.id));
  pageId = newId("pge");
  await db().insert(pages).values({ id: pageId, organisationId: org.id, spaceId: space.id, sortKey: "a0", kind: "doc", title: "Apex & <Partners> pack" });
  await db().insert(versions).values({ id: newId("ver"), organisationId: org.id, pageId, number: 1, markdown: "# Pack", authorIds: [editor.id], channel: "editor" });
});

/** Runs the queued job of this kind whose payload names `field: value`, as the lane would. */
async function deliver(kind: DeliveryKind, field: string, value: string): Promise<void> {
  const [job] = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, kind), sql`${jobOutbox.payload}->>${field} = ${value}`));
  if (!job) throw new Error(`no ${kind} job for ${value}`);
  await handlers().jobs[kind]!(job.payload as Record<string, unknown>, { db: db(), job: job as never, lastAttempt: false });
}

describe("mail through Resend", () => {
  it("sends a share's link to its address, once per job, with nothing a person typed as markup", async () => {
    const made = await createShare(db(), editor, pageId, { kind: "email", email: "board@apex.test", version: 1, expiresInDays: 7 });
    if (!made.ok) throw new Error(made.message);
    await deliver("library.deliver.email.share", "shareId", made.shareId);
    expect(received).toHaveLength(1);
    const [mail] = received;
    expect(mail!.headers.authorization).toBe("Bearer re_test_not_a_key");
    const [job] = await db().select({ id: jobOutbox.id }).from(jobOutbox).where(sql`${jobOutbox.payload}->>'shareId' = ${made.shareId}`);
    expect(mail!.headers["idempotency-key"]).toBe(job!.id);
    expect(mail!.body).toMatchObject({ from: "Library <library@example.test>", to: ["board@apex.test"] });
    expect(mail!.body.subject).toContain("Apex & <Partners> pack");
    expect(mail!.body.html).not.toContain("<Partners>");
    expect(mail!.body.html).not.toContain("<b>Lovelace</b>");
    const token = /\/r\/_s\/([A-Za-z0-9_-]{43})/.exec(mail!.body.text)![1]!;
    expect(mail!.body.html).toContain(`/r/_s/${token}`);
    expect((await shareByToken(db(), token))?.id).toBe(made.shareId);
    expect((await visitLink(db(), token, undefined)).step).toBe("verify");
  });

  it("does not send a share's mail once the share has stopped", async () => {
    const made = await createShare(db(), editor, pageId, { kind: "email", email: "late@apex.test", version: 1, expiresInDays: null });
    if (!made.ok) throw new Error(made.message);
    await revokeShare(db(), editor, made.shareId);
    await deliver("library.deliver.email.share", "shareId", made.shareId);
    expect(received).toEqual([]);
  });

  it("sends a code that checks, and none for a code already used", async () => {
    const made = await createShare(db(), editor, pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: true, label: null });
    if (!made.ok) throw new Error(made.message);
    const share = { id: made.shareId, organisationId: editor.organisationId };
    const address = `reader.${made.shareId.slice(4).toLowerCase()}@apex.test`;
    expect(await db().transaction((tx) => requestCode(tx, share, address))).toMatchObject({ ok: true });
    const [code] = await db().select({ id: shareCodes.id }).from(shareCodes).where(eq(shareCodes.shareId, made.shareId));
    await deliver("library.deliver.email.code", "codeId", code!.id);
    const sent = /\b(\d{6})\b/.exec(received[0]!.body.text)![1]!;
    expect(received[0]!.body.to).toEqual([address]);
    expect(received[0]!.body.text).toContain("10 minutes");
    expect(await checkCode(db(), share, address, sent)).toMatchObject({ ok: true });
    await deliver("library.deliver.email.code", "codeId", code!.id);
    expect(received).toHaveLength(1);
  });

  it("throws on Resend's refusal, so the lane tries again", async () => {
    failing = true;
    const made = await createShare(db(), editor, pageId, { kind: "email", email: "retry@apex.test", version: 1, expiresInDays: null });
    if (!made.ok) throw new Error(made.message);
    await expect(deliver("library.deliver.email.share", "shareId", made.shareId)).rejects.toThrow("resend answered 500");
  });

  it("sends Settings' test message, and sweeps codes a day past their end", async () => {
    await handlers().jobs["library.deliver.email.test"]!({ organisationId: editor.organisationId, to: editor.email }, { db: db(), job: { id: "job_test_mail" } as never, lastAttempt: false });
    expect(received[0]!.body).toMatchObject({ to: [editor.email], subject: "A test message from Vulpes Library" });

    const made = await createShare(db(), editor, pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: true, label: null });
    if (!made.ok) throw new Error(made.message);
    await db().transaction((tx) => requestCode(tx, { id: made.shareId, organisationId: editor.organisationId }, `old.${made.shareId.slice(4).toLowerCase()}@apex.test`));
    await db().update(shareCodes).set({ expiresAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(shareCodes.shareId, made.shareId));
    await handlers().periodic[0]!.run(db());
    expect(await db().select().from(shareCodes).where(eq(shareCodes.shareId, made.shareId))).toEqual([]);
  });
});
