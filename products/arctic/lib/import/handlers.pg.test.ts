import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../../tests/pg";

vi.mock("server-only", () => ({}));
process.env.AUTH_SECRET ??= "import-handlers-test-secret";
const scratchRoot = await mkdtemp(join(tmpdir(), "arctic-import-test-"));
process.env.IMPORT_DIR = scratchRoot;

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  publish: vi.fn(),
  activity: vi.fn(),
  token: vi.fn(),
  resolveFile: vi.fn(),
  listFolder: vi.fn(),
  inspect: vi.fn(),
  playlist: vi.fn(),
  hosted: vi.fn(),
  freeBytes: { value: null as number | null },
}));

vi.mock("./queue", () => ({ enqueueImport: mocks.enqueue }));
vi.mock("../live", () => ({ publish: mocks.publish }));
vi.mock("../activity", () => ({ recordActivity: mocks.activity }));
vi.mock("./drive", async (orig) => ({
  ...(await orig<typeof import("./drive")>()),
  driveAccessToken: mocks.token,
  resolveDriveFile: mocks.resolveFile,
  listDriveFolderMedia: mocks.listFolder,
  driveConfigured: () => true,
}));
vi.mock("./download", async (orig) => ({
  ...(await orig<typeof import("./download")>()),
  ytDlpAvailable: mocks.hosted,
  inspectHosted: mocks.inspect,
  listPlaylist: mocks.playlist,
}));
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  return {
    ...real,
    statfs: (async (...args: Parameters<typeof real.statfs>) =>
      mocks.freeBytes.value === null
        ? real.statfs(...args)
        : { bavail: mocks.freeBytes.value, bsize: 1 }) as typeof real.statfs,
  };
});

const testDb = await createTestDatabase();
const db = await import("../db");
await db.applySchema();
await db.applySchema(); // idempotent: the second run changes nothing and does not throw
const sql = db.getDb()!;
const handlers = await import("./handlers");
const { IMPORT_CHUNK_BYTES, IMPORT_MAX_BYTES } = await import("./contract");
const { titleFromFileName } = await import("./sources");

const ctx = { userId: "u_import", orgId: "org_import", role: "member" as const, email: "u_import@codefox.ai" };
const other = { ...ctx, userId: "u_other", email: "u_other@codefox.ai" };

await sql`insert into organizations (id, domain, name) values ('org_import', 'import.test', 'Import') on conflict (id) do nothing`;
for (const u of [ctx, other]) {
  await sql`insert into users (id, email, org_id) values (${u.userId}, ${u.email}, ${u.orgId}) on conflict (id) do nothing`;
}

