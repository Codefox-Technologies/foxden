import { describe, expect, it, vi } from "vitest";

const release = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("@/config/env", () => ({ env: () => ({ FOXDEN_RELEASE_TOKEN: release.token }) }));

import { DOWNLOADABLE_ASSETS, generateShortCode, isDownloadableAsset, isValidTag, newestTag, servesCliReleases, SHORT_CODE_LENGTH } from "./service";

/**
 * The two input gates on `/api/cli/download/:asset`. Both take a path segment
 * or query string from a request that has not authenticated yet and turn it
 * into a GitHub API path, so they are the difference between "download a
 * foxden release" and "read anything in the repository through our PAT".
 */

describe("the asset allowlist", () => {
  it("accepts exactly the assets a release publishes, and nothing else", () => {
    for (const asset of DOWNLOADABLE_ASSETS) expect(isDownloadableAsset(asset)).toBe(true);
    expect(DOWNLOADABLE_ASSETS).toHaveLength(8);
  });

  it("refuses traversal, wildcards and near-misses rather than pattern-matching them", () => {
    for (const attempt of [
      "../../../etc/passwd",
      "foxden-linux-x64/../SHA256SUMS",
      "foxden-linux-x64%00",
      "foxden-linux-x86",
      "FOXDEN-LINUX-X64",
      "",
      "*",
      "sha256sums",
    ]) {
      expect(isDownloadableAsset(attempt), attempt).toBe(false);
    }
  });
});

describe("the tag gate", () => {
  it("accepts `latest` and well-formed release tags", () => {
    expect(isValidTag("latest")).toBe(true);
    expect(isValidTag("foxden-v0.1.0")).toBe(true);
    expect(isValidTag("foxden-v1.2.3-rc.4")).toBe(true);
  });

  it("refuses anything that could reshape the GitHub path", () => {
    for (const attempt of [
      "v1.0.0",
      "main",
      "foxden-v1.0.0/../../secrets",
      "foxden-v1.0.0?per_page=100",
      "foxden-v1.0.0#frag",
      "foxden-v",
      "",
      `foxden-v${"9".repeat(200)}`,
    ]) {
      expect(isValidTag(attempt), attempt).toBe(false);
    }
  });
});

describe("the newest release", () => {
  it("is the highest version, not the first entry — GitHub sorts rc.9 above rc.10", () => {
    expect(newestTag(["foxden-v0.1.0-rc.9", "foxden-v0.1.0-rc.8", "foxden-v0.1.0-rc.10"])).toBe("foxden-v0.1.0-rc.10");
  });
  it("lets a final release beat every rc of its version, and ignores tags that are not versions", () => {
    expect(newestTag(["foxden-v0.1.0-rc.12", "foxden-v0.1.0", "foxden-v0.0.0-test"])).toBe("foxden-v0.1.0");
    expect(newestTag(["foxden-v0.0.0-test"])).toBeNull();
    expect(newestTag(["foxden-v0.2.0-rc.1", "foxden-v0.1.0"])).toBe("foxden-v0.2.0-rc.1");
  });
});

describe("a team code", () => {
  it("is 12 readable characters — no 0/O or 1/l/I — and never repeats", () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateShortCode()));
    expect(codes.size).toBe(200);
    for (const code of codes) {
      expect(code).toHaveLength(SHORT_CODE_LENGTH);
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789]+$/);
    }
  });
});

describe("whether this Admin can hand out the tool (F29)", () => {
  it("is only where it holds the release token, so a customer's Admin offers no code that downloads nothing", () => {
    release.token = undefined;
    expect(servesCliReleases()).toBe(false);
    release.token = "github_pat_example";
    expect(servesCliReleases()).toBe(true);
  });

  it("is what the Install codes page asks before it draws the form", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync(new URL("../../app/(console)/cli-access/page.tsx", import.meta.url), "utf8");
    expect(page).toContain("canWrite && serves &&");
    expect(page).not.toContain("https://admin.codefox.ai/cli");
  });
});
