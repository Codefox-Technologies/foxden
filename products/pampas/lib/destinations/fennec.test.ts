import { describe, expect, it, vi } from "vitest";
import { renderFennecLead } from "./fennec";

// Rendering reads no database: the module beside it does.
vi.mock("@/lib/db/client", () => ({ db: {} }));

const ctx = {
  form: { name: "Website enquiries", key: "website-enquiries" },
  definition: { fields: [] },
  response: { id: "rsp_1", verifiedEmail: "marta@example.com", hidden: {}, testMode: false, submittedAt: null },
  answers: [],
} as unknown as Parameters<typeof renderFennecLead>[0];

describe("renderFennecLead", () => {
  it("opens the message with the form it came from, in plain words", () => {
    const lead = JSON.parse(renderFennecLead(ctx, { type: "fennec", mapping: {} }, "response.submitted", new Date())) as { message: string };
    expect(lead.message.split("\n")[0]).toBe("From the form “Website enquiries” (website-enquiries) in Forms.");
  });
});
