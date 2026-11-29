import { describe, expect, it } from "vitest";
import { companyLogo } from "./logo";

describe("companyLogo", () => {
  it("prefers the cached image, then the source logo, then the favicon", () => {
    const data = "data:image/png;base64,aW1hZ2U=";
    const url = "https://example.test/logo.svg";
    expect(companyLogo({ logo: { data, url } })).toBe(data);
    expect(companyLogo({ logo: { data: "broken", url } })).toBe(url);
    expect(companyLogo({ logo: { faviconUrl: url } })).toBe(url);
  });
  it("on a kit read since marks shipped, shows the checked mark, else a logo service's link, else initials", () => {
    const mark = "data:image/webp;base64,bWFyaw==";
    const data = "data:image/png;base64,aW1hZ2U=";
    const url = "https://example.test/logo.svg";
    const hotlink = "https://img.logo.dev/example.test?token=pk_test&fallback=404";
    expect(companyLogo({ logo: { mark, data, url } })).toBe(mark);
    expect(companyLogo({ logo: { mark: null, url, hotlink } })).toBe(hotlink);
    expect(companyLogo({ logo: { mark: null, data, url } })).toBeNull();
    expect(companyLogo({ logo: { mark: null, hotlink: data } })).toBeNull();
  });
  it("rejects malformed kits and non-image or credential-bearing URLs", () => {
    for (const kit of [null, [], { logo: null }, { logo: "oops" },
      { logo: { url: "javascript:alert(1)" } }, { logo: { data: "data:text/html;base64,aGVsbG8=" } },
      { logo: { url: "https://user:password@example.test/logo.png" } }]) {
      expect(companyLogo(kit)).toBeNull();
    }
  });
});
