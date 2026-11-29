import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import {
  MAX_FAILED_RESOLVES, TTL_MS, captureHandoff, decideHandoff, handoffAvailable, handoffStatus, mintHandoff,
  purgeExpiredHandoffs, resolveHandoff,
} from "./handoff";

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "sig", key: "sig", type: "signature", label: "Sign here", pageId: "p1" },
    { id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1" },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

// 1x1 transparent PNG — sniffs image/png.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function setup() {
  const { formId } = await importDefinition(def, { key: "sig", name: "Signatures", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "sig", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  return { responseId: d.responseId, resumeToken: d.resumeToken };
}

const codeOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);

describe("phone signature handoff", () => {
  beforeEach(resetDb);

  it("exists only over TLS or loopback", () => {
    expect(handoffAvailable("https://forms.codefox.ai")).toBe(true);
    expect(handoffAvailable("http://localhost:3000")).toBe(true);
    expect(handoffAvailable("http://forms.example")).toBe(false);
    expect(handoffAvailable("not a url")).toBe(false);
  });

  it("mints for a signature field only, one live code per draft", async () => {
    const { resumeToken } = await setup();
    expect(await mintHandoff({ resumeToken, fieldId: "cv" })).toEqual({ ok: false, code: "upload_field_invalid" });
    expect(await mintHandoff({ resumeToken: "nope", fieldId: "sig" })).toEqual({ ok: false, code: "draft_not_found" });

    const first = await mintHandoff({ resumeToken, fieldId: "sig" });
    if (!first.ok) throw new Error(first.code);
    expect(first.url).toMatch(/\/h\/[0-9A-Za-z]{12}$/);
    const second = await mintHandoff({ resumeToken, fieldId: "sig" });
    if (!second.ok) throw new Error(second.code);
    // The earlier code is dead the moment a new one is drawn.
    expect(await resolveHandoff(codeOf(first.url))).toEqual({ ok: false, code: "handoff_not_found" });
    expect((await resolveHandoff(codeOf(second.url)))).toMatchObject({ ok: true, id: second.id });
  });

  it("the phone proposes, the desktop sees it and accepts — the bytes never become a file here", async () => {
    const { resumeToken } = await setup();
    const m = await mintHandoff({ resumeToken, fieldId: "sig" });
    if (!m.ok) throw new Error(m.code);
    expect(await handoffStatus(resumeToken, m.id)).toMatchObject({ ok: true, state: "pending" });
    expect(await decideHandoff(resumeToken, m.id, "accept")).toEqual({ ok: false, code: "handoff_not_captured" });

    expect(await captureHandoff(m.id, Buffer.from("not a png"))).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(await captureHandoff(m.id, PNG)).toEqual({ ok: true });
    // Delivered once: the capability is spent.
    expect(await captureHandoff(m.id, PNG)).toEqual({ ok: false, code: "handoff_not_found" });
    expect(await resolveHandoff(codeOf(m.url))).toEqual({ ok: false, code: "handoff_not_found" });

    const s = await handoffStatus(resumeToken, m.id);
    expect(s).toMatchObject({ ok: true, state: "captured", pngBase64: PNG.toString("base64") });
    // Another draft cannot see it.
    const other = await createDraft({ formKey: "sig", hidden: {}, utm: {} });
    if ("error" in other) throw new Error(other.error);
    expect(await handoffStatus(other.resumeToken, m.id)).toEqual({ ok: false, code: "handoff_not_found" });

    expect(await decideHandoff(resumeToken, m.id, "accept")).toEqual({ ok: true });
    expect(await handoffStatus(resumeToken, m.id)).toMatchObject({ ok: true, state: "consumed" });
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM files`;
    expect(n).toBe(0);
    const [row] = await sql<{ png: Buffer | null }[]>`SELECT png FROM signature_handoffs WHERE id = ${m.id}`;
    expect(row.png).toBeNull(); // nothing outlives the decision
  });

  it("a guessed code dies after a handful of misses, and expired rows sweep", async () => {
    const { resumeToken } = await setup();
    const m = await mintHandoff({ resumeToken, fieldId: "sig" });
    if (!m.ok) throw new Error(m.code);
    const code = codeOf(m.url);
    const later = new Date(Date.now() + TTL_MS + 60_000);
    for (let i = 0; i < MAX_FAILED_RESOLVES; i++) expect(await resolveHandoff(code, later)).toEqual({ ok: false, code: "handoff_not_found" });
    expect(await resolveHandoff(code)).toEqual({ ok: false, code: "handoff_not_found" }); // row is gone, even in time

    const m2 = await mintHandoff({ resumeToken, fieldId: "sig" });
    if (!m2.ok) throw new Error(m2.code);
    expect(await handoffStatus(resumeToken, m2.id, null, later)).toMatchObject({ state: "discarded" });
    expect(await purgeExpiredHandoffs(later)).toBe(1);
    expect(await handoffStatus(resumeToken, m2.id)).toEqual({ ok: false, code: "handoff_not_found" });
  });
});
