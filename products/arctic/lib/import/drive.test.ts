import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ getFile: vi.fn(), list: vi.fn() }));
vi.mock("@codefox/shared/integrations/google-api", () => ({ driveGetFile: mocks.getFile, driveListFolder: mocks.list }));
vi.mock("../calendar", () => ({ calendarOAuthConfigured: () => true, refreshGoogleAccessToken: vi.fn() }));
vi.mock("../db", () => ({
  getDriveConnection: vi.fn(),
  markDriveNeedsReconnect: vi.fn(),
  updateDriveAccessToken: vi.fn(),
}));

const { DRIVE_FOLDER_MIME, DRIVE_SHORTCUT_MIME, DriveFileError, driveFailure, listDriveFolderMedia, resolveDriveFile } = await import("./drive");
const { ProviderApiError } = await import("@codefox/shared/integrations/errors");

const file = (id: string, mimeType: string, extra: Record<string, unknown> = {}) => ({ id, name: `${id}.bin`, mimeType, ...extra });

beforeEach(() => vi.resetAllMocks());

describe("resolveDriveFile", () => {
  it("follows a shortcut to its target and takes audio and video", async () => {
    mocks.getFile
      .mockResolvedValueOnce(file("S", DRIVE_SHORTCUT_MIME, { shortcutTargetId: "T" }))
      .mockResolvedValueOnce(file("T", "audio/mp4"));
    expect(await resolveDriveFile("tok", "S")).toMatchObject({ id: "T" });
  });

  it("refuses a document, and names a folder so the caller can expand it", async () => {
    mocks.getFile.mockResolvedValueOnce(file("D", "application/pdf"));
    await expect(resolveDriveFile("tok", "D")).rejects.toMatchObject({ kind: "not_media" });
    mocks.getFile.mockResolvedValueOnce(file("F", DRIVE_FOLDER_MIME));
    await expect(resolveDriveFile("tok", "F")).rejects.toBeInstanceOf(DriveFileError);
  });
});

describe("listDriveFolderMedia", () => {
  it("walks pages and sub-folders breadth-first, each id once, media only", async () => {
    mocks.getFile.mockResolvedValue(file("ROOT", DRIVE_FOLDER_MIME, { name: "Calls" }));
    mocks.list.mockImplementation(async (_t: string, folder: string, opts: { pageToken?: string }) => {
      if (folder === "ROOT" && !opts.pageToken) return { files: [file("a1", "audio/mpeg"), file("SUB", DRIVE_FOLDER_MIME, { name: "Old" })], nextPageToken: "p2" };
      if (folder === "ROOT") return { files: [file("a1", "audio/mpeg"), file("doc", "application/pdf"), file("v1", "video/mp4")] };
      if (folder === "SUB") return { files: [file("ROOT", DRIVE_FOLDER_MIME), file("a2", "audio/wav")] };
      return { files: [] };
    });
    const out = await listDriveFolderMedia("tok", "ROOT", { max: 10 });
    expect(out.files.map((f) => [f.file.id, f.folder])).toEqual([
      ["a1", "Calls"],
      ["v1", "Calls"],
      ["a2", "Old"],
    ]);
    expect(out.truncated).toBe(false);
    expect(out.name).toBe("Calls");
  });

  it("stops at max and says it left some out", async () => {
    mocks.getFile.mockResolvedValue(file("ROOT", DRIVE_FOLDER_MIME));
    mocks.list.mockResolvedValue({ files: [file("a", "audio/x"), file("b", "audio/x"), file("c", "audio/x")] });
    const out = await listDriveFolderMedia("tok", "ROOT", { max: 2 });
    expect(out.files).toHaveLength(2);
    expect(out.truncated).toBe(true);
  });

  it("goes no deeper than ten folders", async () => {
    mocks.getFile.mockResolvedValue(file("d0", DRIVE_FOLDER_MIME));
    mocks.list.mockImplementation(async (_t: string, folder: string) => {
      const depth = Number(folder.slice(1));
      return { files: [file(`d${depth + 1}`, DRIVE_FOLDER_MIME), file(`m${depth}`, "audio/x")] };
    });
    const out = await listDriveFolderMedia("tok", "d0", { max: 100 });
    expect(out.files).toHaveLength(11); // folders d0 to d10 each hold one recording
    expect(mocks.list).toHaveBeenCalledTimes(11);
  });
});

describe("driveFailure", () => {
  it("decides from the error kind, not its words", () => {
    const err = (kind: ConstructorParameters<typeof ProviderApiError>[1]) => new ProviderApiError("google", kind, 0, null, undefined, "x");
    expect(driveFailure(err("not_found")).retryable).toBe(false);
    expect(driveFailure(err("rate_limited")).retryable).toBe(true);
    expect(driveFailure(err("auth_revoked")).message).toBe("Google Drive needs to be connected again.");
  });
});
