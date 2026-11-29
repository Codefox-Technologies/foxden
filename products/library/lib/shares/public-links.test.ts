import { describe, expect, it } from "vitest";
import { publicLinksOff } from "./public-links";

describe("LIBRARY_PUBLIC_LINKS", () => {
  it("is off only for `off`, trimmed and in any case", () => {
    for (const v of ["off", " OFF ", "Off"]) expect(publicLinksOff({ LIBRARY_PUBLIC_LINKS: v })).toBe(true);
  });

  it("leaves everything as it was when unset or anything else", () => {
    for (const v of [undefined, "", "on", "false", "0"]) expect(publicLinksOff({ LIBRARY_PUBLIC_LINKS: v })).toBe(false);
  });
});
