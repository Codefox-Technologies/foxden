import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readUploadToken } from "./import/upload-token";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult } from "./mcp-server";

vi.mock("server-only", () => ({}));

/**
 * The import tools (mcp-parity.json): each runs lib/import/handlers.ts as the
 * caller. Here only what the tool adds matters: the request it builds from its
 * arguments, the session it passes, and how the answer reaches the agent.
 */

const json = (body: unknown, status = 200) => Response.json(body, { status });

const handlers = vi.hoisted(() => ({
  createImports: vi.fn(),
  importFromBase64: vi.fn(),
  listImports: vi.fn(),
  resolveImportSources: vi.fn(),
  retryImport: vi.fn(),
  disconnectDrive: vi.fn(),
  IMPORT_BASE64_MAX_BYTES: 18 * 1024 * 1024,
}));
vi.mock("./import/handlers", () => handlers);

const { importsToolset } = await import("./mcp-imports");

const ellis: McpAuthCtx = {
  userId: "usr_ellis",
  orgId: "org_codefox_ai",
  email: "ellis@codefox.ai",
  role: "member",
  clientName: "Claude",
  tokenId: "mct_1",
};
const session = { userId: "usr_ellis", orgId: "org_codefox_ai", role: "member", email: "ellis@codefox.ai" };

