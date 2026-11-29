import { describe, expect, it } from "vitest";
import { signInUrl } from "./session-watch";

describe("signInUrl", () => {
  it("keeps the page the tab was on", () => {
    expect(signInUrl({ pathname: "/m/abc", search: "?t=1", hash: "#x" }, "")).toBe(
      "/signin?callbackUrl=%2Fm%2Fabc%3Ft%3D1%23x",
    );
  });
  it("stays under the base path and drops it from the return", () => {
    expect(signInUrl({ pathname: "/meet/settings", search: "", hash: "" }, "/meet")).toBe(
      "/meet/signin?callbackUrl=%2Fsettings",
    );
  });
});
