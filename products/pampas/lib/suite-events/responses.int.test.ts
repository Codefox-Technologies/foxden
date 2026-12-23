import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ current: null as { origin: string; secret: string } | null }));
vi.mock("./config", () => ({ suiteEventsConfig: () => config.current }));

import { validateSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { acceptResponseAsOperator } from "@/lib/responses/admin";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { resetDb } from "@/lib/test/db";
import contact from "../../templates/contact.json";
import { announceResponse, responseSubmittedEventId } from "./responses";

const CONNECTED = { origin: "https://admin.suite.test", secret: "s".repeat(40) };
// The space keeps the name from ever turning up inside a random id.
const good = { name: "Ada Byron", email: "ada@example.com", reason: "question", message: "a private message" };
const owner = { type: "user", id: "usr_owner" } as const;

async function published(name = "Contact"): Promise<string> {
  const { formId } = await importDefinition(contact, { key: "contact", name, dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}

async function submit(opts: { hp?: string; test?: boolean } = {}): Promise<string> {
  const d = await createDraft({ formKey: "contact", hidden: {}, utm: {}, forceTestMode: opts.test });
  if ("error" in d) throw new Error(d.error);
  // Past the minimum fill time, so a clean submit is not flagged.
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: good, hp: opts.hp }, { nowDate: "2026-12-21" });
  if (!r.ok) throw new Error(r.code);
  // A second submit of the same draft answers "already submitted" and must tell the suite nothing more.
  expect(await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-12-21" })).toMatchObject({ ok: true, alreadySubmitted: true });
  return r.responseId;
}

const outbox = () => db.select().from(suiteEventOutbox);

beforeEach(async () => {
  config.current = CONNECTED;
  await resetDb();
});

describe("pampas.response.submitted", () => {
  it("a submitted response is told once: its form, its id, when, and the address of its page", async () => {
    const formId = await published();
    const responseId = await submit();
    const rows = await outbox();
    expect(rows).toHaveLength(1);
    const event = rows[0].event;
    expect(rows[0].id).toBe(responseSubmittedEventId(responseId));
    expect(validateSuiteEvent(event)).toMatchObject({ ok: true });
    expect(event).toMatchObject({ type: "pampas.response.submitted", product: "pampas", subject: { formId, responseId } });
    const [stored] = await sql`SELECT submitted_at FROM responses WHERE id = ${responseId}`;
    expect(event.data).toEqual({ formName: "Contact", submittedAt: new Date(stored.submitted_at).toISOString(), url: `${env().BASE_URL}/forms/${formId}/responses/${responseId}` });
    // Announcing it again (a replay) writes nothing more.
    await announceResponse(db, responseId);
    expect(await outbox()).toHaveLength(1);
  });

  it("carries no answer and nothing about who answered", async () => {
    await published();
    await submit();
    const said = JSON.stringify((await outbox())[0].event);
    for (const secret of [good.name, good.email, good.message]) expect(said).not.toContain(secret);
  });

  it("writes nothing while Pampas runs alone, and the submit goes through as before", async () => {
    config.current = null;
    await published();
    const responseId = await submit();
    expect(responseId).toMatch(/^rsp_/);
    expect(await outbox()).toHaveLength(0);
  });

  it("a response held as suspected spam is told when it is accepted, once, never while it is held", async () => {
    const formId = await published();
    const held = await submit({ hp: "gotcha" });
    expect(await outbox()).toHaveLength(0);
    // Announcing a held response by hand is refused too: the rule is in the announce, not only in its callers.
    await announceResponse(db, held);
    expect(await outbox()).toHaveLength(0);

    expect(await acceptResponseAsOperator(formId, held, owner)).toMatchObject({ ok: true });
    const rows = await outbox();
    expect(rows.map((row) => row.event.subject)).toEqual([{ formId, responseId: held }]);
    expect(await acceptResponseAsOperator(formId, held, owner)).toEqual({ ok: false, code: "not_flagged" });
    expect(await outbox()).toHaveLength(1);
  });

  it("a test response is never told: an event starts work in other products, and a preview must not", async () => {
    await published();
    await submit({ test: true });
    expect(await outbox()).toHaveLength(0);
  });
});
