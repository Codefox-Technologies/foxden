import { beforeEach, describe, expect, it, vi } from "vitest";
import { embedSlugFromPath, frameAncestorsForPath, policyCache } from "@/lib/embed/csp";
import { invalidatePolicy } from "@/lib/embed/policy-cache";

describe("embedSlugFromPath", () => {
  it("recognises the four surfaces and nothing else", () => {
    expect(embedSlugFromPath("/embed/general")).toEqual({ slug: "general", kind: "frame" });
    expect(embedSlugFromPath("/embed/general/")).toEqual({ slug: "general", kind: "frame" });
    expect(embedSlugFromPath("/embed/general/status")).toEqual({ slug: "general", kind: "status" });
    expect(embedSlugFromPath("/embed/general/preview")).toEqual({ slug: "general", kind: "preview" });
    expect(embedSlugFromPath("/chat/general")).toEqual({ slug: "general", kind: "chat" });
    expect(embedSlugFromPath("/embed")).toBeNull();
    expect(embedSlugFromPath("/embed/general/other")).toBeNull();
    expect(embedSlugFromPath("/inbox")).toBeNull();
  });
});

describe("frameAncestorsForPath", () => {
  beforeEach(() => policyCache.clear());
  it("locks the hosted chat and the preview to none without touching the store", async () => {
    const load = vi.fn();
    expect(await frameAncestorsForPath("/chat/general", 0, load)).toBe("frame-ancestors 'none'");
    expect(await frameAncestorsForPath("/embed/general/preview", 0, load)).toBe("frame-ancestors 'none'");
    expect(await frameAncestorsForPath("/inbox", 0, load)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
  it("loads the inbox policy once per minute for both frames and falls back to self on failure", async () => {
    const load = vi.fn(async () => "frame-ancestors 'self' https://www.example.com");
    expect(await frameAncestorsForPath("/embed/general", 1_000, load)).toBe("frame-ancestors 'self' https://www.example.com");
    expect(await frameAncestorsForPath("/embed/general/status", 30_000, load)).toBe("frame-ancestors 'self' https://www.example.com");
    expect(load).toHaveBeenCalledTimes(1);
    expect(await frameAncestorsForPath("/embed/general", 61_001, load)).toBe("frame-ancestors 'self' https://www.example.com");
    expect(load).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => { throw new Error("database away"); });
    expect(await frameAncestorsForPath("/embed/other", 0, failing)).toBe("frame-ancestors 'self'");
  });
  it("does not cache a read that started before a save, so the next request loads the saved policy", async () => {
    // A cache miss reads the old row; the save lands (and clears the slug) while that read is still in flight. The old
    // answer may be served to the request that started it, but it must not be installed over the save.
    let release!: (value: string) => void;
    const stale = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
    const before = frameAncestorsForPath("/embed/general", 1_000, stale);
    invalidatePolicy("general");
    release("frame-ancestors 'self' https://old.example");
    expect(await before).toBe("frame-ancestors 'self' https://old.example");
    const fresh = vi.fn(async () => "frame-ancestors 'self' https://new.example");
    expect(await frameAncestorsForPath("/embed/general", 2_000, fresh)).toBe("frame-ancestors 'self' https://new.example");
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(await frameAncestorsForPath("/embed/general", 3_000, fresh)).toBe("frame-ancestors 'self' https://new.example");
    expect(fresh).toHaveBeenCalledTimes(1);
  });
});
