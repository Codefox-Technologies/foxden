import { describe, expect, it } from "vitest";
import { byPathAlone, isFolderMedia, isMedia, keptPaths, keptType, scansAsText, scanText, unnamedPaths } from "./parse";

describe("what a version keeps of its folder (keptPaths)", () => {
  const named = new Set(["css/site.css", "img/logo.png"]);
  const before = ["css/site.css", "img/logo.png", "img/spare.png", "README.md"];

  it("adds to the folder of the version before, when it is given anything but the whole folder", () => {
    expect(keptPaths([], before, named, false)).toEqual(["README.md", "css/site.css", "img/logo.png", "img/spare.png"]);
    expect(keptPaths(["js/app.js", "img/logo.png"], before, named, false)).toEqual(["README.md", "css/site.css", "img/logo.png", "img/spare.png", "js/app.js"]);
  });

  it("is the zip, and of the version before only what the page still names and the zip left out", () => {
    expect(keptPaths(["img/logo.png", "data.json"], before, named, true)).toEqual(["css/site.css", "data.json", "img/logo.png"]);
    expect(keptPaths(["a.txt"], [], new Set(), true)).toEqual(["a.txt"]);
  });

  it("lists as unnamed the scripts, stylesheets and fonts nothing names, and nothing else", () => {
    const kept = ["README.md", "a.woff2", "css/site.css", "css/spare.css", "img/spare.png", "js/app.js", "media/film.mp4"];
    expect(unnamedPaths(kept, named)).toEqual(["a.woff2", "css/spare.css", "js/app.js"]);
  });

  it("lists the pictures, video and audio nothing names, which answer at their paths all the same", () => {
    const kept = ["README.md", "a.woff2", "css/site.css", "img/logo.png", "img/spare.png", "js/app.js", "media/film.mp4", "media/words.vtt", "sound/a.mp3"];
    expect(byPathAlone(kept, named)).toEqual(["img/spare.png", "media/film.mp4", "sound/a.mp3"]);
    expect(byPathAlone(kept, new Set(kept))).toEqual([]);
    // Captions are media by hash where the HTML names them, and have no address by name.
    expect([isMedia("track"), isFolderMedia("track")]).toEqual([true, false]);
    expect(["image", "video", "audio"].every((c) => isFolderMedia(c as "image"))).toBe(true);
    expect(["font", "style", "script", "other"].some((c) => isFolderMedia(c as "font"))).toBe(false);
  });
});

describe("what a kept file is", () => {
  it("is its own kind, or opaque bytes of kind other, which a page is never served", () => {
    expect(keptType("img/a.PNG")).toEqual({ contentType: "image/png", category: "image" });
    expect(keptType("README.md")).toEqual({ contentType: "application/octet-stream", category: "other" });
    expect(keptType(".env")).toEqual({ contentType: "application/octet-stream", category: "other" });
    expect(["image", "video", "audio", "track"].every((c) => isMedia(c as never))).toBe(true);
    expect(["font", "style", "script", "other"].some((c) => isMedia(c as never))).toBe(false);
  });

  it("is read by the scan for credentials when it is text by its kind, or a file of no kind a page uses", () => {
    expect(scansAsText("script", "text/javascript")).toBe(true);
    expect(scansAsText("style", "text/css")).toBe(true);
    expect(scansAsText("track", "text/vtt")).toBe(true);
    expect(scansAsText("image", "image/svg+xml")).toBe(true);
    expect(scansAsText("other", "application/octet-stream")).toBe(true);
    // A picture, a film, sound and a font are not read: one that is not what its name says is held from an agent instead.
    for (const [kind, type] of [["image", "image/png"], ["video", "video/mp4"], ["audio", "audio/mpeg"], ["font", "font/woff2"]] as const) expect(scansAsText(kind, type)).toBe(false);
  });

  it("is read as UTF-16 where its head says so, and else as UTF-8, which keeps the ASCII of any single-byte text", () => {
    const key = "AKIAIOSFODNN7EXAMPLE";
    expect(scanText(Buffer.from(`key=${key}`))).toContain(key);
    expect(scanText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`key=${key}`, "utf16le")]))).toContain(key);
    expect(scanText(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(`key=${key}`, "utf16le").swap16()]))).toContain(key);
    // Windows-1252: the accented letter is no UTF-8, and the key is still there to find.
    expect(scanText(Buffer.concat([Buffer.from("# caf"), Buffer.from([0xe9]), Buffer.from(`\nkey=${key}`)]))).toContain(key);
  });
});
