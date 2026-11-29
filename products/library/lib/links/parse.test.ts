import { describe, expect, it } from "vitest";
import { respaceLinks } from "./parse";

/** A move to another space rewrites the links that named the page where it was (lib/links/rename.ts). */

describe("respaceLinks", () => {
  it("gives the links it is asked about the new space's prefix, keeping each heading and label", () => {
    const markdown = "See [[Plan]], [[Plan#Steps|the steps]] and [[Other]].\n";
    expect(respaceLinks(markdown, (link) => (link.title === "Plan" ? "board-x1" : null))).toBe("See [[board-x1:Plan]], [[board-x1:Plan#Steps|the steps]] and [[Other]].\n");
  });

  it("drops the prefix for a page now in the linking page's own space, and answers null when nothing changes", () => {
    expect(respaceLinks("Read [[team-a:Plan]].\n", () => "")).toBe("Read [[Plan]].\n");
    expect(respaceLinks("Read [[Plan]].\n", () => "")).toBeNull();
  });
});
