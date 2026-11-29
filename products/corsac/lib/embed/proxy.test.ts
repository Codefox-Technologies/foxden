import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { origins: [] as string[] };
vi.mock("@/lib/embed/allowlist", () => ({ embedAllowedOrigins: async () => state.origins }));

import { proxy } from "@/proxy";

const get = (path: string) => proxy(new NextRequest(`https://sign.example.com${path}`));

beforeEach(() => {
  state.origins = [];
});

describe("proxy framing headers", () => {
  it("default: /sign/* is not frameable by anyone", async () => {
    const res = await get("/sign/tok_1");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("an allowlisted host app may frame /sign/* and only it", async () => {
    state.origins = ["https://app.example.com"];
    const res = await get("/sign/tok_1");
    expect(res.headers.get("content-security-policy")).toBe(
      "frame-ancestors https://app.example.com",
    );
    expect(res.headers.get("x-frame-options")).toBeNull();
  });

  it("clickjacking: a dashboard page cannot be framed by an allowlisted origin", async () => {
    state.origins = ["https://app.example.com"];
    for (const path of ["/", "/documents", "/settings/organization"]) {
      const res = await get(path);
      expect(res.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
    }
  });
});
