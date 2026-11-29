import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { putObject } from "@/lib/storage";
import { signedFilePath } from "@/lib/files/signed-url";
import { GET } from "@/app/api/public/files/[id]/route";

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

let responseId: string;
let seq = 0;

async function seedResponse(): Promise<string> {
  const { formId } = await importDefinition(def as never, { key: "files-route", name: "files-route", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "files-route", hidden: {}, utm: {}, forceTestMode: false });
  if ("error" in d) throw new Error(d.error);
  return d.responseId;
}

async function seedFile(opts: {
  bytes?: Buffer;
  name?: string;
  declaredMime?: string;
  sniffedMime?: string | null;
  scanStatus?: string;
  processedAt?: Date | null;
  purgedAt?: Date | null;
  retentionAt?: Date | null;
  withObject?: boolean;
} = {}): Promise<string> {
  const id = `fil_route${String(seq++).padStart(11, "0")}`;
  const key = `files/${responseId}/${id}`;
  const bytes = opts.bytes ?? Buffer.from("hello bytes");
  await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime, sniffed_mime, scan_status, processed_at, purged_at, retention_at)
            VALUES (${id}, ${responseId}, 'att', ${key}, ${opts.name ?? "notes.txt"}, ${bytes.length},
                    ${opts.declaredMime ?? "text/plain"}, ${opts.sniffedMime ?? null}, ${opts.scanStatus ?? "skipped"},
                    ${opts.processedAt?.toISOString() ?? null}, ${opts.purgedAt?.toISOString() ?? null}, ${opts.retentionAt?.toISOString() ?? null})`;
  if (opts.withObject !== false) await putObject(key, bytes);
  return id;
}

/** Call the route handler the way Next would: URL carries exp+sig, params carries the id. No Origin header — a capability URL. */
function call(id: string, path: string = signedFilePath(id)): Promise<Response> {
  return GET(new Request(`http://localhost:3001${path}`), { params: Promise.resolve({ id }) });
}

describe("GET /api/public/files/{id}", () => {
  beforeEach(async () => {
    await resetDb();
    responseId = await seedResponse();
  });

  it("streams the exact bytes with the full download header set (attachment by default)", async () => {
    const id = await seedFile({ bytes: Buffer.from("hello bytes"), name: "notes.txt" });
    const res = await call(id);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello bytes");
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(res.headers.get("content-length")).toBe("11");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("private, max-age=0");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="notes.txt"; filename*=UTF-8''notes.txt`);
  });

  it("serves a processed image inline with its sniffed type", async () => {
    const id = await seedFile({ name: "photo.jpg", sniffedMime: "image/jpeg", processedAt: new Date() });
    const res = await call(id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("content-disposition")).toBe(`inline; filename="photo.jpg"; filename*=UTF-8''photo.jpg`);
  });

  it("serves an UNprocessed image as attachment (inline only after re-encode)", async () => {
    const id = await seedFile({ name: "raw.png", sniffedMime: "image/png", processedAt: null });
    const res = await call(id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; /);
  });

  it("serves a pdf inline without processing", async () => {
    const id = await seedFile({ name: "doc.pdf", sniffedMime: "application/pdf", declaredMime: "application/pdf" });
    const res = await call(id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline; /);
  });

  it("404s uniformly — byte-identical bodies for every failure mode", async () => {
    const good = await seedFile();
    const purged = await seedFile({ purgedAt: new Date(), withObject: false });
    const pending = await seedFile({ scanStatus: "pending" });
    const infected = await seedFile({ scanStatus: "infected" });
    const pastRetention = await seedFile({ retentionAt: new Date(Date.now() - 1000) });

    const tampered = new URL(`http://localhost:3001${signedFilePath(good)}`);
    const sig = tampered.searchParams.get("sig")!;
    tampered.searchParams.set("sig", (sig[0] === "A" ? "B" : "A") + sig.slice(1));

    const failures: Array<Promise<Response>> = [
      GET(new Request(tampered), { params: Promise.resolve({ id: good }) }), // tampered sig
      call(good, signedFilePath(good, -60_000)), // expired (validly signed, exp in the past)
      call(good, `/api/public/files/${good}`), // missing exp+sig entirely
      call("fil_unknown00000000"), // unknown id, valid sig
      call(purged),
      call(pending),
      call(infected),
      call(pastRetention),
      call("../x"), // path-traversal id, valid sig for that string
    ];
    const responses = await Promise.all(failures);
    const bodies = await Promise.all(responses.map((r) => r.text()));
    for (const r of responses) expect(r.status).toBe(404);
    expect(new Set(bodies).size).toBe(1); // no oracle: every failure reads identically
    expect(bodies[0]).toBe(`{"code":"file_not_found"}`);

    const ok = await call(good); // the good file still serves after the sweep
    expect(ok.status).toBe(200);
  });
});
