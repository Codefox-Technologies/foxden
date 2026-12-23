import { describe, expect, it } from "vitest";
import { searchRows } from "./search-rows";

describe("a signature document in the palette", () => {
  it("says where it stands in the words Signatures uses", () => {
    const answer = JSON.stringify({ documents: [{ id: "doc_1", title: "Supply agreement", status: "pending", statusLabel: "Out for signature" }] });
    expect(searchRows("corsac_search_documents", answer, "https://sign.example.com")?.[0]?.hint).toBe("Out for signature");
  });
});
