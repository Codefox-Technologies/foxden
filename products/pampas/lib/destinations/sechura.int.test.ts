import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import {
  pampasRecordRequestSchema, sechuraMakeFormRequestSchema,
  type PampasRecordRequest,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { boardRead, recordMake } from "@codefox/shared/suite/sechura-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";

const SECRET = "pampas-sechura-secret-0123456789abcdef01";
vi.hoisted(() => {
  process.env.PAMPAS_SECHURA_SECRET = "pampas-sechura-secret-0123456789abcdef01";
  process.env.SECHURA_ORIGIN = "https://work.example.test";
});

import { db, sql } from "@/lib/db/client";
import { deliveries, destinations, files, forms, users } from "@/lib/db/schema";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { formsOfBoard, makeBoardForm } from "@/lib/sechura/doors";
import { putObject } from "@/lib/storage";
import { resetDb } from "@/lib/test/db";
import { GET as fileRoute } from "@/app/api/integrations/sechura/files/[fileId]/route";
import { runDelivery } from "./deliver";
import { createDestination, updateDestination } from "./service";

/**
 * A form that fills a Sechura board: only a signed-in person connects a board, Sechura is asked as that person and
 * its no is final, every record is asked for in their name, what Sechura refuses for good is not sent again, and a
 * response's file leaves this server only for a form that has the destination. Sechura is stood in for by its real door.
 */
const FIXTURES = JSON.parse(readFileSync(new URL("../../packages/shared/src/contracts/fixtures/pampas-sechura.json", import.meta.url), "utf8")) as {
  boardResponse: { board: { id: string }; fields: unknown[] }; recordRequest: PampasRecordRequest; recordResponse: unknown; makeFormRequest: unknown;
};
const BOARD = FIXTURES.boardResponse.board.id;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ruth = { type: "user", id: "usr_ruth" } as const;
const sam = { type: "user", id: "usr_sam" } as const;

let boards: unknown[] = [];
let records: PampasRecordRequest[] = [];
let record: () => Response;
/** Sechura: Ruth may add records to the board, nobody else can see it. */
function sechura() {
  boards = [];
  records = [];
  record = () => Response.json(FIXTURES.recordResponse);
  vi.stubGlobal("fetch", standInDoor("sechura", SECRET, [
    answers(boardRead, (ask) => {
      boards.push(ask);
      return (ask.viewerEmail === "ruth@lindenmoor.example" && ask.boardId === BOARD ? FIXTURES.boardResponse : { state: "gone" }) as never;
    }),
    answers(recordMake, (ask) => (records.push(ask), record() as never)),
  ]));
}

const FORM = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Your name", pageId: "p1", required: true },
    { id: "contact_email", key: "contact_email", type: "email", label: "Contact email", pageId: "p1", required: true },
    { id: "notes", key: "notes", type: "long_text", label: "Anything else?", pageId: "p1" },
    { id: "call", key: "call", type: "yes_no", label: "May we call you?", pageId: "p1" },
    { id: "photos", key: "photos", type: "file_upload", label: "Photos", pageId: "p1" },
  ],
  logic: [], variables: [], hiddenFields: [], screens: { thankYou: { title: "Thanks" } }, layout: "classic", theme: { density: "regular" }, settings: { locale: "en" },
};

