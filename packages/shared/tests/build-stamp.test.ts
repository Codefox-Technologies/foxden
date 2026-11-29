import { describe, expect, it } from "vitest";
import { buildName, builtSentence, readBuildStamp, stampFields, stampFromHealth } from "../src/updates/build-stamp.ts";

describe("readBuildStamp", () => {
  it("reads the three build-args CI stamps in", () => {
    expect(
      readBuildStamp({ GIT_SHA: "26A2648AF6C0", BUILD_NUMBER: "42", BUILD_TIME: "2026-09-17T12:00:00Z" }),
    ).toEqual({ version: "26A2648AF6C0", build: 42, builtAt: "2026-09-17T12:00:00Z", release: null });
  });

  it("appends the build number to the app version as its fourth part", () => {
    expect(readBuildStamp({ APP_VERSION: "1.2.3", BUILD_NUMBER: "57" }).release).toBe("1.2.3.57");
    expect(readBuildStamp({ APP_VERSION: "1.2.3" }).release).toBeNull();
    expect(readBuildStamp({ APP_VERSION: "", BUILD_NUMBER: "57" }).release).toBeNull();
    expect(readBuildStamp({ APP_VERSION: "null", BUILD_NUMBER: "57" }).release).toBeNull();
  });

  it("is all nulls on an unstamped build", () => {
    expect(readBuildStamp({})).toEqual({ version: null, build: null, builtAt: null, release: null });
  });

  it("refuses a build number that is not a positive integer", () => {
    // A blank ARG reaches the process as "", which Number() reads as 0 —
    // "build 0" would look like a real build to the person reading it.
    for (const BUILD_NUMBER of ["", "  ", "0", "-3", "1.5", "latest"]) {
      expect(readBuildStamp({ BUILD_NUMBER }).build).toBeNull();
    }
  });
});

describe("buildName", () => {
  it("leads with the release when CI stamped one", () => {
    expect(buildName({ version: "26a2648af6c0", build: 42, builtAt: null, release: "0.2.0.42" })).toBe("version 0.2.0.42");
  });

  it("falls back to the short SHA rather than inventing a number", () => {
    expect(buildName({ version: "26A2648AF6C0FFFF", build: null, builtAt: null, release: null })).toBe("build 26a2648af6");
  });

  it("is null when the image carries no stamp at all", () => {
    expect(buildName({ version: null, build: null, builtAt: null, release: null })).toBeNull();
  });
});

describe("builtSentence", () => {
  const now = new Date("2026-11-05T15:00:00");
  it("says the release and when it was made, the one sentence every surface uses", () => {
    const stamp = readBuildStamp({ GIT_SHA: "a".repeat(40), APP_VERSION: "0.2.0", BUILD_NUMBER: "139", BUILD_TIME: "2026-11-05T11:45:00" });
    expect(builtSentence(stamp, now)).toMatch(/^version 0\.2\.0\.139, released today at 11:45/);
  });
  it("falls back to the build number, then the short SHA, then nothing", () => {
    expect(builtSentence(readBuildStamp({ BUILD_NUMBER: "42" }), now)).toBe("build 42");
    expect(builtSentence(readBuildStamp({ GIT_SHA: "ABCDEF0123456789" }), now)).toBe("build abcdef0123");
    expect(builtSentence(readBuildStamp({}), now)).toBeNull();
  });
});

describe("stampFields", () => {
  it("is the three fields a health body carries beside version", () => {
    expect(stampFields(readBuildStamp({ APP_VERSION: "1.0.0", BUILD_NUMBER: "7", BUILD_TIME: "t" }))).toEqual({ build: 7, release: "1.0.0.7", builtAt: "t" });
  });
});

describe("stampFromHealth", () => {
  it("reads a health body's stamp, and a body with no commit is no build", () => {
    expect(stampFromHealth({ ok: true, version: "abc", build: 3, release: "1.0.0.3", builtAt: "t" })).toEqual({ version: "abc", build: 3, release: "1.0.0.3", builtAt: "t" });
    expect(stampFromHealth({ version: "abc" })).toEqual({ version: "abc", build: null, release: null, builtAt: null });
    expect(stampFromHealth({ ok: false, version: null })).toBeNull();
    expect(stampFromHealth(null)).toBeNull();
    expect(stampFromHealth("x")).toBeNull();
  });
});
