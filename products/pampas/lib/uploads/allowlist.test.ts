import { describe, expect, it } from "vitest";
import { DEFAULT_EXTENSIONS, admitType, extensionOf, mimeMismatch, sanitizeFilename } from "./allowlist";

describe("DEFAULT_EXTENSIONS", () => {
  it("carries the document/media set but never svg, executables or html", () => {
    for (const ext of ["jpg", "png", "heic", "pdf", "docx", "csv", "zip", "mp4", "json"]) expect(DEFAULT_EXTENSIONS.has(ext)).toBe(true);
    for (const ext of ["svg", "exe", "html", "js", "sh", "bat"]) expect(DEFAULT_EXTENSIONS.has(ext)).toBe(false);
  });
});

describe("extensionOf", () => {
  it("lowercases the last extension and treats dotfiles/no-dot names as extensionless", () => {
    expect(extensionOf("photo.PNG")).toBe("png");
    expect(extensionOf("archive.tar.gz")).toBe("gz");
    expect(extensionOf("noext")).toBe(null);
    expect(extensionOf(".env")).toBe(null);
    expect(extensionOf("trailing.")).toBe(null);
  });
});

describe("sanitizeFilename", () => {
  it("strips path separators and control characters", () => {
    const s = sanitizeFilename("../../etc/passwd");
    expect(s).not.toContain("/");
    expect(s).not.toContain("\\");
    expect(sanitizeFilename("..\\windows\\cmd.exe")).not.toContain("\\");
    expect(sanitizeFilename("a\u0000b\u001fc.txt")).toBe("abc.txt");
    expect(sanitizeFilename("my report.pdf")).toBe("my report.pdf"); // spaces are legitimate
  });
  it("collapses to at most 200 chars and never returns empty", () => {
    expect(sanitizeFilename("x".repeat(500)).length).toBeLessThanOrEqual(200);
    expect(sanitizeFilename("")).toBe("file");
    expect(sanitizeFilename("\u0000\u0001")).toBe("file");
  });
});

describe("admitType", () => {
  it("admits default-allowlisted extensions with no accept", () => {
    expect(admitType("cv.pdf", "application/pdf", undefined)).toEqual({ ok: true });
    expect(admitType("pic.png", "image/png", undefined)).toEqual({ ok: true });
  });
  it("refuses svg by default but allows it when accept lists .svg explicitly", () => {
    expect(admitType("logo.svg", "image/svg+xml", undefined)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(admitType("logo.svg", "image/svg+xml", ["image/*"])).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(admitType("logo.svg", "image/svg+xml", [".svg"])).toEqual({ ok: true });
  });
  it("refuses executables/html even with a declared benign mime", () => {
    expect(admitType("run.exe", "application/pdf", undefined)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(admitType("page.html", "text/plain", undefined)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(admitType("noext", "application/pdf", undefined)).toEqual({ ok: false, code: "upload_type_mismatch" });
  });
  it("honors .ext accept entries", () => {
    expect(admitType("cv.pdf", "application/pdf", [".pdf"])).toEqual({ ok: true });
    expect(admitType("pic.png", "image/png", [".pdf"])).toEqual({ ok: false, code: "upload_type_mismatch" });
  });
  it("honors exact-mime accept entries", () => {
    expect(admitType("cv.pdf", "application/pdf", ["application/pdf"])).toEqual({ ok: true });
    expect(admitType("cv.pdf", "text/plain", ["application/pdf"])).toEqual({ ok: false, code: "upload_type_mismatch" });
  });
  it("honors type/* accept entries", () => {
    expect(admitType("pic.png", "image/png", ["image/*"])).toEqual({ ok: true });
    expect(admitType("cv.pdf", "application/pdf", ["image/*"])).toEqual({ ok: false, code: "upload_type_mismatch" });
  });
  it("accept-listed extensions extend the default allowlist", () => {
    expect(admitType("notes.tex", "text/x-tex", undefined)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(admitType("notes.tex", "text/x-tex", [".tex"])).toEqual({ ok: true });
  });
});

describe("mimeMismatch", () => {
  it("passes when nothing was sniffed (text-likes sniff nothing)", () => {
    expect(mimeMismatch("text/plain", null)).toBe(false);
  });
  it("treats heic/heif as one equivalence family", () => {
    expect(mimeMismatch("image/heic", "image/heif")).toBe(false);
    expect(mimeMismatch("image/heif", "image/heic")).toBe(false);
  });
  it("treats a cfb sniff as matching every legacy Office declared mime", () => {
    expect(mimeMismatch("application/msword", "application/x-cfb")).toBe(false);
    expect(mimeMismatch("application/vnd.ms-excel", "application/x-cfb")).toBe(false);
    expect(mimeMismatch("application/vnd.ms-powerpoint", "application/x-cfb")).toBe(false);
  });
  it("treats a zip sniff as matching OOXML and ODF declared mimes", () => {
    expect(mimeMismatch("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip")).toBe(false);
    expect(mimeMismatch("application/vnd.oasis.opendocument.text", "application/zip")).toBe(false);
  });
  it("never lets the container families leak past their members", () => {
    expect(mimeMismatch("application/pdf", "application/zip")).toBe(true);
    expect(mimeMismatch("application/pdf", "application/x-cfb")).toBe(true);
  });
  it("compares exactly otherwise", () => {
    expect(mimeMismatch("image/png", "image/png")).toBe(false);
    expect(mimeMismatch("application/pdf", "image/png")).toBe(true);
    expect(mimeMismatch("image/png", "image/jpeg")).toBe(true);
  });
});
