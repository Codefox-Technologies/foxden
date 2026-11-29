import { afterEach, describe, expect, it, vi } from "vitest";
import EditorLabPage from "./page";

// The lab never ships enabled: without LIBRARY_LAB=1 it is a 404.
describe("the editor lab", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is not found unless LIBRARY_LAB=1", () => {
    for (const value of [undefined, "", "0", "true"]) {
      if (value === undefined) vi.stubEnv("LIBRARY_LAB", undefined as unknown as string);
      else vi.stubEnv("LIBRARY_LAB", value);
      expect(() => EditorLabPage(), String(value)).toThrow(expect.objectContaining({ digest: expect.stringContaining("404") }));
    }
  });

  it("renders with LIBRARY_LAB=1", () => {
    vi.stubEnv("LIBRARY_LAB", "1");
    expect(EditorLabPage()).toBeTruthy();
  });
});
