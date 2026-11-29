import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { envValue: "", row: [] as string[], fail: false, reads: 0 };

vi.mock("@/lib/config/env", () => ({ env: () => ({ EMBED_ALLOWED_ORIGINS: state.envValue }) }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/settings", () => ({
  getInstanceSettings: async () => {
    state.reads++;
    if (state.fail) throw new Error("db down");
    return { embedAllowedOrigins: state.row };
  },
}));

import { embedAllowedOrigins, resetEmbedAllowlistCache } from "./allowlist";

beforeEach(() => {
  Object.assign(state, { envValue: "", row: [], fail: false, reads: 0 });
  resetEmbedAllowlistCache();
});

describe("embedAllowedOrigins", () => {
  it("defaults to nobody", async () => {
    expect(await embedAllowedOrigins()).toEqual([]);
  });

  it("reads the manager setting, and caches it", async () => {
    state.row = ["https://app.example.com"];
    expect(await embedAllowedOrigins()).toEqual(["https://app.example.com"]);
    await embedAllowedOrigins();
    expect(state.reads).toBe(1);
  });

  it("EMBED_ALLOWED_ORIGINS overrides the setting and never touches the database", async () => {
    state.row = ["https://setting.example.com"];
    state.envValue = "https://env.example.com, *";
    expect(await embedAllowedOrigins()).toEqual(["https://env.example.com"]);
    expect(state.reads).toBe(0);
  });

  it("fails closed when the setting cannot be read", async () => {
    state.fail = true;
    expect(await embedAllowedOrigins()).toEqual([]);
  });
});
