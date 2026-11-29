import { describe, expect, it } from "vitest";
import { checkImageUrl, checkUrl } from "../src/url-policy";
import { validateDefinition } from "../src/index";

describe("checkUrl", () => {
  it("accepts https absolute", () => expect(checkUrl("https://a.example/x?y=1", false)).toBeNull());
  it("rejects http in production", () => expect(checkUrl("http://a.example", false)).toBe("url_scheme"));
  it("accepts http in development", () => expect(checkUrl("http://localhost:3000/x", true)).toBeNull());
  it("rejects javascript:, data:, relative, credentials, >2KB", () => {
    expect(checkUrl("javascript:alert(1)", false)).toBe("url_scheme");
    expect(checkUrl("data:text/html,hi", false)).toBe("url_scheme");
    expect(checkUrl("/relative", false)).toBe("url_invalid");
    expect(checkUrl("https://user:pw@a.example", false)).toBe("url_credentials");
    expect(checkUrl("https://a.example/" + "x".repeat(2100), false)).toBe("url_too_long");
  });
});

const ASSET = "/api/public/assets/abc_123/0f9e8d.png";

describe("checkImageUrl", () => {
  it("accepts an uploaded asset's path, and falls back to checkUrl", () => {
    expect(checkImageUrl(ASSET, false)).toBeNull();
    expect(checkImageUrl("/api/public/assets/f/a.jpeg", false)).toBeNull();
    expect(checkImageUrl("https://a.example/x.png", false)).toBeNull();
    expect(checkImageUrl("http://a.example/x.png", false)).toBe("url_scheme");
  });
  it("rejects any other relative path and protocol-relative forms", () => {
    for (const u of [
      "/relative.png",
      "/api/public/assets/f/a.svg",
      "/api/public/assets/f/../x/a.png",
      "/api/public/assets/f/a.png?x=1",
      "/api/public/assets/f/g/a.png",
      "//evil.example/api/public/assets/f/a.png",
      "//evil.example",
      "/\\evil.example/a.png",
    ]) expect(checkImageUrl(u, false), u).not.toBeNull();
  });
});

describe("validateDefinition image fields", () => {
  const base = (over: { theme?: object; coverImage?: string; screens?: object; imageUrl?: string; splitImageUrl?: string }) => ({
    schemaVersion: 1,
    pages: [{ id: "p1", ...(over.coverImage ? { coverImage: over.coverImage } : {}) }],
    fields: [{
      id: "f1", key: "pick", type: "select", label: "Pick", pageId: "p1",
      options: [{ id: "o1", label: "A", ...(over.imageUrl ? { imageUrl: over.imageUrl } : {}) }],
      layout: over.splitImageUrl ? { splitImageUrl: over.splitImageUrl } : {},
    }],
    logic: [],
    screens: over.screens ?? { thankYou: { message: "Thanks!" } },
    theme: over.theme ?? {},
    settings: {},
  });

  it("accepts the asset path on every image setting", () => {
    const r = validateDefinition(base({
      theme: { logo: ASSET, backgroundImage: ASSET },
      coverImage: ASSET,
      screens: { welcome: { coverImage: ASSET }, thankYou: { coverImage: ASSET } },
      imageUrl: ASSET,
      splitImageUrl: ASSET,
    }));
    expect(r.ok ? [] : r.issues).toEqual([]);
  });

  it("still refuses it for redirectUrl and the privacy link", () => {
    const r = validateDefinition({ ...base({ screens: { thankYou: { redirectUrl: ASSET } } }), settings: { privacy: { url: ASSET } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.path).sort()).toEqual(["screens.thankYou.redirectUrl", "settings.privacy.url"]);
  });

  it("refuses any other relative path on an image setting", () => {
    const r = validateDefinition(base({ theme: { logo: "//evil.example/a.png" }, coverImage: "/elsewhere.png" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.path).sort()).toEqual(["pages.0.coverImage", "theme.logo"]);
  });
});
