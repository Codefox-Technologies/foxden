import { describe, expect, it } from "vitest";
import { patchSchema } from "./settings";


describe("tsaUrls validation", () => {
  const ok = (tsaUrls: string[]) => patchSchema.pick({ tsaUrls: true }).safeParse({ tsaUrls }).success;

  it("takes https and the built-in default", () => {
    expect(ok(["https://timestamp.sectigo.com"])).toBe(true);
    expect(ok(["http://timestamp.digicert.com", "https://timestamp.sectigo.com"])).toBe(true);
  });

  it("refuses any other plain-http or non-http URL", () => {
    expect(ok(["http://10.0.0.5/tsa"])).toBe(false);
    expect(ok(["http://tsa.example.com"])).toBe(false);
    expect(ok(["ftp://tsa.example.com"])).toBe(false);
    expect(ok(["nonsense"])).toBe(false);
  });
});
