import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  pampasRecordRequestSchema, type PampasRecordRequest,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import type { Actor } from "@/lib/access/actor";
import { listComments } from "@/lib/core/card/comments";
import { listFiles } from "@/lib/core/card/files";
import { getRecord } from "@/lib/core/records/read";
import type { Id } from "@/lib/core/types";
import { rows, withCommandTx } from "@/lib/db/tx";
import { setPrincipalActive } from "@/lib/principals/commands";
import { resetDb } from "@/lib/test/db";
import { addMember, makeBoard, makePrincipal, makeType, read, seedWorkspace, type Seed } from "@/lib/test/factories";
import { sql } from "drizzle-orm";

const SECRET = "pampas-sechura-secret-0123456789abcdef01";
vi.hoisted(() => {
  process.env.PAMPAS_SECHURA_SECRET = "pampas-sechura-secret-0123456789abcdef01";
  process.env.PAMPAS_ORIGIN = "https://forms.example.test";
});

const { boardFor, boardsFor } = await import("./boards");
const { noteOnResponse, recordFromResponse } = await import("./records");

const FIXTURES = JSON.parse(readFileSync(new URL("../../packages/shared/src/contracts/fixtures/pampas-sechura.json", import.meta.url), "utf8")) as { recordRequest: PampasRecordRequest };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const peer = { origin: "https://forms.example.test", secret: SECRET };
const admitted = async () => true;

let fetched = 0;
/** Pampas's file route; `up: false` is a Pampas that is down. */
function pampas(up = true) {
  fetched = 0;
  return (async () => {
    fetched += 1;
    return up ? new Response(PNG, { headers: { "content-type": "image/png" } }) : new Response("down", { status: 502 });
  }) as unknown as typeof fetch;
}

let seed: Seed;
let ruth: Actor;
let visits: { id: Id; key: string };
let request: PampasRecordRequest;
const send = (r: PampasRecordRequest, up = true) => recordFromResponse(r, { peer, base: "https://work.example.test", fetchImpl: pampas(up), admitted });
const made = () => read((tx) => rows<{ record_id: Id }>(tx, sql`SELECT record_id FROM pampas_response_record`));

beforeEach(async () => {
  await resetDb();
  seed = await seedWorkspace();
  ruth = await makePrincipal(seed, { name: "Ruth" });
  const type = await makeType(seed, "visit", "VIS", [
    { key: "contact_email", name: "Contact email", type: "email", required: true },
    { key: "kind", name: "Kind", type: "select", options: { choices: [{ label: "Survey" }, { label: "Repair" }] } },
    { key: "visit_on", name: "Visit on", type: "date" },
    { key: "notes", name: "Notes", type: "long_text" },
    { key: "photos", name: "Photos", type: "file" },
  ]);
  visits = await makeBoard(seed, type.id, "visits", { visibility: "private" });
  await addMember(seed, visits.id, ruth, "edit_content");
  request = pampasRecordRequestSchema.parse({ ...FIXTURES.recordRequest, viewerEmail: ruth.principal.email, boardId: visits.id });
  expect(createHash("sha256").update(PNG).digest("hex")).toBe(request.files[0]!.ref.sha256);
});
afterEach(() => vi.unstubAllGlobals());

describe("which boards a person may connect", () => {
  it("only those they can add records to: one they only read, one they cannot see and one that is not there answer alike", async () => {
    const type = await makeType(seed, "task", "TSK");
    const readOnly = await makeBoard(seed, type.id, "read_only", { visibility: "private" });
    await addMember(seed, readOnly.id, ruth, "view_comment");
    const unseen = await makeBoard(seed, type.id, "unseen", { visibility: "private" });
    const ask = { viewerEmail: ruth.principal.email! };

    expect(await boardsFor(ask.viewerEmail, admitted)).toEqual({ state: "found", boards: [{ id: visits.id, name: "visits" }] });
    for (const boardId of [readOnly.id, unseen.id, "5b0e2f6e-0f0d-4c59-9f3e-2a6c1d9e7a10"])
      expect(await boardFor({ ...ask, boardId }, "https://work.example.test", admitted)).toEqual({ state: "gone" });
    const found = await boardFor({ ...ask, boardId: visits.id }, "https://work.example.test", admitted);
    expect(found).toMatchObject({ state: "found", blocked: [] });
    expect(found.state === "found" && found.fields.map((f) => [f.key, f.type, f.required])).toEqual([
      ["contact_email", "email", true], ["kind", "select", false], ["visit_on", "date", false], ["notes", "long_text", false], ["photos", "file", false],
    ]);
  });

  it("somebody with no place here, or turned away by Admin, is told nothing", async () => {
    expect(await boardsFor("stranger@elsewhere.example", admitted)).toEqual({ state: "no_access" });
    expect(await boardsFor(ruth.principal.email!, async () => false)).toEqual({ state: "no_access" });
    await withCommandTx((tx) => setPrincipalActive(tx, seed.admin, { principalId: ruth.principal.id, active: false }));
    expect(await boardsFor(ruth.principal.email!, admitted)).toEqual({ state: "no_access" });
    expect(await send(request)).toEqual({ ok: false, status: 403, error: "no_access" });
    expect(await made()).toHaveLength(0);
  });
});