const call = (name: string, args: Record<string, unknown> = {}) => {
  const tool = importsToolset.find((t) => t.def.name === name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  return tool.handler(ellis, args);
};
const text = (r: McpToolResult) => r.content.map((c) => ("text" in c ? c.text : "")).join("\n");
const answer = (r: McpToolResult) => JSON.parse(text(r));

const none = { created: [], existing: [], rejected: [] };

beforeEach(() => {
  for (const fn of Object.values(handlers)) if (typeof fn === "function") fn.mockReset();
});

describe("import_recordings", () => {
  it("sends links as url items, with the title, date and sharing, and explains the follow-up", async () => {
    handlers.createImports.mockResolvedValue(json({ ...none, created: [{ meetingId: "m_1", state: "queued" }] }));
    const r = await call("import_recordings", {
      urls: [" https://youtu.be/abc "],
      title: "Kickoff",
      started_at: "2026-11-20T14:00:00Z",
      visibility: "private",
    });
    const [ses, req] = handlers.createImports.mock.calls[0]!;
    expect(ses).toEqual(session);
    expect((req as Request).method).toBe("POST");
    expect(await (req as Request).json()).toEqual({
      items: [{ kind: "url", url: "https://youtu.be/abc" }],
      title: "Kickoff",
      startedAt: "2026-11-20T14:00:00Z",
      visibility: "private",
    });
    const out = answer(r);
    expect(out.created).toEqual([{ meetingId: "m_1", state: "queued" }]);
    expect(out.message).toMatch(/list_recording_imports/);
    expect(out.message).toMatch(/retry_recording_import/);
    expect(out.message).not.toMatch(/connect Google Drive/);
  });

  it("hands a base64 file to importFromBase64 under the caller's session", async () => {
    handlers.importFromBase64.mockResolvedValue(json({ ...none, created: [{ meetingId: "m_2", state: "queued" }] }));
    const r = await call("import_recordings", { file: "QUJD", file_name: " standup.m4a ", mime_type: "audio/mp4", title: "Standup" });
    expect(handlers.importFromBase64).toHaveBeenCalledWith(session, {
      fileBase64: "QUJD",
      fileName: "standup.m4a",
      mimeType: "audio/mp4",
      title: "Standup",
    });
    expect(handlers.createImports).not.toHaveBeenCalled();
    expect(answer(r).created[0].meetingId).toBe("m_2");
  });

  it("passes the attendees to both routes, and a bad list is the route's refusal", async () => {
    handlers.createImports.mockResolvedValue(json({ ...none }));
    await call("import_recordings", { urls: ["https://a.test/x.mp3"], attendees: ["ada@client.com"] });
    expect(await (handlers.createImports.mock.calls[0]![1] as Request).json()).toMatchObject({ attendees: ["ada@client.com"] });

    handlers.importFromBase64.mockResolvedValue(json({ ...none }));
    await call("import_recordings", { file: "QUJD", file_name: "x.m4a", attendees: ["ada@client.com"] });
    expect(handlers.importFromBase64).toHaveBeenCalledWith(session, expect.objectContaining({ attendees: ["ada@client.com"] }));

    handlers.createImports.mockResolvedValue(json({ error: "attendees must be a list of up to 50 email addresses" }, 400));
    const bad = await call("import_recordings", { urls: ["https://a.test/x.mp3"], attendees: "ada@client.com" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("attendees must be a list");
  });

  it("tells the agent to have the person connect Drive when the server says it is not connected", async () => {
    handlers.createImports.mockResolvedValue(
      json({ ...none, rejected: [{ input: "https://drive.google.com/file/d/x/view", error: "Connect Google Drive first." }] }),
    );
    const r = await call("import_recordings", { urls: ["https://drive.google.com/file/d/x/view"] });
    expect(answer(r).message).toMatch(/connect Google Drive in the web app/);
  });

  it("asks for exactly one of urls or file, and file_name with a file, before reaching the routes", async () => {
    expect(text(await call("import_recordings", {}))).toMatch(/exactly one of urls/);
    expect(text(await call("import_recordings", { urls: ["https://a.test/x.mp3"], file: "QUJD", file_name: "x.mp3" }))).toMatch(/exactly one of urls/);
    expect(text(await call("import_recordings", { file: "QUJD" }))).toMatch(/file_name is required/);
    expect(text(await call("import_recordings", { urls: [] }))).toMatch(/non-empty list/);
    expect(text(await call("import_recordings", { urls: ["https://a.test/x.mp3"], visibility: "everyone" }))).toMatch(/visibility must be one of/);
    expect(handlers.createImports).not.toHaveBeenCalled();
    expect(handlers.importFromBase64).not.toHaveBeenCalled();
  });

  it("turns a refusal into the route's sentence, its status and the next step", async () => {
    handlers.importFromBase64.mockResolvedValue(json({ error: "A file handed over as base64 is at most 18 MB." }, 413));
    const r = await call("import_recordings", { file: "QUJD", file_name: "big.wav" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("at most 18 MB");
    expect(text(r)).toContain("HTTP 413");
  });
});

describe("the read tools", () => {
  it("list_recording_imports returns the route's sources and imports for the caller", async () => {
    handlers.listImports.mockResolvedValue(json({ sources: { drive: { connected: false } }, imports: [] }));
    const r = await call("list_recording_imports");
    expect(handlers.listImports).toHaveBeenCalledWith(session);
    expect(answer(r)).toEqual({ sources: { drive: { connected: false } }, imports: [] });
  });

  it("preview_recording_import posts the links to resolve and imports nothing", async () => {
    handlers.resolveImportSources.mockResolvedValue(json({ items: [{ key: "drive:1" }], errors: [] }));
    const r = await call("preview_recording_import", { urls: ["https://drive.google.com/drive/folders/f"] });
    const [ses, req] = handlers.resolveImportSources.mock.calls[0]!;
    expect(ses).toEqual(session);
    expect(new URL((req as Request).url).pathname).toBe("/api/meetings/import/resolve");
    expect(await (req as Request).json()).toEqual({ urls: ["https://drive.google.com/drive/folders/f"] });
    expect(handlers.createImports).not.toHaveBeenCalled();
    expect(answer(r).items).toEqual([{ key: "drive:1" }]);
  });

  it("preview_recording_import needs urls", async () => {
    expect(text(await call("preview_recording_import", {}))).toMatch(/urls is required/);
    expect(handlers.resolveImportSources).not.toHaveBeenCalled();
  });
});

describe("retry_recording_import", () => {
  it("retries the named meeting as the caller", async () => {
    handlers.retryImport.mockResolvedValue(json({ import: { meetingId: "m_9", state: "queued" } }));
    const r = await call("retry_recording_import", { meeting_id: " m_9 " });
    expect(handlers.retryImport).toHaveBeenCalledWith(session, "m_9");
    expect(answer(r).import.state).toBe("queued");
  });

  it("explains a refusal and asks for the id", async () => {
    handlers.retryImport.mockResolvedValue(json({ error: "Only an import that failed can be run again." }, 409));
    expect(text(await call("retry_recording_import", { meeting_id: "m_9" }))).toMatch(/failed can be run again\. \(HTTP 409\.\)/);
    expect(text(await call("retry_recording_import", {}))).toMatch(/meeting_id is required/);
  });
});

describe("disconnect_google_drive", () => {
  it("disconnects the caller's Drive and says how to connect again", async () => {
    handlers.disconnectDrive.mockResolvedValue(json({ ok: true }));
    const r = await call("disconnect_google_drive", { provider: "google" });
    expect(handlers.disconnectDrive).toHaveBeenCalledWith(session);
    expect(answer(r).message).toMatch(/Connect in the web app/);
  });

  it("declares its confirm gate on provider", () => {
    const def = importsToolset.find((t) => t.def.name === "disconnect_google_drive")!.def;
    expect(def.confirm).toEqual({ arg: "provider" });
  });

  it("refuses another provider without calling the route", async () => {
    expect((await call("disconnect_google_drive", { provider: "microsoft" })).isError).toBe(true);
    expect(handlers.disconnectDrive).not.toHaveBeenCalled();
  });
});

describe("upload_recording", () => {
  const SECRET = "a-session-secret-of-at-least-32-chars-0123456789abcdef";
  const env = { APP_URL: process.env.APP_URL, AUTH_SECRET: process.env.AUTH_SECRET };
  beforeEach(() => {
    process.env.APP_URL = "https://meet.codefox.test/";
    process.env.AUTH_SECRET = SECRET;
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const uploading = { meetingId: "m_up", state: "uploading", receivedBytes: 0, sizeBytes: 734003200 };

  it("starts the screen's upload import and answers an address bound to that import and its owner", async () => {
    handlers.createImports.mockResolvedValue(json({ ...none, created: [uploading] }));
    const r = await call("upload_recording", {
      file_name: "Client call.mp4",
      size_bytes: 734003200,
      mime_type: "video/mp4",
      last_modified: "2026-11-20T15:04:00Z",
      title: "Client call",
      visibility: "private",
      attendees: ["dana@acme.test"],
    });
    const [ses, req] = handlers.createImports.mock.calls[0]!;
    expect(ses).toEqual(session);
    expect(await (req as Request).json()).toEqual({
      items: [{ kind: "upload", name: "Client call.mp4", sizeBytes: 734003200, mimeType: "video/mp4", lastModified: "2026-11-20T15:04:00Z" }],
      title: "Client call",
      visibility: "private",
      attendees: ["dana@acme.test"],
    });
    const out = answer(r);
    expect(out.meeting_id).toBe("m_up");
    expect(out.chunk_bytes).toBe(8 * 1024 * 1024);
    expect(out.received_bytes).toBe(0);
    const prefix = "https://meet.codefox.test/api/meetings/import/upload/";
    expect(out.upload_url.startsWith(prefix)).toBe(true);
    expect(readUploadToken(out.upload_url.slice(prefix.length), SECRET)).toEqual({
      meetingId: "m_up",
      userId: "usr_ellis",
      orgId: "org_codefox_ai",
    });
    expect(out.command).toContain("off=0");
    expect(out.command).toContain(`f='Client call.mp4'`);
    expect(out.message).toMatch(/409/);
  });

  it("resumes an upload this person started before from the bytes the server holds", async () => {
    handlers.createImports.mockResolvedValue(json({ ...none, existing: [{ ...uploading, receivedBytes: 16777216 }] }));
    const out = answer(await call("upload_recording", { file_name: "Client call.mp4", size_bytes: 734003200 }));
    expect(out.meeting_id).toBe("m_up");
    expect(out.received_bytes).toBe(16777216);
    expect(out.command).toContain("off=16777216");
  });

  it("hands out no address for a recording imported before", async () => {
    handlers.createImports.mockResolvedValue(json({ ...none, existing: [{ meetingId: "m_old", state: "done" }] }));
    const out = answer(await call("upload_recording", { file_name: "standup.m4a", size_bytes: 1024 }));
    expect(out.upload_url).toBeUndefined();
    expect(out.message).toMatch(/imported before \(meeting m_old, done\)/);
  });

  it("passes on what the route refused, and checks its arguments before calling it", async () => {
    handlers.createImports.mockResolvedValue(json({ ...none, rejected: [{ input: "huge.mov", error: "This file is larger than 5 GB." }] }));
    const refused = await call("upload_recording", { file_name: "huge.mov", size_bytes: 6 * 1024 ** 3 });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/larger than 5 GB\. Nothing was imported\./);

    handlers.createImports.mockReset();
    expect(text(await call("upload_recording", { size_bytes: 10 }))).toMatch(/file_name is required/);
    expect(text(await call("upload_recording", { file_name: "a.m4a" }))).toMatch(/size_bytes is required/);
    expect(text(await call("upload_recording", { file_name: "a.m4a", size_bytes: 1.5 }))).toMatch(/size_bytes is required/);
    expect(text(await call("upload_recording", { file_name: "a.m4a", size_bytes: 10, visibility: "everyone" }))).toMatch(/visibility must be/);
    expect(handlers.createImports).not.toHaveBeenCalled();
  });

  it("starts nothing on a server that cannot sign an address or name its own", async () => {
    delete process.env.AUTH_SECRET;
    const r = await call("upload_recording", { file_name: "a.m4a", size_bytes: 10 });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/AUTH_SECRET/);
    expect(handlers.createImports).not.toHaveBeenCalled();
  });
});
