import { describe, expect, it } from "vitest";
import { addable, planInvites } from "./invite-plan";

const NO_RULES = { allowedDomains: [], blockedDomains: [] };

// A new room's "Only people I name" counted what held an "@" and dropped the rest without a word, while the server
// read the paste its own way: the button and the invitations could disagree, and a mistyped line just vanished.
describe("planInvites, as a new room reads the addresses typed", () => {
  it("counts only the addresses the server will add, and keeps what is not one to say so", () => {
    const plan = planInvites("ana@northwind.example\nwillem northwind.example\nbob@nowhere\nana@northwind.example", NO_RULES, []);
    expect(addable(plan).map((r) => r.email)).toEqual(["ana@northwind.example"]);
    expect(plan.unread).toEqual(["willem northwind.example", "bob@nowhere"]);
    expect(plan.rows.map((r) => r.status)).toEqual(["new", "repeated"]);
  });
});