describe("a response becomes a record", () => {
  it("once, with its answers, its file and the way back, however often it is sent", async () => {
    const first = await send(request);
    expect(first).toMatchObject({ ok: true, answer: { state: "created", filesSkipped: 0 } });
    const again = await send(request);
    expect(again).toMatchObject({ ok: true, answer: { state: "exists" } });
    const both = await Promise.all([send(request), send(request)]);
    expect(both.every((b) => b.ok)).toBe(true);
    expect(await made()).toHaveLength(1);
    const recordId = (await made())[0]!.record_id;
    expect(first.ok && first.answer).toMatchObject({ recordId, url: `https://work.example.test/records/${recordId}` });

    const view = await read((tx) => getRecord(tx, seed.admin, recordId));
    expect(view.record).toMatchObject({ title: "Ivo Santini", boardId: visits.id, createdBy: ruth.principal.id });
    expect(view.record.values).toMatchObject({ contact_email: "ivo@santini.example", visit_on: "2026-12-28", notes: "The gate sticks." });
    const files = await read((tx) => listFiles(tx, seed.admin, recordId));
    expect(files.map((f) => [f.name, f.fieldKey, f.sizeBytes])).toEqual([["gate.png", "photos", 8]]);
    const notes = await read((tx) => listComments(tx, seed.admin, recordId));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ visibility: "internal", mentions: [] });
    expect(notes[0]!.body).toContain(request.responseUrl);
    expect(notes[0]!.body).toContain("May we call you?: Yes");
  });

  it("a file Pampas cannot hand over yet leaves the record made and is asked for again, never a second record", async () => {
    expect(await send(request, false)).toEqual({ ok: false, status: 503, error: "files_pending" });
    expect(await made()).toHaveLength(1);
    expect(await send(request)).toMatchObject({ ok: true, answer: { state: "exists", filesSkipped: 0 } });
    expect(fetched).toBe(1);
    const recordId = (await made())[0]!.record_id;
    expect(await read((tx) => listFiles(tx, seed.admin, recordId))).toHaveLength(1);
    // Everything arrived: a later send fetches nothing.
    await send(request);
    expect(fetched).toBe(0);
  });

  it("is refused the day the person who connected the board can no longer add records to it", async () => {
    await addMember(seed, visits.id, ruth, "view_comment");
    expect(await send(request)).toEqual({ ok: false, status: 410, error: "board_gone" });
    expect(await made()).toHaveLength(0);
  });

  it("a required field with no usable answer refuses the response; an optional one is left out and said so", async () => {
    const { contact_email: _gone, ...rest } = request.values;
    expect(await send({ ...request, values: rest })).toEqual({ ok: false, status: 422, error: "required" });
    expect(await send({ ...request, values: { ...request.values, contact_email: "not an address" } })).toEqual({ ok: false, status: 422, error: "required" });
    expect(await made()).toHaveLength(0);

    expect(await send({ ...request, values: { ...request.values, visit_on: "next week", kind: "Demolition" }, files: [] })).toMatchObject({ ok: true });
    const recordId = (await made())[0]!.record_id;
    const view = await read((tx) => getRecord(tx, seed.admin, recordId));
    expect(view.record.values.visit_on ?? null).toBeNull();
    expect((await read((tx) => listComments(tx, seed.admin, recordId)))[0]!.body).toContain("Kind, Visit on");
  });

  it("a stranger's words mention nobody", async () => {
    const who = `<@${seed.admin.principal.id}>`;
    await send({ ...request, title: `Hello ${who}`, extras: [{ label: who, text: `call ${who}` }], files: [] });
    const recordId = (await made())[0]!.record_id;
    const notes = await read((tx) => listComments(tx, seed.admin, recordId));
    expect(notes[0]!.mentions).toEqual([]);
    expect(notes[0]!.body).not.toContain(who);
  });
});

describe("a response edited or deleted afterwards", () => {
  it("is said on the record once, changes nothing else, and is nothing for a response that made no record", async () => {
    const note = { v: 1 as const, destinationId: request.destinationId, responseId: request.responseId, kind: "deleted" as const, ref: "dlv_0123456789abcdef", responseUrl: null };
    expect(await noteOnResponse(note)).toEqual({ state: "unknown" });
    await send(request);
    expect(await noteOnResponse(note)).toEqual({ state: "noted" });
    expect(await noteOnResponse(note)).toEqual({ state: "noted" });
    const recordId = (await made())[0]!.record_id;
    const notes = await read((tx) => listComments(tx, seed.admin, recordId));
    expect(notes).toHaveLength(2);
    expect(notes[1]!.body).toContain("deleted in Pampas");
    const view = await read((tx) => getRecord(tx, seed.admin, recordId));
    expect(view.record).toMatchObject({ title: "Ivo Santini", archivedAt: null });
    expect(await read((tx) => listFiles(tx, seed.admin, recordId))).toHaveLength(1);
  });
});
