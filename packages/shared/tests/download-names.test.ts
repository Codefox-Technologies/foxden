import { describe, expect, it } from "vitest";
import { contentDisposition } from "../src/files/serve.ts";

/** What a browser saves the file as: `filename*` where there is one. */
const savedAs = (header: string) => decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(header)![1]!);

describe("the name a download is saved under", () => {
  it.each(["عقد العمل.pdf", "Vertrag – final.pdf", "契約書.pdf", "it's (1) 100%.pdf"])("%s is a header a server can send, and arrives whole", (name) => {
    const header = new Response(null, { headers: { "content-disposition": contentDisposition(name) } }).headers.get("content-disposition")!;
    expect(savedAs(header)).toBe(name);
  });

  it("a name cannot end the header, or add a parameter of its own", () => {
    const header = contentDisposition('a"; filename="evil.exe\r\nset-cookie: x=1', "inline");
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.replace(/"[^"]*"/, "NAME")).toMatch(/^inline; filename=NAME; filename\*=UTF-8''[^;"\s]+$/);
  });

  it("no name at all is still a file", () => expect(contentDisposition(" ")).toContain('filename="file"'));
});
