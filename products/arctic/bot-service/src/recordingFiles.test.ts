import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listRecordings, recordingPath, removeRecording } from "./recordingFiles.js";

describe("recordingPath", () => {
  it("maps a minted stem to its mp4, with or without the extension", () => {
    expect(recordingPath("/rec", "bot_1-abc123")).toBe("/rec/bot_1-abc123.mp4");
    expect(recordingPath("/rec", "bot_1.mp4")).toBe("/rec/bot_1.mp4");
  });

  it("refuses anything that could leave the directory", () => {
    expect(recordingPath("/rec", "../etc/passwd")).toBeNull();
    expect(recordingPath("/rec", "a/b")).toBeNull();
    expect(recordingPath("/rec", "")).toBeNull();
  });
});

describe("removeRecording", () => {
  it("deletes the file, then reports a repeat as absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "rec-"));
    const path = join(dir, "bot_1-abc.mp4");
    writeFileSync(path, "mp4 bytes");
    expect(removeRecording(path)).toBe("removed");
    expect(existsSync(path)).toBe(false);
    expect(removeRecording(path)).toBe("absent");
  });
});

describe("listRecordings", () => {
  it("lists mp4 stems with their age, skipping anything else", () => {
    const dir = mkdtempSync(join(tmpdir(), "rec-"));
    writeFileSync(join(dir, "bot_1-abc.mp4"), "x");
    writeFileSync(join(dir, "notes.txt"), "x");
    writeFileSync(join(dir, "bad name.mp4"), "x");
    const list = listRecordings(dir);
    expect(list.map((r) => r.stem)).toEqual(["bot_1-abc"]);
    expect(list[0].mtimeMs).toBeGreaterThan(0);
  });

  it("answers an empty list for a directory that was never created", () => {
    expect(listRecordings(join(tmpdir(), "never-made-" + Date.now()))).toEqual([]);
  });
});
