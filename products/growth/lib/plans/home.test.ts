import { describe, expect, it } from "vitest";
import { goneAndNext, liveFirst } from "./home";

const piece = (state: string, at: string | null) => ({ state, at: at ? new Date(at) : null, exists: true });
const plan = (name: string, startsOn: string | null, endsOn: string | null) => ({ name, startsOn, endsOn });

describe("campaigns on Home", () => {
  it("puts the running one that ends soonest first, then the next to start, and leaves ended ones out", () => {
    const got = liveFirst(
      [plan("later", "2027-02-01", "2027-02-20"), plan("undated", null, null), plan("ended", "2026-11-01", "2026-12-01"), plan("soon", "2027-01-05", null), plan("running", "2026-12-01", "2027-03-19")],
      "2026-12-22",
    );
    expect(got.map((p) => p.name)).toEqual(["running", "undated", "soon", "later"]);
  });

  it("never counts a draft, an ask or a time still ahead as gone", () => {
    const sent = piece("sent", "2026-12-20T09:00:00Z");
    const draft = piece("draft", null);
    const late = piece("waiting", "2026-12-21T09:00:00Z");
    const ahead = piece("scheduled", "2026-12-24T09:00:00Z");
    const { gone, next } = goneAndNext([draft, ahead, sent, late], new Date("2026-12-22T12:00:00Z"));
    expect(gone).toEqual([sent]);
    expect(next).toEqual([ahead, late, draft]);
  });
});