async function form(key = "visit") {
  const { formId } = await importDefinition(FORM, { key, name: "Book a site visit", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}
async function answer(formKey = "visit") {
  const draft = await createDraft({ formKey, hidden: {}, utm: {} });
  if ("error" in draft) throw new Error(draft.error);
  await sql`UPDATE responses SET started_at = started_at - interval '60 seconds' WHERE id = ${draft.responseId}`;
  const sent = await submitDraft(draft.resumeToken, { answers: { name: "Ivo Santini", contact_email: "ivo@santini.example", notes: "The gate sticks.", call: true } as never }, { nowDate: "2026-12-22" });
  if (!sent.ok) throw new Error(sent.code);
  return sent.responseId;
}
const stored = async () => (await db.select().from(destinations)).map((d) => d.config);

beforeEach(async () => {
  await resetDb();
  await db.insert(users).values([
    { id: ruth.id, email: "ruth@lindenmoor.example", name: "Ruth" },
    { id: sam.id, email: "sam@lindenmoor.example", name: "Sam" },
  ]);
  sechura();
});
afterEach(() => vi.unstubAllGlobals());

describe("connecting a board", () => {
  it("is a person's, asked of Sechura in their own name, and the name kept is never taken from what was sent", async () => {
    const formId = await form();
    expect(await createDestination(ruth, formId, { type: "sechura", boardId: BOARD, connectedBy: "sam@lindenmoor.example" })).toEqual({ error: "invalid" });
    expect(await createDestination(ruth, formId, { type: "sechura", boardId: BOARD })).toHaveProperty("id");
    expect(boards).toEqual([{ viewerEmail: "ruth@lindenmoor.example", boardId: BOARD }]);
    // The automatic first match: a field takes the question named as it is, and the one upload fills the one file field.
    expect(await stored()).toEqual([{
      type: "sechura", boardId: BOARD, boardName: "Site visits", connectedBy: "ruth@lindenmoor.example", titleFieldKey: "name",
      mapping: { contact_email: "contact_email", notes: "notes", photos: "photos" },
    }]);
  });

  it("is refused to a key, to an agent, and to a person Sechura does not let add records to it, on a new one and on Ruth's", async () => {
    const formId = await form();
    for (const actor of [{ type: "apiKey", id: "key_1" }, { type: "mcp", id: ruth.id }, { type: "system" }] as const)
      expect(await createDestination(actor, formId, { type: "sechura", boardId: BOARD })).toEqual({ error: "sechura_needs_person" });
    expect(await createDestination(sam, formId, { type: "sechura", boardId: BOARD })).toEqual({ error: "sechura_board_unavailable" });
    expect(await stored()).toEqual([]);

    const made = await createDestination(ruth, formId, { type: "sechura", boardId: BOARD });
    if ("error" in made) throw new Error(made.error);
    expect(await updateDestination(sam, formId, made.id, { type: "sechura", boardId: BOARD, mapping: { contact_email: "contact_email" } })).toEqual({ error: "sechura_board_unavailable" });
    expect(await updateDestination(ruth, formId, made.id, { type: "sechura", boardId: BOARD, mapping: {} })).toEqual({ error: "sechura_required_unmapped" });
    expect(await updateDestination(ruth, formId, made.id, { type: "sechura", boardId: BOARD, mapping: { contact_email: "name" } })).toEqual({ error: "sechura_mapping" });
    expect((await stored())[0]).toMatchObject({ connectedBy: "ruth@lindenmoor.example", mapping: { contact_email: "contact_email", notes: "notes", photos: "photos" } });
  });
});

describe("a response", () => {
  async function connected() {
    const formId = await form();
    const made = await createDestination(ruth, formId, { type: "sechura", boardId: BOARD });
    if ("error" in made) throw new Error(made.error);
    const responseId = await answer();
    await db.insert(files).values({ id: "fil_0123456789abcdef", responseId, fieldId: "photos", storageKey: `uploads/${responseId}`, name: "gate.png", size: PNG.length, declaredMime: "image/png", sniffedMime: "image/png" });
    await putObject(`uploads/${responseId}`, Buffer.from(PNG));
    const [delivery] = await db.select().from(deliveries).where(eq(deliveries.responseId, responseId));
    records = [];
    return { formId, responseId, deliveryId: delivery!.id, destinationId: made.id };
  }
  const state = async (id: string) => (await db.select({ status: deliveries.status, lastError: deliveries.lastError }).from(deliveries).where(eq(deliveries.id, id)))[0];

  it("is asked for as one record, in the name of the person who connected the board, and not again once made", async () => {
    const { formId, responseId, deliveryId, destinationId } = await connected();
    await runDelivery(deliveryId);
    await runDelivery(deliveryId);
    expect(records).toHaveLength(1);
    const sent = records[0]!;
    const golden = pampasRecordRequestSchema.parse(FIXTURES.recordRequest);
    expect(sent).toMatchObject({
      v: 1, destinationId, responseId, viewerEmail: "ruth@lindenmoor.example", boardId: BOARD, title: golden.title,
      values: { contact_email: "ivo@santini.example", notes: "The gate sticks." },
      extras: golden.extras,
      form: { id: formId, name: "Book a site visit" },
    });
    expect(sent.responseUrl.endsWith(`/forms/${formId}/responses/${responseId}`)).toBe(true);
    expect(sent.files).toHaveLength(1);
    expect(sent.files[0]).toMatchObject({ fieldKey: "photos", ref: { app: "pampas", objectId: "fil_0123456789abcdef", filename: "gate.png", bytes: 8, sha256: golden.files[0]!.ref.sha256 } });
    expect(await state(deliveryId)).toEqual({ status: "delivered", lastError: null });
  });

  it("that Sechura refuses for good is dead with the reason and never sent again; a Sechura that is down is tried again", async () => {
    const { deliveryId } = await connected();
    record = () => new Response("down", { status: 502 });
    await expect(runDelivery(deliveryId)).rejects.toThrow();
    expect((await state(deliveryId))?.status).toBe("failed");
    record = () => Response.json({ error: "board_gone" }, { status: 410 });
    await runDelivery(deliveryId);
    expect(await state(deliveryId)).toEqual({ status: "dead", lastError: "sechura_board_gone" });
  });

  it("hands its file to Sechura alone, signed, and only while its form has the destination", async () => {
    const { destinationId } = await connected();
    const ref = { orgId: "", app: "pampas" as const, objectId: "fil_0123456789abcdef", filename: "gate.png", contentType: "image/png", bytes: 8, sha256: createHash("sha256").update(PNG).digest("hex"), href: "" };
    const { bugReportOrgId, env } = await import("@/lib/config/env");
    ref.orgId = bugReportOrgId();
    ref.href = `${env().BASE_URL}/api/integrations/sechura/files/${ref.objectId}`;
    const ask = (secret: string) => fetchFile({ ref, app: "sechura", secret, origin: env().BASE_URL, fetchImpl: ((url: string, init: RequestInit) => fileRoute(new Request(url, init), { params: Promise.resolve({ fileId: ref.objectId }) })) as typeof fetch });
    expect(await ask(SECRET)).toMatchObject({ ok: true, contentType: "image/png" });
    expect(await ask("another-secret-0123456789abcdef0123456789")).toMatchObject({ ok: false });
    expect((await fileRoute(new Request(ref.href), { params: Promise.resolve({ fileId: ref.objectId }) })).status).toBeGreaterThanOrEqual(400);
    await db.delete(destinations).where(eq(destinations.id, destinationId));
    expect(await ask(SECRET)).toEqual({ ok: false, code: "not_found" });
  });
});

describe("Sechura's asks", () => {
  it("a board's forms are listed for a person of this Pampas and for nobody else", async () => {
    const formId = await form();
    await createDestination(ruth, formId, { type: "sechura", boardId: BOARD });
    await form("other");
    expect(await formsOfBoard({ viewerEmail: "stranger@elsewhere.example", boardId: BOARD })).toEqual({ state: "no_access" });
    const listed = await formsOfBoard({ viewerEmail: "sam@lindenmoor.example", boardId: BOARD });
    expect(listed).toMatchObject({ state: "found", forms: [{ id: formId, name: "Book a site visit", live: true }] });
    expect(await formsOfBoard({ viewerEmail: "sam@lindenmoor.example", boardId: "another-board" })).toEqual({ state: "found", forms: [] });
  });

  it("a form for a board is a draft with a question per field, matched, in the name of the person who asked", async () => {
    const ask = sechuraMakeFormRequestSchema.parse(FIXTURES.makeFormRequest);
    expect(await makeBoardForm({ ...ask, viewerEmail: "stranger@elsewhere.example" })).toEqual({ state: "no_access" });
    const made = await makeBoardForm(ask);
    if (made.state !== "made") throw new Error(made.state);
    const [row] = await db.select().from(forms).where(eq(forms.id, made.formId));
    expect(row).toMatchObject({ name: "Site visits form", publishedVersionId: null, createdBy: ruth.id });
    expect(row!.workingDefinition.fields.map((f) => [f.key, f.type, f.required])).toEqual([
      ["record_title", "short_text", true], ["contact_email", "email", true], ["kind", "select", false], ["photos", "file_upload", false],
    ]);
    expect(await stored()).toEqual([{
      type: "sechura", boardId: BOARD, boardName: "Site visits", connectedBy: "ruth@lindenmoor.example", titleFieldKey: "record_title",
      mapping: { contact_email: "contact_email", kind: "kind", photos: "photos" },
    }]);
  });
});
