import { describe, expect, it } from "vitest";
import {
  classifyImportUrl,
  driveSourceKey,
  isImportableMime,
  isPlaceholderTitle,
  linkSourceKey,
  titleFromFileName,
  uploadSourceKey,
} from "./sources";

const ID = "dQw4w9WgXcQ";
const yt = { type: "youtube", videoId: ID, url: `https://www.youtube.com/watch?v=${ID}` };

describe("classifyImportUrl", () => {
  it("refuses empty, malformed, http and other schemes", () => {
    expect(classifyImportUrl("  ")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("not a url")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("http://example.com/a.mp3")).toEqual({ type: "invalid", error: "Use an https link." });
    expect(classifyImportUrl("ftp://example.com/a.mp3")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("javascript:alert(1)")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("https://user:pw@example.com/a.mp3")).toMatchObject({ type: "invalid" });
  });

  it("reads Drive files and folders in every link shape", () => {
    for (const u of [
      "https://drive.google.com/file/d/abc_123-X/view?usp=sharing",
      "https://drive.google.com/file/u/0/d/abc_123-X/view",
      "https://drive.google.com/open?id=abc_123-X",
      "https://drive.google.com/uc?id=abc_123-X&export=download",
    ]) {
      expect(classifyImportUrl(u)).toEqual({ type: "drive-file", fileId: "abc_123-X" });
    }
    for (const u of [
      "https://drive.google.com/drive/folders/fold_1-Z?usp=sharing",
      "https://drive.google.com/drive/u/2/folders/fold_1-Z",
      "https://drive.google.com/drive/mobile/folders/fold_1-Z",
    ]) {
      expect(classifyImportUrl(u)).toEqual({ type: "drive-folder", folderId: "fold_1-Z" });
    }
    expect(classifyImportUrl("https://drive.google.com/drive/my-drive")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("https://drive.google.com/open?id=bad%20id")).toMatchObject({ type: "invalid" });
  });

  it("refuses a Google document", () => {
    expect(classifyImportUrl("https://docs.google.com/document/d/abc/edit")).toMatchObject({ type: "invalid" });
  });

  it("reads YouTube videos in every shape, and a video inside a list is the video", () => {
    for (const u of [
      `https://www.youtube.com/watch?v=${ID}`,
      `https://youtube.com/watch?v=${ID}&t=30s`,
      `https://m.youtube.com/watch?v=${ID}`,
      `https://music.youtube.com/watch?v=${ID}`,
      `https://www.youtube.com/shorts/${ID}`,
      `https://www.youtube.com/live/${ID}?feature=share`,
      `https://www.youtube.com/embed/${ID}`,
      `https://youtu.be/${ID}?si=x`,
      `https://www.youtube.com/watch?v=${ID}&list=PLabc123`,
    ]) {
      expect(classifyImportUrl(u)).toEqual(yt);
    }
  });

  it("reads a YouTube playlist and refuses bad ids", () => {
    expect(classifyImportUrl("https://www.youtube.com/playlist?list=PLabc_123-x")).toEqual({
      type: "youtube-playlist",
      listId: "PLabc_123-x",
      url: "https://www.youtube.com/playlist?list=PLabc_123-x",
    });
    expect(classifyImportUrl("https://www.youtube.com/watch?v=short")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("https://www.youtube.com/watch?v=" + "a".repeat(12))).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("https://www.youtube.com/@someone")).toMatchObject({ type: "invalid" });
    expect(classifyImportUrl("https://youtu.be/")).toMatchObject({ type: "invalid" });
  });

  it("reads Vimeo and Loom", () => {
    const vimeo = { type: "hosted", site: "vimeo", id: "123456", url: "https://vimeo.com/123456" };
    expect(classifyImportUrl("https://vimeo.com/123456")).toEqual(vimeo);
    expect(classifyImportUrl("https://vimeo.com/123456?share=copy")).toEqual(vimeo);
    expect(classifyImportUrl("https://player.vimeo.com/video/123456?h=abc")).toEqual(vimeo);
    expect(classifyImportUrl("https://vimeo.com/channels/staffpicks")).toMatchObject({ type: "invalid" });
    const loom = { type: "hosted", site: "loom", id: "abc123DEF", url: "https://www.loom.com/share/abc123DEF" };
    expect(classifyImportUrl("https://www.loom.com/share/abc123DEF?sid=1")).toEqual(loom);
    expect(classifyImportUrl("https://loom.com/share/abc123DEF")).toEqual(loom);
    expect(classifyImportUrl("https://www.loom.com/looms/videos")).toMatchObject({ type: "invalid" });
  });

  it("turns a Dropbox share link into a download and leaves other hosts direct", () => {
    expect(classifyImportUrl("https://www.dropbox.com/s/abc/talk.m4a?dl=0")).toEqual({
      type: "direct",
      url: "https://www.dropbox.com/s/abc/talk.m4a?dl=1",
    });
    expect(classifyImportUrl("https://www.dropbox.com/s/abc/talk.m4a")).toEqual({
      type: "direct",
      url: "https://www.dropbox.com/s/abc/talk.m4a?dl=1",
    });
    expect(classifyImportUrl("https://example.com/a/b.mp3")).toEqual({ type: "direct", url: "https://example.com/a/b.mp3" });
  });
});

