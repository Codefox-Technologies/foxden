import { describe, expect, it } from "vitest";
import type { ImportSourceKind, Meeting } from "@/lib/types";
import { importSourceLine } from "@/components/import/words";
import {
  isSourceFilter,
  matchesSourceFilter,
  meetingOrigin,
  ORIGIN_META,
  SOURCE_FILTERS,
  type SourceFilter,
} from "./origin";

type M = Pick<Meeting, "source" | "import">;

function imported(kind: ImportSourceKind, extra: { sourceKey?: string; sourceUrl?: string } = {}): M {
  return {
    source: "import",
    import: { kind, state: "done", name: "x", requestedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", ...extra },
  };
}

const notetaker: M = { source: "calendar" };

describe("meetingOrigin", () => {
  it("reads a meeting that was not imported as the notetaker's", () => {
    expect(meetingOrigin(notetaker)).toBe("notetaker");
    expect(meetingOrigin({ source: "manual" })).toBe("notetaker");
    expect(meetingOrigin({})).toBe("notetaker");
  });

  it("maps the non-link kinds", () => {
    expect(meetingOrigin(imported("upload"))).toBe("upload");
    expect(meetingOrigin(imported("recording"))).toBe("recording");
    expect(meetingOrigin(imported("drive", { sourceKey: "drive:abc" }))).toBe("drive");
  });

  it("names a hosted video by its source key", () => {
    expect(meetingOrigin(imported("link", { sourceKey: "youtube:abc" }))).toBe("youtube");
    expect(meetingOrigin(imported("link", { sourceKey: "vimeo:123" }))).toBe("vimeo");
    expect(meetingOrigin(imported("link", { sourceKey: "loom:xyz" }))).toBe("loom");
  });

  it("falls back to the source URL host", () => {
    expect(meetingOrigin(imported("link", { sourceUrl: "https://www.youtube.com/watch?v=1" }))).toBe("youtube");
    expect(meetingOrigin(imported("link", { sourceUrl: "https://youtu.be/1" }))).toBe("youtube");
    expect(meetingOrigin(imported("link", { sourceUrl: "https://vimeo.com/1" }))).toBe("vimeo");
    expect(meetingOrigin(imported("link", { sourceUrl: "https://www.loom.com/share/1" }))).toBe("loom");
  });

  it("calls any other link a web link", () => {
    expect(meetingOrigin(imported("link", { sourceKey: "link:https://example.com/a.mp4", sourceUrl: "https://example.com/a.mp4" }))).toBe("web");
    expect(meetingOrigin(imported("link", { sourceUrl: "not a url" }))).toBe("web");
    expect(meetingOrigin(imported("link"))).toBe("web");
    expect(meetingOrigin(imported("link", { sourceUrl: "https://notyoutube.com/x" }))).toBe("web");
  });
});

describe("source filter", () => {
  it("validates the vocabulary", () => {
    for (const f of SOURCE_FILTERS) expect(isSourceFilter(f)).toBe(true);
    expect(isSourceFilter("youtube")).toBe(false);
    expect(isSourceFilter("")).toBe(false);
    expect(isSourceFilter(undefined)).toBe(false);
  });

  const cases: Array<[string, M, SourceFilter[]]> = [
    ["notetaker", notetaker, ["notetaker"]],
    ["upload", imported("upload"), ["imported", "upload"]],
    ["recording", imported("recording"), ["imported", "recording"]],
    ["drive", imported("drive"), ["imported", "drive"]],
    ["link", imported("link", { sourceKey: "youtube:1" }), ["imported", "link"]],
  ];
  for (const [name, m, hits] of cases) {
    it(`matches ${name} exactly the filters it belongs to`, () => {
      for (const f of SOURCE_FILTERS) expect(matchesSourceFilter(m, f)).toBe(hits.includes(f));
    });
  }
});

describe("one vocabulary for the banner and the flag", () => {
  it("importSourceLine reads from ORIGIN_META", () => {
    expect(importSourceLine({ kind: "drive" })).toBe(`Imported from ${ORIGIN_META.drive.label}`);
    expect(importSourceLine({ kind: "link", sourceUrl: "https://youtu.be/1" })).toBe("Imported from YouTube");
    expect(importSourceLine({ kind: "link", sourceKey: "vimeo:1" })).toBe("Imported from Vimeo");
    expect(importSourceLine({ kind: "link", sourceUrl: "https://example.com/a" })).toBe("Imported from a web link");
    expect(importSourceLine({ kind: "upload" })).toBe(ORIGIN_META.upload.label);
    expect(importSourceLine({ kind: "recording" })).toBe(ORIGIN_META.recording.label);
  });
});
