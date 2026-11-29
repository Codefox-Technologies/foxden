import { describe, expect, it } from "vitest";
import { pagesForFolder, placesIn, type PlaceNode } from "./move-places";

// Handbook: Calls (a folder) holding 2026 (a folder) holding Kickoff; Returns, with a PDF inside it; Notes at the top.
const nodes: PlaceNode[] = [
  { id: "calls", parentId: null, title: "Calls", file: false },
  { id: "y2026", parentId: "calls", title: "2026", file: false },
  { id: "kickoff", parentId: "y2026", title: "Kickoff", file: false },
  { id: "returns", parentId: null, title: "Returns", file: false },
  { id: "pdf", parentId: "returns", title: "Returns policy.pdf", file: true },
  { id: "notes", parentId: null, title: "Notes", file: false },
];

describe("where in its space a page may move", () => {
  it("offers the top, then every page that can hold pages by its path, in the tree's order", () => {
    expect(placesIn(nodes, ["notes"], "Handbook")).toEqual([
      { id: "", label: "The top of Handbook" },
      { id: "calls", label: "Calls" },
      { id: "y2026", label: "Calls / 2026" },
      { id: "kickoff", label: "Calls / 2026 / Kickoff" },
      { id: "returns", label: "Returns" },
    ]);
  });

  it("never offers a moving page, nor anything inside it", () => {
    const ids = placesIn(nodes, ["calls", "returns"], "Handbook").map((p) => p.id);
    expect(ids).toEqual(["", "notes"]);
  });
});

describe("the pages an empty folder may take in", () => {
  it("leaves out the folder and every page above it, and what is already inside it", () => {
    const ids = pagesForFolder(nodes, "y2026").map((p) => p.id);
    // Calls and 2026 are above or are the folder; Kickoff is already in it. A file may go in a folder.
    expect(ids).toEqual(["returns", "pdf", "notes"]);
  });
});