describe("source keys and names", () => {
  it("keys links by what they are", () => {
    expect(linkSourceKey(yt as never)).toBe(`youtube:${ID}`);
    expect(linkSourceKey({ type: "hosted", site: "vimeo", id: "9", url: "https://vimeo.com/9" })).toBe("vimeo:9");
    expect(linkSourceKey({ type: "hosted", site: "loom", id: "x1", url: "https://www.loom.com/share/x1" })).toBe("loom:x1");
    expect(linkSourceKey({ type: "direct", url: "https://EXAMPLE.com/a.mp3#t=5" })).toBe("link:https://example.com/a.mp3");
  });

  it("keys Drive and uploads", () => {
    expect(driveSourceKey("abc")).toBe("drive:abc");
    expect(uploadSourceKey("a.m4a", 10, "2026-01-01T00:00:00.000Z")).toBe("upload:a.m4a:10:2026-01-01T00:00:00.000Z");
    expect(uploadSourceKey("a.m4a", 10)).toBe("upload:a.m4a:10:");
  });

  it("makes a title from a file name", () => {
    expect(titleFromFileName("Team sync.m4a")).toBe("Team sync");
    expect(titleFromFileName("a.b.mp4")).toBe("a.b");
    expect(titleFromFileName("folder/weekly.WAV")).toBe("weekly");
    expect(titleFromFileName("   ")).toBe("Imported recording");
    expect(titleFromFileName(".mp3")).toBe("Imported recording");
  });

  it("tells a machine-made title from a name a person gave", () => {
    for (const t of ["Voice recording, 27 Nov 2026, 10:14", "Imported recording", "", "VID_20231012_143301", "IMG_1234", "PXL_20240101_090000123", "Recording 12", "New Recording 3", "2023-10-12 14-33-01", "audio1", "zoom_0", "GMT20231012-140000", "Untitled"]) {
      expect(isPlaceholderTitle(t), t).toBe(true);
    }
    for (const t of ["Weekly product sync 2026-10-14", "Client call notes", "Q3 roadmap review", "Recording studio tour", "Meeting with Acme", "Voices of customers"]) {
      expect(isPlaceholderTitle(t), t).toBe(false);
    }
  });

  it("accepts audio and video types only", () => {
    expect(isImportableMime("audio/mpeg")).toBe(true);
    expect(isImportableMime("video/mp4")).toBe(true);
    expect(isImportableMime("application/pdf")).toBe(false);
    expect(isImportableMime("")).toBe(false);
  });
});
