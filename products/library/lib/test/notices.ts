/**
 * Helpers for the notices' integration tests: a stand-in for Resend that records
 * every mail, a small organisation to tell things to, and the notice lane run for one page's (or share's)
 * jobs only, as the extractor's lane would run them, so a test never meets another test's events.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobOutbox, pages, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { emailHandlers } from "@/lib/outbox/handlers/email";
import * as notices from "@/lib/outbox/handlers/notices";
import type { JobRow } from "@codefox/shared/jobs/outbox.ts";
import { seedOrg, seedPerson, seedSpace } from "./shell-factories";

export interface Sent {
  to: string[];
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
  idempotency: string | undefined;
}

/** A stand-in for Resend on a local port: every mail it is sent, never a real one. */
export async function fakeResend(): Promise<{ url: string; sent: Sent[]; close: () => Promise<void> }> {
  const sent: Sent[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      sent.push({ ...(JSON.parse(raw) as Omit<Sent, "idempotency">), idempotency: req.headers["idempotency-key"] as string | undefined });
      res.writeHead(200, { "content-type": "application/json" }).end('{"id":"email_1"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, sent, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Ada manages a space, Bea edits in it, Cal reads it, Dan is in the organisation but not the space. */
export async function noticeWorld(opts: { title?: string } = {}) {
  const org = await seedOrg();
  const ada = await seedPerson(org, { name: "Ada", role: "admin" });
  const bea = await seedPerson(org, { name: "Bea" });
  const cal = await seedPerson(org, { name: "Cal" });
  const dan = await seedPerson(org, { name: "Dan" });
  const space = await seedSpace(org, { name: "Sales", visibility: "private", members: [[ada.id, "manage"], [bea.id, "edit"], [cal.id, "read"]] });
  const page = await seedDoc(org.id, space.id, opts.title ?? "Q4 pricing plan", ada.id);
  return { org, ada, bea, cal, dan, space, pageId: page };
}

export async function seedDoc(organisationId: string, spaceId: string, title: string, authorId: string, parentId: string | null = null): Promise<string> {
  const id = newId("pge");
  await getDb().insert(pages).values({ id, organisationId, spaceId, parentId, sortKey: `a${Math.random().toString(36).slice(2, 8)}`, kind: "doc", title });
  await getDb().insert(versions).values({ id: newId("ver"), organisationId, pageId: id, number: 1, markdown: "", authorIds: [authorId], channel: "import" });
  return id;
}

const lane = notices.jobs as Record<string, (p: Record<string, unknown>, ctx: never) => Promise<void>>;

/**
 * Runs the notice lane's jobs about these pages or shares (and only those) until none waits: the write
 * path's events and `library.deliver.notice.*`, each through its handler, then marked done.
 */
export async function runNoticeLane(about: { pageIds?: string[]; shareIds?: string[] }): Promise<number> {
  let ran = 0;
  for (;;) {
    const filters = [
      ...(about.pageIds?.length ? [sql`${jobOutbox.payload}->>'pageId' = ANY(${sql.param(about.pageIds)}::text[])`] : []),
      ...(about.shareIds?.length ? [sql`${jobOutbox.payload}->>'shareId' = ANY(${sql.param(about.shareIds)}::text[])`] : []),
    ];
    if (!filters.length) return ran;
    const jobs = await getDb()
      .select()
      .from(jobOutbox)
      .where(and(inArray(jobOutbox.kind, Object.keys(lane)), inArray(jobOutbox.status, ["pending", "failed"]), sql`(${sql.join(filters, sql` OR `)})`))
      .orderBy(jobOutbox.createdAt);
    if (!jobs.length) return ran;
    for (const job of jobs) {
      await lane[job.kind]!(job.payload as Record<string, unknown>, { db: getDb(), job: { ...job, attempts: 1 } as unknown as JobRow, lastAttempt: false } as never);
      await getDb().update(jobOutbox).set({ status: "done", doneAt: new Date() }).where(eq(jobOutbox.id, job.id));
      ran++;
    }
  }
}

/** Sends one person's waiting mail (a notice at once, or a digest) to the stand-in, as the lane would. */
export async function sendMailFor(userId: string, apiUrl: string, attempts = 1): Promise<number> {
  const handlers = emailHandlers({ apiUrl }).jobs as Record<string, (p: Record<string, unknown>, ctx: never) => Promise<void>>;
  const jobs = await getDb()
    .select()
    .from(jobOutbox)
    .where(and(inArray(jobOutbox.kind, ["library.deliver.email.notice", "library.deliver.email.digest"]), inArray(jobOutbox.status, ["pending", "failed"]), sql`${jobOutbox.payload}->>'userId' = ${userId}`));
  for (const job of jobs) {
    await handlers[job.kind]!(job.payload as Record<string, unknown>, { db: getDb(), job: { ...job, attempts } as unknown as JobRow, lastAttempt: false } as never);
    await getDb().update(jobOutbox).set({ status: "done", doneAt: new Date() }).where(eq(jobOutbox.id, job.id));
  }
  return jobs.length;
}

/** The mail jobs waiting for a person, of one kind. */
export const mailJobs = (userId: string, kind = "library.deliver.email.notice") =>
  getDb().select().from(jobOutbox).where(and(eq(jobOutbox.kind, kind), sql`${jobOutbox.payload}->>'userId' = ${userId}`));