afterAll(async () => {
  await testDb.drop();
  await rm(scratchRoot, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.freeBytes.value = null;
  mocks.hosted.mockResolvedValue(true);
  delete process.env.PLAYGROUND_MODE;
  delete process.env.ARCTIC_IMPORTS;
});

const post = (body: unknown) => new Request("http://app.test/api/meetings/import", { method: "POST", body: JSON.stringify(body) });
const chunk = (offset: number, bytes: Uint8Array | string) =>
  new Request(`http://app.test/api/meetings/import/x/upload?offset=${offset}`, {
    method: "PUT",
    body: typeof bytes === "string" ? bytes : Buffer.from(bytes),
    headers: { "content-length": String(typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.byteLength) },
  });

async function create(c: typeof ctx, body: unknown) {
  const res = await handlers.createImports(c, post(body));
  return { status: res.status, body: (await res.json()) as any };
}

describe("schema", () => {
  it("creates the drive table and the two import indexes", async () => {
    const idx = await sql<{ indexname: string }[]>`select indexname from pg_indexes where tablename = 'meetings' and indexname like 'meetings_import_%'`;
    expect(idx.map((r) => r.indexname).sort()).toEqual(["meetings_import_requested_idx", "meetings_import_source_idx"]);
    const [t] = await sql`select to_regclass('drive_connections') as t`;
    expect(t.t).toBe("drive_connections");
  });
});

describe("create: uploads", () => {
  it("makes an uploading meeting at the file's own date and an empty upload.bin", async () => {
    const { status, body } = await create(ctx, {
      items: [{ kind: "upload", name: "Weekly_sync.m4a", sizeBytes: 10, lastModified: "2026-03-02T09:30:00.000Z" }],
    });
    expect(status).toBe(200);
    expect(body.created).toHaveLength(1);
    const s = body.created[0];
    expect(s).toMatchObject({ title: titleFromFileName("Weekly_sync.m4a"), kind: "upload", state: "uploading", receivedBytes: 0, sizeBytes: 10, startedAt: "2026-03-02T09:30:00.000Z" });
    const m = await db.getMeetingById(s.meetingId);
    expect(m).toMatchObject({ source: "import", status: "done", platform: "unknown", meetingUrl: "", botId: null, createdBy: ctx.userId, visibilitySource: "auto" });
    expect(await readFile(join(scratchRoot, s.meetingId, "upload.bin"))).toHaveLength(0);
    expect(mocks.activity).toHaveBeenCalledWith(expect.objectContaining({ action: "meeting.imported", subjectId: s.meetingId }));
    expect(mocks.publish).toHaveBeenCalledWith("org_import", { topic: "meetings" });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("takes the request's title, date and visibility for one item, and refuses bad ones", async () => {
    const ok = await create(ctx, {
      items: [{ kind: "upload", name: "a.mp3", sizeBytes: 5, recorded: true }],
      title: "  Kickoff  ",
      startedAt: "2026-01-05T10:00:00Z",
      visibility: "private",
    });
    expect(ok.body.created[0]).toMatchObject({ title: "Kickoff", kind: "recording", startedAt: "2026-01-05T10:00:00.000Z" });
    expect(await db.getMeetingById(ok.body.created[0].meetingId)).toMatchObject({ visibility: "private", visibilitySource: "manual" });

    const item = { kind: "upload", name: "b.mp3", sizeBytes: 5 };
    expect((await create(ctx, { items: [item], visibility: "everyone" })).status).toBe(400);
    expect((await create(ctx, { items: [item], startedAt: "not a date" })).status).toBe(400);
    expect((await create(ctx, { items: [item], startedAt: "2999-01-01T00:00:00Z" })).status).toBe(400);
    expect((await create(ctx, { items: [] })).status).toBe(400);
  });

  it("returns the existing meeting when the same file is imported again, and per person", async () => {
    const item = { kind: "upload", name: "dup.wav", sizeBytes: 7, lastModified: "2026-02-01T00:00:00Z" };
    const first = await create(ctx, { items: [item] });
    const again = await create(ctx, { items: [item] });
    expect(again.body.created).toHaveLength(0);
    expect(again.body.existing[0].meetingId).toBe(first.body.created[0].meetingId);
    const theirs = await create(other, { items: [item] });
    expect(theirs.body.created).toHaveLength(1);
  });

  it("rejects a file that is too big or does not fit on the disk, with the words a person reads", async () => {
    const big = await create(ctx, { items: [{ kind: "upload", name: "huge.mov", sizeBytes: IMPORT_MAX_BYTES + 1 }] });
    expect(big.body.rejected[0].error).toMatch(/larger than 5 GB/);
    mocks.freeBytes.value = 500 * 1024 * 1024;
    const full = await create(ctx, { items: [{ kind: "upload", name: "tight.mov", sizeBytes: 100 }] });
    expect(full.body.created).toHaveLength(0);
    expect(full.body.rejected[0].error).toBe("There is not enough free disk space on the server for this file.");
  });
});

describe("create: Drive and links", () => {
  it("reads a Drive file's metadata and queues it", async () => {
    mocks.token.mockResolvedValue("tok");
    mocks.resolveFile.mockResolvedValue({ id: "FILE1", name: "Board_call.mp4", mimeType: "video/mp4", size: 1234, modifiedTime: "2026-02-10T12:00:00Z" });
    const { body } = await create(ctx, { items: [{ kind: "drive", fileId: "FILE1" }] });
    const s = body.created[0];
    expect(s).toMatchObject({ kind: "drive", state: "queued", title: titleFromFileName("Board_call.mp4"), startedAt: "2026-02-10T12:00:00.000Z", sizeBytes: 1234 });
    expect(mocks.enqueue).toHaveBeenCalledWith(s.meetingId);
    expect((await db.getMeetingById(s.meetingId))?.import?.sourceKey).toBe("drive:FILE1");
    const again = await create(ctx, { items: [{ kind: "drive", fileId: "FILE1" }] });
    expect(again.body.existing[0].meetingId).toBe(s.meetingId);
  });

  it("says why a Drive file cannot be imported", async () => {
    const { DriveNotConnectedError } = await import("./drive");
    mocks.token.mockRejectedValue(new DriveNotConnectedError());
    const { body } = await create(ctx, { items: [{ kind: "drive", fileId: "NOPE" }] });
    expect(body.rejected[0]).toEqual({ input: "NOPE", error: "Connect Google Drive first." });
  });

  it("expands a Drive folder link into one meeting per recording", async () => {
    mocks.token.mockResolvedValue("tok");
    mocks.listFolder.mockResolvedValue({
      name: "Calls",
      truncated: false,
      files: ["A1", "A2"].map((id) => ({ folder: "Calls", file: { id, name: `${id}.m4a`, mimeType: "audio/mp4" } })),
    });
    const { body } = await create(ctx, { items: [{ kind: "url", url: "https://drive.google.com/drive/folders/FOLDER1" }] });
    expect(body.created.map((c: any) => c.name).sort()).toEqual(["A1.m4a", "A2.m4a"]);
  });

  it("refuses YouTube without the downloader, and imports a hosted link when it is there", async () => {
    mocks.hosted.mockResolvedValue(false);
    const no = await create(ctx, { items: [{ kind: "url", url: "https://www.youtube.com/watch?v=abcdefghijk" }] });
    expect(no.body.rejected[0].error).toBe("This server cannot fetch YouTube, Vimeo or Loom links.");

    mocks.hosted.mockResolvedValue(true);
    mocks.inspect.mockResolvedValue({ id: "abcdefghijk", title: "Town hall", url: "https://www.youtube.com/watch?v=abcdefghijk", createdAt: "2026-02-02T00:00:00.000Z", durationSec: 600 });
    const yes = await create(ctx, { items: [{ kind: "url", url: "https://www.youtube.com/watch?v=abcdefghijk" }] });
    expect(yes.body.created[0]).toMatchObject({ kind: "link", title: "Town hall", state: "queued", sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk" });
  });

  it("takes a direct media link without any network at resolve", async () => {
    const { body } = await create(ctx, { items: [{ kind: "url", url: "https://files.example.com/talks/Keynote.mp3" }] });
    expect(body.created[0]).toMatchObject({ kind: "link", name: "Keynote.mp3", title: "Keynote" });
    expect(mocks.inspect).not.toHaveBeenCalled();
  });
});

describe("resolve", () => {
  it("marks recordings imported before, with one lookup, and reports link errors", async () => {
    const first = await create(ctx, { items: [{ kind: "url", url: "https://files.example.com/a/Resolved.mp3" }] });
    const res = await handlers.resolveImportSources(
      ctx,
      new Request("http://app.test/x", {
        method: "POST",
        body: JSON.stringify({ urls: ["https://files.example.com/a/Resolved.mp3", "https://files.example.com/a/Fresh.mp3", "not a link"] }),
      }),
    );
    const body = (await res.json()) as any;
    const byName = Object.fromEntries(body.items.map((i: any) => [i.name, i]));
    expect(byName["Resolved.mp3"].existingMeetingId).toBe(first.body.created[0].meetingId);
    expect(byName["Fresh.mp3"].existingMeetingId).toBeUndefined();
    expect(body.errors).toHaveLength(1);
  });

  it("limits the links in one request", async () => {
    const urls = Array.from({ length: 51 }, (_, i) => `https://files.example.com/${i}.mp3`);
    const res = await handlers.resolveImportSources(ctx, new Request("http://app.test/x", { method: "POST", body: JSON.stringify({ urls }) }));
    expect(res.status).toBe(400);
  });
});

describe("upload chunks", () => {
  async function start(size: number, name = `c${Math.random()}.mp3`) {
    const { body } = await create(ctx, { items: [{ kind: "upload", name, sizeBytes: size }] });
    return body.created[0].meetingId as string;
  }
  const put = async (id: string, offset: number, bytes: Uint8Array | string, who = ctx) => {
    const res = await handlers.receiveImportChunk(who, chunk(offset, bytes), id);
    return { status: res.status, body: (await res.json()) as any };
  };

  it("takes chunks in order and queues on the last byte", async () => {
    const id = await start(10);
    const a = await put(id, 0, "hello");
    expect(a).toEqual({ status: 200, body: { receivedBytes: 5, state: "uploading" } });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    const b = await put(id, 5, "world");
    expect(b).toEqual({ status: 200, body: { receivedBytes: 10, state: "queued" } });
    expect(mocks.enqueue).toHaveBeenCalledWith(id);
    expect((await readFile(join(scratchRoot, id, "upload.bin"))).toString()).toBe("helloworld");
    expect((await db.getMeetingById(id))?.import).toMatchObject({ state: "queued", receivedBytes: 10 });
  });

  it("answers a chunk out of place with 409 and where to resume", async () => {
    const id = await start(10);
    await put(id, 0, "hello");
    const bad = await put(id, 7, "xx");
    expect(bad.status).toBe(409);
    expect(bad.body.receivedBytes).toBe(5);
    const replay = await put(id, 0, "hello");
    expect(replay.status).toBe(409);
    expect(replay.body.receivedBytes).toBe(5);
  });

  it("refuses a chunk past the end of the file and a chunk over the limit", async () => {
    const id = await start(4);
    expect((await put(id, 0, "toolong")).status).toBe(400);
    const huge = await start(IMPORT_CHUNK_BYTES * 2);
    expect((await put(huge, 0, new Uint8Array(IMPORT_CHUNK_BYTES + 1))).status).toBe(413);
  });

  it("is the uploader's alone, and only while the import waits for a file", async () => {
    const id = await start(4);
    expect((await put(id, 0, "ab", other)).status).toBe(404);
    await put(id, 0, "abcd");
    expect((await put(id, 4, "e")).status).toBe(409);
  });

  it("fails an upload whose file is gone, with the words to act on", async () => {
    const id = await start(4);
    await rm(join(scratchRoot, id), { recursive: true });
    const lost = await put(id, 0, "ab");
    expect(lost.status).toBe(410);
    expect((await db.getMeetingById(id))?.import).toMatchObject({ state: "failed", error: "The upload was interrupted. Upload the file again." });
  });
});

describe("retry and list", () => {
  it("runs a failed import again, and only a failed one", async () => {
    const { body } = await create(ctx, { items: [{ kind: "url", url: "https://files.example.com/Retry.mp3" }] });
    const id = body.created[0].meetingId as string;
    expect((await handlers.retryImport(ctx, id)).status).toBe(409);
    const m = (await db.getMeetingById(id))!;
    await db.upsertMeeting({ ...m, import: { ...m.import!, state: "failed", error: "The link did not answer." } });
    mocks.enqueue.mockClear();
    const res = await handlers.retryImport(ctx, id);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).import.state).toBe("queued");
    expect((await db.getMeetingById(id))?.import?.error).toBeUndefined();
    expect(mocks.enqueue).toHaveBeenCalledWith(id);
    expect((await handlers.retryImport(other, id)).status).toBe(404);
  });

  it("asks for the file again when a failed upload's bytes are gone", async () => {
    const { body } = await create(ctx, { items: [{ kind: "upload", name: "gone.mp3", sizeBytes: 3 }] });
    const id = body.created[0].meetingId as string;
    const m = (await db.getMeetingById(id))!;
    await db.upsertMeeting({ ...m, import: { ...m.import!, state: "failed", error: "x" } });
    await rm(join(scratchRoot, id), { recursive: true });
    const res = await handlers.retryImport(ctx, id);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe("Upload the file again.");
    // The same file sent again starts that upload over on the same meeting.
    const again = await create(ctx, { items: [{ kind: "upload", name: "gone.mp3", sizeBytes: 3 }] });
    expect(again.body.created[0]).toMatchObject({ meetingId: id, state: "uploading", receivedBytes: 0 });
  });

  it("lists this person's imports of the last week, newest first, with the sources", async () => {
    const res = await handlers.listImports(other);
    const body = (await res.json()) as any;
    expect(body.sources.upload.maxBytes).toBe(IMPORT_MAX_BYTES);
    expect(body.sources.drive).toMatchObject({ configured: true, connected: false });
    expect(body.sources.drive.connectUrl).toContain("/api/meetings/import/drive/connect");
    expect(body.imports.every((i: any) => typeof i.meetingId === "string")).toBe(true);
    const times = body.imports.map((i: any) => i.requestedAt);
    expect([...times].sort().reverse()).toEqual(times);

    const mine = (await (await handlers.listImports(ctx)).json()) as any;
    const m = (await db.getMeetingById(mine.imports[0].meetingId))!;
    await db.upsertMeeting({ ...m, import: { ...m.import!, requestedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() } });
    const after = (await (await handlers.listImports(ctx)).json()) as any;
    expect(after.imports.map((i: any) => i.meetingId)).not.toContain(m.id);
  });
});

describe("base64", () => {
  it("writes the file as the upload and queues it", async () => {
    const res = await handlers.importFromBase64(ctx, { fileBase64: Buffer.from("voice memo bytes").toString("base64"), fileName: "memo.m4a", title: "Memo" });
    const body = (await res.json()) as any;
    expect(body.created[0]).toMatchObject({ title: "Memo", state: "queued", receivedBytes: 16 });
    const id = body.created[0].meetingId;
    expect((await readFile(join(scratchRoot, id, "upload.bin"))).toString()).toBe("voice memo bytes");
    expect(mocks.enqueue).toHaveBeenCalledWith(id);
    const twice = await handlers.importFromBase64(ctx, { fileBase64: Buffer.from("voice memo bytes").toString("base64"), fileName: "memo.m4a" });
    expect(((await twice.json()) as any).existing[0].meetingId).toBe(id);
  });

  it("refuses an empty file and one past the limit", async () => {
    expect((await handlers.importFromBase64(ctx, { fileBase64: "", fileName: "a.mp3" })).status).toBe(400);
    const huge = "A".repeat(Math.ceil((handlers.IMPORT_BASE64_MAX_BYTES * 4) / 3) + 8);
    expect((await handlers.importFromBase64(ctx, { fileBase64: huge, fileName: "a.mp3" })).status).toBe(413);
  });
});

describe("the playground", () => {
  it("takes no imports at all, whichever door", async () => {
    process.env.PLAYGROUND_MODE = "on";
    for (const res of [
      await handlers.createImports(ctx, post({ items: [{ kind: "upload", name: "a.mp3", sizeBytes: 5 }] })),
      await handlers.listImports(ctx),
      await handlers.retryImport(ctx, "m_x"),
      await handlers.importFromBase64(ctx, { fileBase64: "AAAA", fileName: "a.mp3" }),
      handlers.connectDrive()!,
    ]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error).toBe(handlers.PLAYGROUND_IMPORT_REFUSAL);
    }
  });
});

describe("ARCTIC_IMPORTS=off", () => {
  it("takes no imports at all, whichever door", async () => {
    process.env.ARCTIC_IMPORTS = "off";
    for (const res of [
      await handlers.createImports(ctx, post({ items: [{ kind: "upload", name: "a.mp3", sizeBytes: 5 }] })),
      await handlers.listImports(ctx),
      await handlers.retryImport(ctx, "m_x"),
      await handlers.importFromBase64(ctx, { fileBase64: "AAAA", fileName: "a.mp3" }),
      handlers.connectDrive()!,
    ]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error).toBe(handlers.IMPORTS_OFF_REFUSAL);
    }
  });
});

describe("drive connections", () => {
  it("stores tokens encrypted and reads them back, and a new consent clears needs-reconnect", async () => {
    const conn = { userId: ctx.userId, orgId: ctx.orgId, googleEmail: ctx.email, refreshToken: "rt-secret", accessToken: "at-secret", tokenExpiry: "2030-01-01T00:00:00.000Z", grantedScopes: ["https://www.googleapis.com/auth/drive.readonly"] };
    await db.upsertDriveConnection(conn);
    const [raw] = await sql`select refresh_token, access_token from drive_connections where user_id = ${ctx.userId}`;
    expect(raw.refresh_token).not.toContain("rt-secret");
    expect(raw.access_token).not.toContain("at-secret");
    expect(await db.getDriveConnection(ctx.userId)).toMatchObject({ refreshToken: "rt-secret", accessToken: "at-secret", needsReconnectAt: null });
    await db.markDriveNeedsReconnect(ctx.userId);
    expect((await db.getDriveConnection(ctx.userId))?.needsReconnectAt).toBeTruthy();
    expect((await (await handlers.listImports(ctx)).json() as any).sources.drive).toMatchObject({ connected: false, needsReconnect: true, email: ctx.email });
    await db.upsertDriveConnection(conn);
    expect((await db.getDriveConnection(ctx.userId))?.needsReconnectAt).toBeNull();
    expect((await (await handlers.listImports(ctx)).json() as any).sources.drive).toMatchObject({ connected: true });
    await db.updateDriveAccessToken(ctx.userId, "at-2", "2031-01-01T00:00:00.000Z");
    expect(await db.getDriveConnection(ctx.userId)).toMatchObject({ accessToken: "at-2", refreshToken: "rt-secret" });
    await handlers.disconnectDrive(ctx);
    expect(await db.getDriveConnection(ctx.userId)).toBeNull();
  });
});

describe("create: attendees and made-up titles", () => {
  const up = (name: string, extra: Record<string, unknown> = {}) => ({ kind: "upload", name, sizeBytes: 11, ...extra });

  it("lands the attendees as invitedAttendees: lower-cased, deduped, members by domain, a known user linked", async () => {
    const { status, body } = await create(ctx, {
      items: [up("attendees-one.m4a")],
      attendees: ["  Ada@Client.COM ", "ada@client.com", "u_other@codefox.ai", "Bob@Codefox.ai"],
    });
    expect(status).toBe(200);
    const m = await db.getMeetingById(body.created[0].meetingId);
    expect(m?.invitedAttendees?.map((a) => a.email)).toEqual(["ada@client.com", "u_other@codefox.ai", "bob@codefox.ai"]);
    expect(m?.invitedAttendees?.every((a) => a.responseStatus === "accepted")).toBe(true);
    expect(m?.invitedAttendees?.map((a) => a.isOrgMember)).toEqual([false, true, true]);
    expect(m?.invitedAttendees?.[0].userId).toBeUndefined();
    expect(m?.invitedAttendees?.[1].userId).toBe(other.userId);
    expect(m?.invitedAttendees?.[2].userId).toBeUndefined();
  });

  it("gives every recording of the request the same attendees, and none when none are named", async () => {
    const two = await create(ctx, { items: [up("attendees-a.m4a"), up("attendees-b.m4a")], attendees: ["x@client.com"] });
    for (const c of two.body.created) {
      expect((await db.getMeetingById(c.meetingId))?.invitedAttendees?.map((a) => a.email)).toEqual(["x@client.com"]);
    }
    const none = await create(ctx, { items: [up("attendees-c.m4a")], attendees: [] });
    expect((await db.getMeetingById(none.body.created[0].meetingId))?.invitedAttendees).toBeUndefined();
  });

  it("refuses a malformed attendee list with a 400 and creates nothing", async () => {
    const { IMPORT_MAX_ATTENDEES } = await import("./contract");
    const count = async () => Number((await sql`select count(*)::int as n from meetings where data->>'title' like 'Refused%'`)[0].n);
    const before = await count();
    const bad: unknown[] = [
      "a@b.com",
      { 0: "a@b.com" },
      ["not an email"],
      ["a@b.com", 7],
      Array.from({ length: IMPORT_MAX_ATTENDEES + 1 }, (_, i) => `p${i}@client.com`),
    ];
    for (const attendees of bad) {
      const res = await create(ctx, { items: [up("Refused.m4a")], attendees });
      expect(res.status).toBe(400);
    }
    expect(await count()).toBe(before);
    const ok = await create(ctx, {
      items: [up("attendees-max.m4a")],
      attendees: Array.from({ length: IMPORT_MAX_ATTENDEES }, (_, i) => `p${i}@client.com`),
    });
    expect(ok.status).toBe(200);
  });

  it("marks a camera-named upload and a recorded voice memo for naming from the transcript", async () => {
    const cam = await create(ctx, { items: [up("VID_20231012_143301.mp4")] });
    const camMeeting = await db.getMeetingById(cam.body.created[0].meetingId);
    expect(camMeeting?.import?.autoTitleFrom).toBe(camMeeting?.title);

    const voice = await create(ctx, { items: [up("Voice recording, 3 Mar 2026.webm", { recorded: true })] });
    const voiceMeeting = await db.getMeetingById(voice.body.created[0].meetingId);
    expect(voiceMeeting?.import?.kind).toBe("recording");
    expect(voiceMeeting?.import?.autoTitleFrom).toBe(voiceMeeting?.title);
  });

  it("leaves a title the person gave, and a real file name, alone", async () => {
    const titled = await create(ctx, { items: [up("VID_20231012_150000.mp4")], title: "Board call" });
    expect((await db.getMeetingById(titled.body.created[0].meetingId))?.import?.autoTitleFrom).toBeUndefined();
    const named = await create(ctx, { items: [up("Quarterly_planning_review.m4a")] });
    expect((await db.getMeetingById(named.body.created[0].meetingId))?.import?.autoTitleFrom).toBeUndefined();
  });
});
