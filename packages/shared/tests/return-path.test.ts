import { describe, expect, it } from "vitest";
import {
  clearedReturnCookieOptions,
  loginPathWithReturn,
  returnCookieOptions,
  safeReturnPath,
} from "../src/auth/return-path.ts";

describe("safeReturnPath", () => {
  it("keeps a same-origin relative path, query and fragment included", () => {
    expect(safeReturnPath("/")).toBe("/");
    expect(safeReturnPath("/documents/doc_1")).toBe("/documents/doc_1");
    expect(safeReturnPath("/deals/dl_1?tab=notes#next")).toBe("/deals/dl_1?tab=notes#next");
    expect(safeReturnPath("/oauth/authorize?client_id=c&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb")).toBe(
      "/oauth/authorize?client_id=c&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb",
    );
  });

  it("normalises dot segments that stay on this origin", () => {
    expect(safeReturnPath("/documents/../forms")).toBe("/forms");
  });

  it("refuses absolute URLs of any scheme", () => {
    for (const raw of [
      "https://evil.example/documents",
      "http://evil.example",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "mailto:a@b.c",
    ]) {
      expect(safeReturnPath(raw), raw).toBeNull();
    }
  });

  it("refuses protocol-relative and backslash forms a browser reads as another host", () => {
    for (const raw of ["//evil.example", "//evil.example/documents", "///evil.example", "/\\evil.example", "\\\\evil.example", "/documents\\..\\x"]) {
      expect(safeReturnPath(raw), raw).toBeNull();
    }
  });

  it("refuses anything not starting with a single slash", () => {
    for (const raw of ["", "documents/doc_1", "evil.example", " /documents", "?next=/x", "#/x", ".//evil.example"]) {
      expect(safeReturnPath(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("refuses control characters the URL parser would strip into a // path", () => {
    for (const raw of ["/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/documents\u0000", "/x\u007f"]) {
      expect(safeReturnPath(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("refuses a path that only becomes // after normalisation", () => {
    expect(safeReturnPath("/.//evil.example")).toBeNull();
    expect(safeReturnPath("/..//evil.example")).toBeNull();
  });

  it("refuses non-strings and absurd lengths", () => {
    for (const raw of [undefined, null, 42, ["/documents"], { path: "/" }]) {
      expect(safeReturnPath(raw)).toBeNull();
    }
    expect(safeReturnPath(`/${"a".repeat(4096)}`)).toBeNull();
  });
});

describe("loginPathWithReturn", () => {
  it("carries a safe path as an encoded next", () => {
    expect(loginPathWithReturn("/documents/doc_1?tab=audit")).toBe("/login?next=%2Fdocuments%2Fdoc_1%3Ftab%3Daudit");
  });

  it("drops an unsafe, missing or home path", () => {
    for (const raw of [null, undefined, "", "/", "//evil.example", "https://evil.example"]) {
      expect(loginPathWithReturn(raw), String(raw)).toBe("/login");
    }
  });
});

describe("the return cookie", () => {
  it("is httpOnly, lax and short-lived, and clears to maxAge 0", () => {
    expect(returnCookieOptions(true)).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: "/" });
    expect(returnCookieOptions(true).maxAge).toBeLessThanOrEqual(600);
    expect(clearedReturnCookieOptions(false)).toMatchObject({ secure: false, maxAge: 0 });
  });
});
