import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ ctx: { email: "a@example.com", orgId: "o" } as { email: string; orgId: string } | null }));
const face = vi.hoisted(() => ({ owner: false }));

vi.mock("@/lib/auth", () => ({ getSessionCtx: async () => session.ctx }));
vi.mock("@/lib/people-profile", () => ({ accountFace: async () => ({ owner: face.owner }) }));

import { GET } from "@/app/api/suite-links/route";

const ids = async () => ((await (await GET()).json()) as { links: { id: string }[] }).links.map((l) => l.id);

describe("/api/suite-links", () => {
  beforeEach(() => {
    process.env.CODEFOX_SUITE = "recall,management";
    process.env.CODEFOX_APEX = "example.com";
    session.ctx = { email: "a@example.com", orgId: "o" };
    face.owner = false;
  });

  it("does not offer Admin to someone who is not an Owner", async () => {
    expect(await ids()).toEqual(["recall"]);
  });

  it("offers Admin to an Owner", async () => {
    face.owner = true;
    expect(await ids()).toEqual(["recall", "management"]);
  });

  it("does not offer Admin without a session", async () => {
    session.ctx = null;
    expect(await ids()).toEqual(["recall"]);
  });
});
